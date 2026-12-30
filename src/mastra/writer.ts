// Ep 5-7: the writer turns facts from our code into a friendly answer. No tools, no memory, thinking off.
// Moved out of agent.ts in S2 Ep 1, because it doesn't change any more.
// S2 Ep 2: the prompt has no store facts any more, so it can't answer rules from memory.
import { Agent } from "@mastra/core/agent";
import type { Emit } from "../scratch/llm.js";
import { AGENT_PROMPT } from "../config.js";
import { model, noThinking } from "./model.js";

const writer = new Agent({ id: "writer", name: "Writer", instructions: AGENT_PROMPT, model });

export async function write(userMessage: string, facts: unknown, emit: Emit, signal?: AbortSignal, redo?: { draft: string; fix?: string[] }) {
  const fixNote = redo ? `\n\nYour previous draft:\n${redo.draft}\n\nA reviewer found these problems. Fix them, and keep everything else that was right:\n- ${(redo.fix ?? []).join("\n- ")}` : "";
  const stream = await writer.stream(`${userMessage}\n\nFacts from our system:\n${JSON.stringify(facts)}\n\nAnswer using only these facts.${fixNote}`, { abortSignal: signal, ...noThinking });
  for await (const piece of stream.textStream) emit({ type: "token", text: piece });
  return stream.text;
}
