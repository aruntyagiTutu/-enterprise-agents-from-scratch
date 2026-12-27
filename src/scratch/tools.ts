// ShopAssist's tools: what the model SEES (definitions) and what our code DOES (runTool).
// Same pattern as Ep 2, just more tools. agent.ts only has to care about the loop.

import type { ToolCall } from "./llm.js";
import { getOrderStatus, findOrders, checkReturnEligibility, createReturn } from "../orders.js";

// ── Break-it switches for the episode (flip one, save, ask again) ──────────
export const BREAK = {
  eligibilityAlwaysFails: false, // Step 3: the tool keeps failing → watch MAX_STEPS stop the loop
  createReturnCrashes: false,    // Step 4: the tool THROWS → watch try/catch save the turn
};

// No real IDs in examples: small models copy them (it used to say "e.g. UK-1002" and qwen2 used it for every order!)
const orderIdParam = {
  order_id: { type: "string", description: "Order ID in the format UK-1234. Must come from the customer or from find_orders. Never make one up." },
};

export const tools = [
  {
    type: "function",
    function: {
      name: "get_order_status",
      description: "Look up an UrbanKart order by its ID. Returns status, items and delivery date. If you don't have the order ID, call find_orders first.",
      parameters: { type: "object", properties: orderIdParam, required: ["order_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "find_orders",
      description: "List a customer's orders (order IDs, items, status) by their name. Call this FIRST when the customer talks about something they bought but hasn't given an order ID. If you know their name, don't ask them for the order ID: use this.",
      parameters: {
        type: "object",
        properties: { customer_name: { type: "string", description: "The customer's first name, e.g. Arun" } },
        required: ["customer_name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_return_eligibility",
      description: "Check if an order can be returned (30-day window after delivery). Returns eligible true/false and the days left. Needs the order ID: if you don't have it, call find_orders first. Always use this before saying whether something can be returned. Never work out dates yourself.",
      parameters: { type: "object", properties: orderIdParam, required: ["order_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "create_return",
      description: "Start a return for an item in an order. Returns a return ID. Only call this after check_return_eligibility says eligible AND the customer has confirmed they want the return.",
      parameters: {
        type: "object",
        properties: {
          ...orderIdParam,
          item: { type: "string", description: "The item being returned, as named in the order" },
          reason: { type: "string", description: "Why the customer is returning it, e.g. doesn't fit" },
        },
        required: ["order_id", "item", "reason"],
      },
    },
  },
];

// The model wrote these arguments, so treat them like user input.
// Bad input → return { error } so the model can fix it on its next step.
export function runTool(call: ToolCall) {
  let args;
  try {
    args = JSON.parse(call.function.arguments || "{}"); // a JSON *string* written by the model
  } catch {
    return { error: "Arguments were not valid JSON" };
  }

  const orderId = String(args.order_id ?? "").trim().toUpperCase();
  const badOrderId = { error: `"${args.order_id}" is not a valid order ID. It looks like UK-1234.` };
  const validOrderId = /^UK-\d{4}$/.test(orderId);

  switch (call.function.name) {
    case "get_order_status":
      return validOrderId ? getOrderStatus(orderId) : badOrderId;

    case "find_orders":
      if (!args.customer_name) return { error: "customer_name is required. Ask the customer for their name." };
      return findOrders(String(args.customer_name));

    case "check_return_eligibility":
      if (BREAK.eligibilityAlwaysFails) return { error: "Temporary failure. Please retry the same call." };
      return validOrderId ? checkReturnEligibility(orderId) : badOrderId;

    case "create_return":
      if (BREAK.createReturnCrashes) throw new Error("Warehouse system timeout");
      if (!validOrderId) return badOrderId;
      if (!args.item || !args.reason) return { error: "item and reason are required" };
      return createReturn(orderId, String(args.item), String(args.reason));

    default:
      return { error: `Unknown tool: ${call.function.name}` };
  }
}
