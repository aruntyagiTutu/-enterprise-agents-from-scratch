// ShopAssist agent (end of Ep 5): a router in front, workflows for the common cases,
// and the Ep 4 agent as the safety net for everything else. All paths share one memory.

import { chat, chatStream, type Message, type Emit } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { tools, runTool } from "./tools.js";
import { findOrders, checkReturnEligibility, getOrderStatus } from "./orders.js";

const MAX_STEPS = 5;

const history: Message[] = [];

export async function agent(userMessage: string, emit: Emit = () => {}, signal?: AbortSignal) {
  history.push({ role: "user", content: userMessage }); // every path reads the same memory
  trimHistory();

  const route = await router(userMessage);

  let text: string;
  if (route.intent === "return" && route.customerName) {
    emit({ type: "route", path: "workflow: return" });
    text = await returnWorkflow(userMessage, route.customerName, emit, signal);
  } else if (route.intent === "order_status" && route.orderId) {
    emit({ type: "route", path: "workflow: order status" });
    text = await statusWorkflow(userMessage, route.orderId, emit, signal);
  } else {
    emit({ type: "route", path: "agent" }); // default route: anything unexpected goes to the agent
    return runAgent(emit, signal);
  }

  history.push({ role: "assistant", content: text }); // ...and writes to it
  return { text };
}

// ─── The router: one small LLM call that only sorts the message ───────────────
const ROUTER_PROMPT = `Classify the customer's message. Reply with JSON only:
{"intent": "return" | "order_status" | "other", "customerName": string or null, "orderId": string or null}`;

async function router(userMessage: string) {
  const r = await chat(
    [{ role: "system", content: ROUTER_PROMPT }, { role: "user", content: userMessage }],
    undefined,
    { json: true, think: false }, // valid JSON only, and no thinking: sorting is easy
  );
  try {
    return JSON.parse(r.text);
  } catch {
    return { intent: "other" }; // broken JSON → default route
  }
}

// ─── Workflow 1: returns (chaining). Code does the steps, the LLM only writes ──
async function returnWorkflow(userMessage: string, name: string, emit: Emit, signal?: AbortSignal) {
  emit({ type: "step", name: "findOrders", args: name });
  const found = findOrders(name); // step 1: code, 0 tokens
  if ("error" in found) {
    return `I couldn't find any orders under the name ${name}. Could you share your order ID?`; // gate: no LLM needed
  }

  emit({ type: "step", name: "checkReturnEligibility", args: found.orders.map((o) => o.orderId).join(", ") });
  const facts = found.orders.map((o) => ({ items: o.items, ...checkReturnEligibility(o.orderId) })); // step 2: code

  return write(userMessage, facts, emit, signal); // step 3: the LLM writes the reply
}

// ─── Workflow 2: order status. One lookup, one reply ──────────────────────────
async function statusWorkflow(userMessage: string, orderId: string, emit: Emit, signal?: AbortSignal) {
  emit({ type: "step", name: "getOrderStatus", args: orderId });
  const order = getOrderStatus(orderId.toUpperCase());
  return write(userMessage, order, emit, signal);
}

// The only LLM call in a workflow: turn the facts into a friendly answer. No tools.
async function write(userMessage: string, facts: unknown, emit: Emit, signal?: AbortSignal) {
  const result = await chatStream(
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `${userMessage}\n\nFacts from our system:\n${JSON.stringify(facts)}\n\nAnswer using only these facts.` },
    ],
    undefined, // no tools!
    { onToken: (piece) => emit({ type: "token", text: piece }), signal, think: false },
  );
  return result.text;
}

// ─── The Ep 4 agent, unchanged: the safety net ────────────────────────────────
async function runAgent(emit: Emit, signal?: AbortSignal) {
  for (let step = 1; step <= MAX_STEPS; step++) {
    const result = await chatStream([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools, {
      onToken: (piece) => emit({ type: "token", text: piece }),
      onThinking: (piece) => emit({ type: "thinking", text: piece }),
      signal,
    });
    history.push(result.message); // THINK

    if (result.toolCalls.length === 0) return result; // exit 1: the model is done

    for (const call of result.toolCalls) { // ACT
      emit({ type: "tool_call", name: call.function.name, args: call.function.arguments });
      let output;
      try {
        output = runTool(call);
      } catch (err) {
        output = { error: `Tool crashed: ${(err as Error).message}` };
      }
      emit({ type: "tool_result", name: call.function.name, ok: !("error" in output) });
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) }); // OBSERVE
    }
  }

  const text = "Sorry, I couldn't finish that. Let me connect you to a human colleague.";
  history.push({ role: "assistant", content: text });
  return { text };
}

function trimHistory() {
  while (history.length > MAX_MESSAGES) {
    history.shift();
    while (history.length > 0 && history[0].role !== "user") history.shift();
  }
}

export function resetMemory() {
  history.length = 0;
}
