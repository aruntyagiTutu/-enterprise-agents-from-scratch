// Ep 3 · Step 2 — Turn `if` into `while`: the agent loop
// Copy this whole file into src/agent.ts, save, refresh the browser.
//
// One chat() inside a loop: THINK → ACT → OBSERVE, until the model stops asking for tools.
//
// Try: "Hi, I'm Arun. The jacket I bought doesn't fit. Can I return it?"
//   → find_orders → check_return_eligibility → "Yes, 18 days left. Shall I start it?"  (3 LLM calls)
// Try: "Yes please"                    → create_return → return number RT-xxxx (from the tool!)
// Try: "Can I return my scarf too?"    → check_return_eligibility(UK-1004) → window closed
// Try: "What's the status of all my orders?" → maybe several tool calls in ONE step (parallel)

import { chat, type Message } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { tools, runTool } from "./tools.js";

const history: Message[] = [];

export async function agent(userMessage: string) {
  history.push({ role: "user", content: userMessage });
  trimHistory();

  while (true) {
    const result = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools);
    history.push(result.message); // THINK (and maybe a tool request)

    if (result.toolCalls.length === 0) return result; // no tools asked → that's the answer

    for (const call of result.toolCalls) { // ACT
      const output = runTool(call);
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) }); // OBSERVE
    }
  }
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
