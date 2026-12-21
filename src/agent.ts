// ShopAssist agent (end of Ep 2): memory + one tool, get_order_status.
// The model asks → our code runs the tool → we send the result → the model answers.

import { chat, type Message, type ToolCall } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { getOrderStatus } from "./orders.js";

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

// The model wrote these arguments, so treat them like user input.
// Never throw: return { error } so the model can explain it to the customer.
function runTool(call: ToolCall) {
  if (call.function.name !== "get_order_status") {
    return { error: `Unknown tool: ${call.function.name}` };
  }

  let args;
  try {
    args = JSON.parse(call.function.arguments); // a JSON *string* written by the model
  } catch {
    return { error: "Arguments were not valid JSON" };
  }

  const orderId = String(args.order_id ?? "").trim().toUpperCase();
  if (!/^UK-\d{4}$/.test(orderId)) {
    return { error: `"${args.order_id}" is not a valid order ID. It looks like UK-1234. Ask the customer for it.` };
  }

  return getOrderStatus(orderId);
}

const history: Message[] = [];

export async function agent(userMessage: string) {
  history.push({ role: "user", content: userMessage });
  trimHistory();

  const first = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools);

  if (first.toolCalls.length > 0) {
    history.push(first.message); // the assistant's "please call this" message

    for (const call of first.toolCalls) {
      const result = runTool(call);
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }

    const second = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools);
    history.push({ role: "assistant", content: second.text });
    return second;
  }

  history.push({ role: "assistant", content: first.text });
  return first;
}

// A turn can now be 4+ messages (user, tool call, tool result, answer).
// Cut whole turns only: a "tool" message without its request is an error for the LLM.
function trimHistory() {
  while (history.length > MAX_MESSAGES) {
    history.shift();
    while (history.length > 0 && history[0].role !== "user") history.shift();
  }
}

export function resetMemory() {
  history.length = 0;
}
