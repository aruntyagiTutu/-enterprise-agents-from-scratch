// ShopAssist agent (end of Ep 6): a router in front, workflows for the common cases,
// plan-and-execute + a critic for messages with several problems,
// and the Ep 4 agent as the safety net for everything else. All paths share one memory.

import { chat, chatStream, type Message, type Emit } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "../config.js";
import { tools, runTool } from "./tools.js";
import { findOrders, checkReturnEligibility, getOrderStatus, createTicket } from "../orders.js";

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
// Ep 6: can also fix a draft, given the critic's notes.
async function write(userMessage: string, facts: unknown, emit: Emit, signal?: AbortSignal, redo?: { draft: string; fix?: string[] }) {
  const fixNote = redo ? `\n\nYour previous draft:\n${redo.draft}\n\nA reviewer found these problems. Fix them, and keep everything else that was right:\n- ${(redo.fix ?? []).join("\n- ")}` : "";
  const result = await chatStream(
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `${userMessage}\n\nFacts from our system:\n${JSON.stringify(facts)}\n\nAnswer using only these facts.${fixNote}` },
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

  const reply = await write(userMessage, results, emit, signal);
  return reflect(userMessage, results, reply, emit, signal); // Ep 6 Step 4: critic + fix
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

// ─── Ep 6: reflection. A checklist critic, max 2 fix rounds ────────────────────
const CRITIC_PROMPT = `You review a customer support reply before it is sent. Checklist:
1. It answers EVERY problem in the customer's message.
2. It uses only facts from the tool results (no invented dates, IDs or promises).
3. It gives the customer every ID they need (order IDs, ticket IDs).
4. Calm and sorry in tone. Plain text, short.
Only report problems from this checklist. Don't nitpick style.
Reply with JSON only: {"ok": true} or {"ok": false, "fix": ["what is wrong, in a few words", ...]}`;

const MAX_FIXES = 2;

async function reflect(userMessage: string, results: StepResult[], reply: string, emit: Emit, signal?: AbortSignal) {
  for (let round = 1; round <= MAX_FIXES; round++) {
    const verdict = await critique(userMessage, results, reply, emit, signal);
    emit({ type: "critique", ok: verdict.ok, fix: verdict.fix });
    if (verdict.ok) break;
    reply = await write(userMessage, results, emit, signal, { draft: reply, fix: verdict.fix });
  }
  return reply; // after 2 rounds we send the best we have. Never loop forever.
}

async function critique(userMessage: string, results: StepResult[], reply: string, emit: Emit, signal?: AbortSignal) {
  const r = await chatStream(
    [
      { role: "system", content: CRITIC_PROMPT },
      { role: "user", content: `Customer's message:\n${userMessage}\n\nTool results:\n${JSON.stringify(results)}\n\nReply to review:\n${reply}` },
    ],
    undefined,
    { json: true, signal, onThinking: (piece) => emit({ type: "thinking", text: piece }) }, // thinking ON: judging is a real decision (try think: false and watch it nitpick)
  );
  try {
    const v = JSON.parse(r.text);
    return { ok: v.ok === true, fix: Array.isArray(v.fix) ? (v.fix as string[]) : undefined };
  } catch {
    return { ok: true }; // a broken critic must not block the reply
  }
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
