// Ep 6 Step 3: validate and execute the plan in code. Re-plan with the results (max 3 rounds), then write the reply.

import { chat, chatStream, type Message, type Emit } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { tools, runTool } from "./tools.js";
import { findOrders, checkReturnEligibility, getOrderStatus, createTicket } from "./orders.js";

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
  } else if (route.intent === "complex") {
    emit({ type: "route", path: "plan-and-execute" });
    text = await planAndExecute(userMessage, emit, signal);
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
{"intent": "return" | "order_status" | "complex" | "other", "customerName": string or null, "orderId": string or null}
Count the customer's problems or questions first.
If there are TWO OR MORE (for example a return AND a delivery question), the intent is "complex", even if one of them is a return.`;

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

// ─── Ep 6: plan-and-execute ───────────────────────────────────────────────────
type PlanStep = { tool: string; args: Record<string, string>; why?: string };
type StepResult = { step: PlanStep; output: unknown };

const PLANNER_PROMPT = `You plan how to solve a customer's message for UrbanKart, an online clothing store.
Tools you can use:
- find_orders {"customer_name": "..."}: the customer's orders (order IDs, items, status)
- get_order_status {"order_id": "..."}: where an order is
- check_return_eligibility {"order_id": "..."}: can it be returned
- handoff {"issue": "..."}: give a problem to a human team (billing, double charges, damaged items, anything no tool can solve)

Reply with JSON only: {"steps": [{"tool": "...", "args": {...}, "why": "..."}], "done": true or false}
Rules:
- Cover EVERY problem in the message.
- Never invent order IDs. If you need one, plan find_orders now and set "done": false. You will be asked again with the results.
- Don't repeat steps that already have results.
- "done": true when, after these steps, we will know enough to answer every problem.`;

const ALLOWED = ["find_orders", "get_order_status", "check_return_eligibility", "handoff"];
const MAX_ROUNDS = 3; // plan → run → re-plan, at most 3 times
const MAX_PLAN_STEPS = 6;

async function planAndExecute(userMessage: string, emit: Emit, signal?: AbortSignal) {
  const results: StepResult[] = [];

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const plan = await makePlan(userMessage, results, emit, signal); // PLAN (the LLM, thinking on)
    const ran = new Set(results.map((r) => key(r.step)));
    plan.steps = plan.steps.filter((step) => !ran.has(key(step))); // the plan is data: drop steps we already ran
    if (plan.steps.length === 0) break; // nothing new to do
    emit({ type: "plan", round, steps: plan.steps });

    for (const [index, step] of plan.steps.entries()) { // EXECUTE (our code, 0 tokens)
      const output = runStep(step);
      emit({ type: "plan_step", index, ok: !(output && typeof output === "object" && "error" in output) });
      results.push({ step, output });
    }
    if (plan.done) break;
  }

  return write(userMessage, results, emit, signal); // WRITE (the LLM, thinking off)
}

const key = (step: PlanStep) => step.tool + JSON.stringify(step.args ?? {}).toUpperCase();

async function makePlan(userMessage: string, results: StepResult[], emit: Emit, signal?: AbortSignal) {
  const sofar = results.length ? `\n\nResults so far:\n${JSON.stringify(results)}` : "";
  const r = await chatStream(
    [{ role: "system", content: PLANNER_PROMPT }, { role: "user", content: userMessage + sofar }],
    undefined,
    { json: true, signal, onThinking: (piece) => emit({ type: "thinking", text: piece }) }, // thinking ON: this is where the decision is
  );
  try {
    const plan = JSON.parse(r.text);
    return { steps: (plan.steps ?? []).slice(0, MAX_PLAN_STEPS) as PlanStep[], done: !!plan.done };
  } catch {
    return { steps: [], done: true }; // broken JSON → no plan; the writer works with what we have
  }
}

// The plan is data: check it before running it. Ep 2's runTool still validates the arguments.
function runStep(step: PlanStep) {
  if (!ALLOWED.includes(step.tool)) return { error: `Unknown tool "${step.tool}". Use only: ${ALLOWED.join(", ")}` };
  if (step.tool === "handoff") return createTicket(String(step.args?.issue ?? "customer problem"));
  return runTool({ id: "plan", type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } });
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
