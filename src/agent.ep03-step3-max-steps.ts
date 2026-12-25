// Ep 3 · Step 3 — Add the safety exit: MAX_STEPS
// Copy this whole file into src/agent.ts, save, refresh the browser.
//
// Demo (reliable): change MAX_STEPS below to 1, save.
// Try: "Hi, I'm Arun. The jacket I bought doesn't fit. Can I return it?"
//   → it needs a tool AND an answer (2+ LLM calls), we allow 1 → the polite fallback.
//     Exit 2: WE stopped it. (With 1 step it is Ep 2 again, minus the second call.)
// Then set MAX_STEPS back to 5.
//
// Optional: set BREAK.eligibilityAlwaysFails = true in src/tools.ts. qwen3 retries
// a couple of times and then gives up BY ITSELF. Point: good models often stop,
// but you can't count on it, so the limit must be in code.

import { chat, type Message } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { tools, runTool } from "./tools.js";

const MAX_STEPS = 5;

const history: Message[] = [];

export async function agent(userMessage: string) {
  history.push({ role: "user", content: userMessage });
  trimHistory();

  for (let step = 1; step <= MAX_STEPS; step++) {
    const result = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools);
    history.push(result.message); // THINK

    if (result.toolCalls.length === 0) return result; // exit 1: the model is done

    for (const call of result.toolCalls) { // ACT
      const output = runTool(call);
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) }); // OBSERVE
    }
  }

  // exit 2: WE stop it. Never loop forever, never crash: hand over politely.
  const text = "Sorry, I couldn't finish that. Let me connect you to a human colleague.";
  history.push({ role: "assistant", content: text });
  return { text };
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
