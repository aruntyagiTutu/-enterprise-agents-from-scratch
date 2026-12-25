// Ep 3 · Step 1 — Show the problem (Ep 2's code, with the tools moved into tools.ts)
// Copy this whole file into src/agent.ts, save, refresh the browser.
//
// Try: "Hi, I'm Arun. The jacket I bought doesn't fit. Can I return it?"
//   → call 1 asks for find_orders. We run it. Call 2 asks for ANOTHER tool
//     (check_return_eligibility)... but our `if` only allows one round.
//   → the reply is EMPTY. Panel: call 2's finish = "tool_calls". The model wanted to keep going.

import { chat, type Message } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { tools, runTool } from "./tools.js";

const history: Message[] = [];

export async function agent(userMessage: string) {
  history.push({ role: "user", content: userMessage });
  trimHistory();

  const first = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools);

  if (first.toolCalls.length > 0) {
    history.push(first.message);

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

function trimHistory() {
  while (history.length > MAX_MESSAGES) {
    history.shift();
    while (history.length > 0 && history[0].role !== "user") history.shift();
  }
}

export function resetMemory() {
  history.length = 0;
}
