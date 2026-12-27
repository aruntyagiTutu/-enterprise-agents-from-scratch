// Ep 7 Step 3: all four tools + memory. Our history array, trimHistory and runAgent are gone.
// Run the Ep 3 conversation: "I'm Arun, my jacket doesn't fit" → "yes please" → create_return.
// Break it: set lastMessages: 2 and watch it forget, like MAX_MESSAGES = 2 in Ep 1.

import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { Memory } from "@mastra/memory";
import { InMemoryStore } from "@mastra/core/storage";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Emit } from "../scratch/llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "../config.js";
import { findOrders, getOrderStatus, checkReturnEligibility, createReturn } from "../orders.js";
import { model } from "./model.js";

// ─── Tools: zod replaces the JSON schema AND the checks in runTool ────────────
// A bad ID ("order 5") never reaches our code: zod rejects it and the model sees the message.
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

export const shopAssist = new Agent({
  id: "shopassist",
  name: "ShopAssist",
  instructions: SYSTEM_PROMPT,
  model,
  tools: { find_orders, get_order_status, check_return_eligibility, create_return },
  memory,
});

export async function agent(userMessage: string, emit: Emit = () => {}, signal?: AbortSignal) {
  // every call says which conversation it belongs to; Mastra loads and saves the history
  const stream = await shopAssist.stream(userMessage, { memory: { thread, resource }, maxSteps: 5, abortSignal: signal });
  for await (const chunk of stream.fullStream) {
    if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    if (chunk.type === "text-delta") emit({ type: "token", text: chunk.payload.text });
    if (chunk.type === "tool-call") emit({ type: "tool_call", name: chunk.payload.toolName, args: JSON.stringify(chunk.payload.args) });
    if (chunk.type === "tool-result") emit({ type: "tool_result", name: chunk.payload.toolName, ok: !hasError(chunk.payload.result) });
    if (chunk.type === "tool-error") emit({ type: "tool_result", name: chunk.payload.toolName, ok: false });
  }
  return { text: await stream.text };
}

const hasError = (x: unknown) => !!x && typeof x === "object" && "error" in x;

export function resetMemory() {
  thread = randomUUID(); // a new conversation; the old one stays in storage, unused
}
