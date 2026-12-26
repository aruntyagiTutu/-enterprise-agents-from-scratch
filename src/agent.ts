// ShopAssist agent (end of Ep 4): the agent loop, streamed live.
// Same THINK → ACT → OBSERVE loop as Ep 3. Now it announces what it's doing (emit)
// and the Stop button really stops the LLM (signal).

import { chatStream, type Message, type Emit } from "./llm.js";
import { SYSTEM_PROMPT, MAX_MESSAGES } from "./config.js";
import { tools, runTool } from "./tools.js";

const MAX_STEPS = 5;

const history: Message[] = [];

export async function agent(userMessage: string, emit: Emit = () => {}, signal?: AbortSignal) {
  history.push({ role: "user", content: userMessage });
  trimHistory();

  for (let step = 1; step <= MAX_STEPS; step++) {
    const result = await chatStream([{ role: "system", content: SYSTEM_PROMPT }, ...history], tools, {
      onToken: (piece) => emit({ type: "token", text: piece }), // each piece goes straight to the browser
      onThinking: (piece) => emit({ type: "thinking", text: piece }), // so does the model's reasoning
      signal, // Stop → abort the LLM request
    });
    history.push(result.message); // THINK

    if (result.toolCalls.length === 0) return result; // exit 1: the model is done

    for (const call of result.toolCalls) { // ACT
      emit({ type: "tool_call", name: call.function.name, args: call.function.arguments });
      let output;
      try {
        output = runTool(call);
      } catch (err) {
        output = { error: `Tool crashed: ${(err as Error).message}` }; // the model sees this, not the customer
      }
      emit({ type: "tool_result", name: call.function.name, ok: !("error" in output) });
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
