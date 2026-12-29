// S2 Ep 1 · Step 1 of 6: the starting point
// Copy this whole file into src/mastra/agent.ts and save.
//
// What's different from before: nothing. This is the Ep 7 final agent. Only the stable parts moved
// to their own files (tools.ts, memory.ts, workflows.ts, writer.ts, plan-reflect.ts).
//
// Try: "Can I return earrings?" → the router sends it to the return workflow with a made-up name:
// "I couldn't find any orders under the name customer."

// ShopAssist on Mastra (end of Ep 7). Same behaviour as the hand-built agent in ../scratch/agent.ts:
// a router in front, workflows for the common cases, plan-and-execute + a critic for messages
// with several problems, and an agent as the safety net. All paths share one Mastra memory.
// What changed: Mastra owns the LLM calls, the tool loop, tool checks (zod) and memory.
// Ep 7 Step 6 added installSpy(): our "What the LLM received" panel works again.
// S2 Ep 1: the parts that don't change any more moved to their own files (tools, memory, workflows,
// writer, plan-reflect). This file keeps what we edit on camera: the agent, the router and the routes.
import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import type { Emit } from "../scratch/llm.js";
import { SYSTEM_PROMPT } from "../config.js";
import { getOrderStatus } from "../orders.js";
import { model, noThinking } from "./model.js";
import { installSpy, spyDone } from "./spy.js";
import { tools, hasError } from "./tools.js";
import { memory, conversation, remember } from "./memory.js";
import { runReturnWorkflow } from "./workflows.js";
import { write } from "./writer.js";
import { planAndExecute } from "./plan-reflect.js";

export { returnWorkflow } from "./workflows.js"; // for Mastra Studio (index.ts)
export { resetMemory } from "./memory.js"; // for the chat page's "New chat" button

installSpy(); // keeps the "What the LLM received" panel working

// ─── The agent: replaces llm.ts and our whole THINK → ACT → OBSERVE loop ──────
export const shopAssist = new Agent({
  id: "shopassist",
  name: "ShopAssist",
  instructions: SYSTEM_PROMPT,
  model,
  tools,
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

  await remember(userMessage, text); // the routes write to the same memory
  await spyDone();
  return { text };
}

// The Ep 4 agent, now 10 lines: Mastra runs the loop. We only translate its stream into our events.
async function runAgent(userMessage: string, emit: Emit, signal?: AbortSignal) {
  const stream = await shopAssist.stream(userMessage, { memory: conversation(), maxSteps: 5, abortSignal: signal });
  for await (const chunk of stream.fullStream) {
    if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    if (chunk.type === "text-delta") emit({ type: "token", text: chunk.payload.text });
    if (chunk.type === "tool-call") emit({ type: "tool_call", name: chunk.payload.toolName, args: JSON.stringify(chunk.payload.args) });
    if (chunk.type === "tool-result") emit({ type: "tool_result", name: chunk.payload.toolName, ok: !hasError(chunk.payload.result) });
    if (chunk.type === "tool-error") emit({ type: "tool_result", name: chunk.payload.toolName, ok: false });
  }
  return stream.text;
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
