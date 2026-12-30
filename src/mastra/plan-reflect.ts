// Ep 6 on Mastra: plan-and-execute + a checklist critic, for messages with several problems.
// Moved out of agent.ts in S2 Ep 1, because it doesn't change any more.
// S2 Ep 2: agent.ts can hand the planner more tools (planAndExecute's last argument), like search_policies.
import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import type { Emit } from "../scratch/llm.js";
import { createTicket } from "../orders.js";
import { model } from "./model.js";
import { find_orders, get_order_status, check_return_eligibility, hasError } from "./tools.js";
import { write } from "./writer.js";

// ─── Plan-and-execute (Ep 6): the pattern is still ours, the plan is now a zod schema ──
const ORDER_TOOLS = { find_orders, get_order_status, check_return_eligibility };
type Tools = Record<string, { description: string; inputSchema?: unknown; execute?: unknown }>;

const planSchema = (names: string[]) =>
  z.object({
    steps: z.array(z.object({ tool: z.enum(names as [string, ...string[]]), args: z.record(z.string(), z.string()), why: z.string() })),
    done: z.boolean(),
  });
type PlanStep = { tool: string; args: Record<string, string>; why: string };
type StepResult = { step: PlanStep; output: unknown };

// A planner line for an extra tool, from its own zod schema: - search_policies {"query": "..."}: <description>
function toolLine(id: string, tool: Tools[string]) {
  const shape = (tool.inputSchema as z.ZodObject<z.ZodRawShape> | undefined)?.shape ?? {};
  const args = Object.entries(shape).map(([key, s]) => {
    let inner = s as z.ZodType;
    while (inner instanceof z.ZodOptional) inner = inner.unwrap() as z.ZodType;
    const value = inner instanceof z.ZodEnum ? (inner.options as string[]).join(" | ") : "...";
    return `"${key}": "${value}"${s instanceof z.ZodOptional ? " (optional)" : ""}`;
  });
  return `- ${id} {${args.join(", ")}}: ${tool.description}`;
}

const makePlanner = (extraTools: Tools) =>
  new Agent({
    id: "planner",
    name: "Planner",
    instructions: `You plan how to solve a customer's message for UrbanKart, an online clothing store.
Tools you can use:
- find_orders {"customer_name": "..."}: the customer's orders (order IDs, items, status)
- get_order_status {"order_id": "..."}: where an order is
- check_return_eligibility {"order_id": "..."}: can it be returned
- handoff {"issue": "..."}: give a problem to a human team (billing, double charges, damaged items, anything no tool can solve)
${Object.entries(extraTools).map(([id, tool]) => toolLine(id, tool) + "\n").join("")}Rules:
- Cover EVERY problem in the message.
- Never invent order IDs. If you need one, plan find_orders now and set "done": false. You will be asked again with the results.
- Don't repeat steps that already have results.
- "done": true when, after these steps, we will know enough to answer every problem.`,
    model,
  });

const MAX_ROUNDS = 3;
const MAX_PLAN_STEPS = 6;

export async function planAndExecute(userMessage: string, emit: Emit, signal?: AbortSignal, extraTools: Tools = {}) {
  const results: StepResult[] = [];
  const tools = { ...ORDER_TOOLS, ...extraTools } as Tools;
  const planner = makePlanner(extraTools);
  const Plan = planSchema([...Object.keys(tools), "handoff"]);

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const plan = await makePlan(planner, Plan, userMessage, results, emit, signal); // PLAN (thinking on)
    const ran = new Set(results.map((r) => key(r.step)));
    const steps = plan.steps.slice(0, MAX_PLAN_STEPS).filter((step) => !ran.has(key(step)));
    if (steps.length === 0) break;
    emit({ type: "plan", round, steps });

    for (const [index, step] of steps.entries()) { // EXECUTE (our code, 0 tokens)
      const output = await runStep(step, tools);
      emit({ type: "plan_step", index, ok: !hasError(output) });
      results.push({ step, output });
    }
    if (plan.done) break;
  }

  const reply = await write(userMessage, results, emit, signal);
  return reflect(userMessage, results, reply, emit, signal);
}

const key = (step: PlanStep) => step.tool + JSON.stringify(step.args ?? {}).toUpperCase();

async function makePlan(planner: Agent, Plan: ReturnType<typeof planSchema>, userMessage: string, results: StepResult[], emit: Emit, signal?: AbortSignal) {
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
async function runStep(step: PlanStep, tools: Tools) {
  if (step.tool === "handoff") return createTicket(step.args.issue ?? "customer problem");
  const tool = tools[step.tool] as unknown as {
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
