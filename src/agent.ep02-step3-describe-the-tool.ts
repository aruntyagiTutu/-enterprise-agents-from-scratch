// Ep 2 · Step 3 — Describe the tool, and watch the model ASK
// (Step 2 was showing src/orders.ts: getOrderStatus is a normal function, nothing "AI" about it.)
// Copy this whole file into src/agent.ts, save, refresh the browser.
//
// New here: the `tools` list, passed to chat(). We do NOT run the tool yet.
//
// Try: "Where is my order UK-1002?"
//   → the reply is EMPTY. Panel: finish = "tool_calls", and the model asked for
//     get_order_status({"order_id":"UK-1002"}). It didn't look anything up. It asked US to.
// Try: "Hi!"
//   → normal answer, no tool call. The model decides when it needs a tool.

import { chat, type Message } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";

// What the model sees about our tool: a name, a description (a prompt!) and a JSON Schema
const tools = [
  {
    type: "function",
    function: {
      name: "get_order_status",
      description:
        "Look up an UrbanKart order by its ID (like UK-1002). Returns status, items and delivery date. " +
        "If the customer hasn't given an order ID, ask for it. Never guess one.",
      parameters: {
        type: "object",
        properties: {
          order_id: { type: "string", description: "Order ID, e.g. UK-1002" },
        },
        required: ["order_id"],
      },
    },
  },
];

const history: Message[] = [];

export async function agent(userMessage: string) {
  history.push({ role: "user", content: userMessage });
  while (history.length > MAX_MESSAGES) history.splice(0, 2);

  const result = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools);

  history.push({ role: "assistant", content: result.text });
  return result;
}

export function resetMemory() {
  history.length = 0;
}
