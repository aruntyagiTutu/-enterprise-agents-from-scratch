// Ep 7 Step 6 (final): one line, installSpy(), gives us our panel back (see spy.ts), and `npm run studio` opens Mastra Studio.
// ShopAssist on Mastra (end of Ep 7). Same behaviour as the hand-built agent in ../scratch/agent.ts:
// a router in front, workflows for the common cases, plan-and-execute + a critic for messages
// with several problems, and an agent as the safety net. All paths share one Mastra memory.
// What changed: Mastra owns the LLM calls, the tool loop, tool checks (zod) and memory.
// Ep 7 Step 6 added installSpy(): our "What the LLM received" panel works again.
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { createWorkflow, createStep } from "@mastra/core/workflows";
import { Memory } from "@mastra/memory";
import { InMemoryStore } from "@mastra/core/storage";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Emit } from "../scratch/llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "../config.js";
import { findOrders, getOrderStatus, checkReturnEligibility, createReturn, createTicket } from "../orders.js";
import { model, noThinking } from "./model.js";
import { installSpy, spyDone } from "./spy.js";

installSpy(); // keeps the "What the LLM received" panel working

// ─── Tools: zod replaces the JSON schema AND the checks in runTool ────────────
const orderId = z.string().regex(/^UK-\d{4}$/i, "An order ID looks like UK-1234").describe("Order ID like UK-1234. Must come from the customer or from find_orders. Never make one up.");

const find_orders = createTool({
  id: "find_orders",
  description: "List a customer's orders (order IDs, items, status) by their name. Call this FIRST when the customer talks about something they bought but hasn't given an order ID.",
  inputSchema: z.object({ customer_name: z.string().min(1).describe("The customer's first name") }),
  execute: async ({ customer_name }) => findOrders(customer_name),
});

const get_order_status = createTool({
  id: "get_order_status",
  description: "Look up an order by its ID. Returns status, items and delivery date.",
  inputSchema: z.object({ order_id: orderId }),
  execute: async ({ order_id }) => getOrderStatus(order_id.toUpperCase()),
});

const check_return_eligibility = createTool({
  id: "check_return_eligibility",
  description: "Check if an order can still be returned (30-day window, delivered).",
  inputSchema: z.object({ order_id: orderId }),
  execute: async ({ order_id }) => checkReturnEligibility(order_id.toUpperCase()),
});

const create_return = createTool({
  id: "create_return",
  description: "Create a return. Only after check_return_eligibility said yes AND the customer confirmed.",
  inputSchema: z.object({ order_id: orderId, item: z.string(), reason: z.string() }),
  execute: async ({ order_id, item, reason }) => createReturn(order_id.toUpperCase(), item, reason),
});

// ─── Memory: replaces our history array and trimHistory ───────────────────────
const memory = new Memory({ storage: new InMemoryStore(), options: { lastMessages: MAX_MESSAGES } });
let thread = randomUUID(); // one conversation; a new id = a fresh memory
const resource = "customer";

// ─── The agent: replaces llm.ts and our whole THINK → ACT → OBSERVE loop ──────
export const shopAssist = new Agent({
  id: "shopassist",
  name: "ShopAssist",
  instructions: SYSTEM_PROMPT,
  model,
  tools: { find_orders, get_order_status, check_return_eligibility, create_return },
  memory,
});

export async function agent(userMessage: string, emit: Emit = () => {}, signal?: AbortSignal) {
  const route = await router(userMessage);

  let text: string;
  if (route.intent === "return" && route.customerName) {
    emit({ type: "route", path: "workflow: return" });
    const facts = await runReturnWorkflow(route.customerName, emit);
    text = facts ? await write(userMessage, facts, emit, signal) : `I couldn't find any orders under the name ${route.customerName}. Could you share your order ID?`;
  } else if (route.intent === "complex") {
    emit({ type: "route", path: "plan-and-execute" });
    text = await planAndExecute(userMessage, emit, signal);
  } else if (route.intent === "order_status" && route.orderId) {
    emit({ type: "route", path: "workflow: order status" });
    emit({ type: "step", name: "getOrderStatus", args: route.orderId });
    text = await write(userMessage, getOrderStatus(route.orderId.toUpperCase()), emit, signal);
  } else {
    emit({ type: "route", path: "agent" });
    text = await runAgent(userMessage, emit, signal); // the agent saves the turn to memory itself
    await spyDone();
    return { text };
  }

  await remember(userMessage, text); // the routes write to the same memory, through Mastra's API
  await spyDone();
  return { text };
}

// The Ep 4 agent, now 10 lines: Mastra runs the loop. We only translate its stream into our events.
async function runAgent(userMessage: string, emit: Emit, signal?: AbortSignal) {
  const stream = await shopAssist.stream(userMessage, { memory: { thread, resource }, maxSteps: 5, abortSignal: signal });
  for await (const chunk of stream.fullStream) {
    if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    if (chunk.type === "text-delta") emit({ type: "token", text: chunk.payload.text });
    if (chunk.type === "tool-call") emit({ type: "tool_call", name: chunk.payload.toolName, args: JSON.stringify(chunk.payload.args) });
    if (chunk.type === "tool-result") emit({ type: "tool_result", name: chunk.payload.toolName, ok: !hasError(chunk.payload.result) });
    if (chunk.type === "tool-error") emit({ type: "tool_result", name: chunk.payload.toolName, ok: false });
  }
  return stream.text;
}

const hasError = (x: unknown) => !!x && typeof x === "object" && "error" in x;

async function remember(userMessage: string, reply: string) {
  if (!(await memory.getThreadById({ threadId: thread }))) await memory.createThread({ threadId: thread, resourceId: resource });
  const now = Date.now();
  const msg = (role: "user" | "assistant", text: string, at: number) => ({
    id: randomUUID(), role, createdAt: new Date(at), threadId: thread, resourceId: resource,
    content: { format: 2 as const, parts: [{ type: "text" as const, text }] },
  });
  await memory.saveMessages({ messages: [msg("user", userMessage, now - 1), msg("assistant", reply, now)] });
}

// ─── The router: structured output replaces "Reply with JSON only" + JSON.parse + try/catch ──
const Route = z.object({
  intent: z.enum(["return", "order_status", "complex", "other"]),
  customerName: z.string().nullable(),
  orderId: z.string().nullable(),
});

const routerAgent = new Agent({
  id: "router",
  name: "Router",
  // The schema replaced our "Reply with JSON only: {...}" line, so each intent now needs its meaning in words.
  instructions: `Classify the customer's message.
- "return": they want to return or send back ONE thing.
- "order_status": they ask where ONE order is, and give its order ID.
- "complex": TWO OR MORE problems or questions (for example a return AND a delivery question), even if one of them is a return.
- "other": anything else (greetings, what did I order, questions about the chat, store questions).
Count the customer's problems or questions first.`,
  model,
});

async function router(userMessage: string): Promise<z.infer<typeof Route>> {
  try {
    const r = await routerAgent.generate(userMessage, { structuredOutput: { schema: Route }, ...noThinking });
    return r.object ?? { intent: "other", customerName: null, orderId: null };
  } catch {
    return { intent: "other", customerName: null, orderId: null }; // still a default route
  }
}

// ─── Workflow: the return chain from Ep 5, as Mastra steps ────────────────────
const Orders = z.object({ orders: z.array(z.object({ orderId: z.string(), items: z.array(z.string()) })) });

const findStep = createStep({
  id: "find-orders",
  inputSchema: z.object({ name: z.string() }),
  outputSchema: Orders,
  execute: async ({ inputData }) => {
    const found = findOrders(inputData.name);
    return { orders: "error" in found ? [] : found.orders };
  },
});

const eligibilityStep = createStep({
  id: "check-eligibility",
  inputSchema: Orders,
  outputSchema: z.object({ facts: z.array(z.any()) }),
  execute: async ({ inputData }) => ({
    facts: inputData.orders.map((o) => ({ items: o.items, ...checkReturnEligibility(o.orderId) })),
  }),
});

export const returnWorkflow = createWorkflow({
  id: "return",
  inputSchema: z.object({ name: z.string() }),
  outputSchema: z.object({ facts: z.array(z.any()) }),
})
  .then(findStep)
  .then(eligibilityStep)
  .commit();

async function runReturnWorkflow(name: string, emit: Emit) {
  emit({ type: "step", name: "workflow: find-orders → check-eligibility", args: name });
  const run = await returnWorkflow.createRun();
  const result = await run.start({ inputData: { name } });
  if (result.status !== "success" || result.result.facts.length === 0) return null; // gate: no LLM needed
  return result.result.facts;
}

// The writer: turns facts into a friendly answer. No tools, no memory, thinking off.
const writer = new Agent({ id: "writer", name: "Writer", instructions: SYSTEM_PROMPT, model });

async function write(userMessage: string, facts: unknown, emit: Emit, signal?: AbortSignal, redo?: { draft: string; fix?: string[] }) {
  const fixNote = redo ? `\n\nYour previous draft:\n${redo.draft}\n\nA reviewer found these problems. Fix them, and keep everything else that was right:\n- ${(redo.fix ?? []).join("\n- ")}` : "";
  const stream = await writer.stream(`${userMessage}\n\nFacts from our system:\n${JSON.stringify(facts)}\n\nAnswer using only these facts.${fixNote}`, { abortSignal: signal, ...noThinking });
  for await (const piece of stream.textStream) emit({ type: "token", text: piece });
  return stream.text;
}

// ─── Plan-and-execute (Ep 6): the pattern is still ours, the plan is now a zod schema ──
const TOOL_NAMES = ["find_orders", "get_order_status", "check_return_eligibility", "handoff"] as const;
const Plan = z.object({
  steps: z.array(z.object({ tool: z.enum(TOOL_NAMES), args: z.record(z.string(), z.string()), why: z.string() })),
  done: z.boolean(),
});
type PlanStep = z.infer<typeof Plan>["steps"][number];
type StepResult = { step: PlanStep; output: unknown };

const planner = new Agent({
  id: "planner",
  name: "Planner",
  instructions: `You plan how to solve a customer's message for UrbanKart, an online clothing store.
Tools you can use:
- find_orders {"customer_name": "..."}: the customer's orders (order IDs, items, status)
- get_order_status {"order_id": "..."}: where an order is
- check_return_eligibility {"order_id": "..."}: can it be returned
- handoff {"issue": "..."}: give a problem to a human team (billing, double charges, damaged items, anything no tool can solve)
Rules:
- Cover EVERY problem in the message.
- Never invent order IDs. If you need one, plan find_orders now and set "done": false. You will be asked again with the results.
- Don't repeat steps that already have results.
- "done": true when, after these steps, we will know enough to answer every problem.`,
  model,
});

const MAX_ROUNDS = 3;
const MAX_PLAN_STEPS = 6;

async function planAndExecute(userMessage: string, emit: Emit, signal?: AbortSignal) {
  const results: StepResult[] = [];

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const plan = await makePlan(userMessage, results, emit, signal); // PLAN (thinking on)
    const ran = new Set(results.map((r) => key(r.step)));
    const steps = plan.steps.slice(0, MAX_PLAN_STEPS).filter((step) => !ran.has(key(step)));
    if (steps.length === 0) break;
    emit({ type: "plan", round, steps });

    for (const [index, step] of steps.entries()) { // EXECUTE (our code, 0 tokens)
      const output = await runStep(step);
      emit({ type: "plan_step", index, ok: !hasError(output) });
      results.push({ step, output });
    }
    if (plan.done) break;
  }

  const reply = await write(userMessage, results, emit, signal);
  return reflect(userMessage, results, reply, emit, signal);
}

const key = (step: PlanStep) => step.tool + JSON.stringify(step.args ?? {}).toUpperCase();

async function makePlan(userMessage: string, results: StepResult[], emit: Emit, signal?: AbortSignal) {
  const sofar = results.length ? `\n\nResults so far:\n${JSON.stringify(results)}` : "";
  try {
    const stream = await planner.stream(userMessage + sofar, { structuredOutput: { schema: Plan }, abortSignal: signal });
    for await (const chunk of stream.fullStream) {
      if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    }
    return (await stream.object) ?? { steps: [], done: true };
  } catch {
    return { steps: [], done: true }; // a broken plan → the writer works with what we have
  }
}

// The plan is data. zod already checked the tool names; Mastra tools check the arguments.
async function runStep(step: PlanStep) {
  if (step.tool === "handoff") return createTicket(step.args.issue ?? "customer problem");
  const tool = { find_orders, get_order_status, check_return_eligibility }[step.tool] as unknown as {
    inputSchema: z.ZodType;
    execute: (input: unknown) => Promise<unknown>;
  };
  const args = tool.inputSchema.safeParse(step.args); // the same zod check the agent's tool calls get
  if (!args.success) return { error: args.error.issues[0]?.message ?? "bad arguments" };
  try {
    return await tool.execute(args.data);
  } catch (err) {
    return { error: (err as Error).message };
  }
}

// ─── Reflection (Ep 6): a checklist critic, max 2 fix rounds ──────────────────
const Verdict = z.object({ ok: z.boolean(), fix: z.array(z.string()).optional() });

const critic = new Agent({
  id: "critic",
  name: "Critic",
  instructions: `You review a customer support reply before it is sent. Checklist:
1. It answers EVERY problem in the customer's message.
2. It uses only facts from the tool results (no invented dates, IDs or promises).
3. It gives the customer every ID they need (order IDs, ticket IDs).
4. Calm and sorry in tone. Plain text, short.
Only report problems from this checklist. Don't nitpick style.
If it passes, ok is true. If not, ok is false and fix lists what is wrong, in a few words each.`,
  model,
});

const MAX_FIXES = 2;

async function reflect(userMessage: string, results: StepResult[], reply: string, emit: Emit, signal?: AbortSignal) {
  for (let round = 1; round <= MAX_FIXES; round++) {
    const verdict = await critique(userMessage, results, reply, emit, signal);
    emit({ type: "critique", ok: verdict.ok, fix: verdict.fix });
    if (verdict.ok) break;
    reply = await write(userMessage, results, emit, signal, { draft: reply, fix: verdict.fix });
  }
  return reply;
}

async function critique(userMessage: string, results: StepResult[], reply: string, emit: Emit, signal?: AbortSignal) {
  try {
    const stream = await critic.stream(
      `Customer's message:\n${userMessage}\n\nTool results:\n${JSON.stringify(results)}\n\nReply to review:\n${reply}`,
      { structuredOutput: { schema: Verdict }, abortSignal: signal }, // thinking on: judging is a real decision
    );
    for await (const chunk of stream.fullStream) {
      if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    }
    return (await stream.object) ?? { ok: true };
  } catch {
    return { ok: true }; // a broken critic must not block the reply
  }
}

export function resetMemory() {
  thread = randomUUID(); // a new conversation; the old one stays in storage, unused
}
