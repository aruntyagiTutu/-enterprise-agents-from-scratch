// Ep 3 · Step 4 — Catch tool crashes (final Ep 3 code)
// Copy this whole file into src/agent.ts, save, refresh the browser.
//
// Demo: FIRST, with the Step 3 file still in agent.ts, set BREAK.createReturnCrashes = true in src/tools.ts.
//   "Hi, I'm Arun. I want to return my jacket, it doesn't fit." → confirm with "Yes" →
//   create_return THROWS → red error in the chat, the turn is lost.
// THEN copy this file in (adds try/catch) and try again →
//   ShopAssist apologises: the returns system has a problem, offers a human.
// Then set createReturnCrashes back to false.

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
      let output;
      try {
        output = runTool(call);
      } catch (err) {
        output = { error: `Tool crashed: ${(err as Error).message}` }; // the model sees this, not the customer
      }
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
