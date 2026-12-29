// Ep 7: ShopAssist's order tools. zod replaces the JSON schema AND the checks in runTool.
// Moved out of agent.ts in S2 Ep 1, because it doesn't change any more.
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { findOrders, getOrderStatus, checkReturnEligibility, createReturn } from "../orders.js";

const orderId = z.string().regex(/^UK-\d{4}$/i, "An order ID looks like UK-1234").describe("Order ID like UK-1234. Must come from the customer or from find_orders. Never make one up.");

export const find_orders = createTool({
  id: "find_orders",
  description: "List a customer's orders (order IDs, items, status) by their name. Call this FIRST when the customer talks about something they bought but hasn't given an order ID.",
  inputSchema: z.object({ customer_name: z.string().min(1).describe("The customer's first name") }),
  execute: async ({ customer_name }) => findOrders(customer_name),
});

export const get_order_status = createTool({
  id: "get_order_status",
  description: "Look up an order by its ID. Returns status, items and delivery date.",
  inputSchema: z.object({ order_id: orderId }),
  execute: async ({ order_id }) => getOrderStatus(order_id.toUpperCase()),
});

export const check_return_eligibility = createTool({
  id: "check_return_eligibility",
  description: "Check if an order can still be returned (30-day window, delivered).",
  inputSchema: z.object({ order_id: orderId }),
  execute: async ({ order_id }) => checkReturnEligibility(order_id.toUpperCase()),
});

export const create_return = createTool({
  id: "create_return",
  description: "Create a return. Only after check_return_eligibility said yes AND the customer confirmed.",
  inputSchema: z.object({ order_id: orderId, item: z.string(), reason: z.string() }),
  execute: async ({ order_id, item, reason }) => createReturn(order_id.toUpperCase(), item, reason),
});

export const tools = { find_orders, get_order_status, check_return_eligibility, create_return };

export const hasError = (x: unknown) => !!x && typeof x === "object" && "error" in x;
