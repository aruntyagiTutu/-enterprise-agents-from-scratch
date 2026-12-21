// Ep 2 · Step 1 — Show the problem (this is exactly the Ep 1 final agent.ts)
// Copy this whole file into src/agent.ts, save, refresh the browser.
//
// Try: "Where is my order UK-1002?"
//   → it makes up a status, or tells you to "check your account". It has no way to know.

import { chat, type Message } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";

const history: Message[] = []; // ← this array IS the memory

export async function agent(userMessage: string) {
  history.push({ role: "user", content: userMessage });

  // Keep memory small: drop the oldest user/assistant pair when it gets too long
  while (history.length > MAX_MESSAGES) history.splice(0, 2);

  const result = await chat([{ role: "system", content: SYSTEM_PROMPT }, ...history]);

  history.push({ role: "assistant", content: result.text });
  return result;
}

export function resetMemory() {
  history.length = 0; // the "New chat" button calls this
}
