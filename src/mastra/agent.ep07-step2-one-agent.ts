// Ep 7 Step 2: one Mastra agent, one tool. It replaces llm.ts AND our whole agent loop.
// Ask "Hi, I'm Arun. What did I order?". It works. Now open "What the LLM received": it's EMPTY.
// Our llm.ts never ran. The framework owns the LLM call now, and our window into it is gone.

import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { Emit } from "../scratch/llm.js";
import { SYSTEM_PROMPT } from "../config.js";
import { findOrders } from "../orders.js";
import { model } from "./model.js";

// zod replaces the JSON schema we wrote in tools.ts (and the checks in runTool)
const find_orders = createTool({
  id: "find_orders",
  description: "List a customer's orders (order IDs, items, status) by their name. Call this FIRST when the customer talks about something they bought but hasn't given an order ID.",
  inputSchema: z.object({ customer_name: z.string().min(1).describe("The customer's first name") }),
  execute: async ({ customer_name }) => findOrders(customer_name),
});

// The whole Ep 3 loop (THINK → ACT → OBSERVE, MAX_STEPS) is inside this object now
export const shopAssist = new Agent({
  id: "shopassist",
  name: "ShopAssist",
  instructions: SYSTEM_PROMPT, // config.ts, unchanged
  model, // ./model.ts: the same LLM_PROVIDER switch from .env
  tools: { find_orders },
});

export async function agent(userMessage: string, emit: Emit = () => {}, signal?: AbortSignal) {
  const stream = await shopAssist.stream(userMessage, { maxSteps: 5, abortSignal: signal });

  // The bridge: read Mastra's stream and emit OUR events, so the chat page doesn't change
  for await (const chunk of stream.fullStream) {
    if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    if (chunk.type === "text-delta") emit({ type: "token", text: chunk.payload.text });
    if (chunk.type === "tool-call") emit({ type: "tool_call", name: chunk.payload.toolName, args: JSON.stringify(chunk.payload.args) });
    if (chunk.type === "tool-result") emit({ type: "tool_result", name: chunk.payload.toolName, ok: true });
  }
  return { text: await stream.text };
}

export function resetMemory() {} // no memory yet: every message is a fresh start (try "What's my name?")
