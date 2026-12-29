// Ep 7: Mastra memory replaces our history array and trimHistory.
// Every route (agent, workflows, plan-and-execute) writes to this same memory.
// Moved out of agent.ts in S2 Ep 1, because it doesn't change any more.
import { Memory } from "@mastra/memory";
import { InMemoryStore } from "@mastra/core/storage";
import { randomUUID } from "node:crypto";
import { MAX_MESSAGES } from "../config.js";

export const memory = new Memory({ storage: new InMemoryStore(), options: { lastMessages: MAX_MESSAGES } });
let thread = randomUUID(); // one conversation; a new id = a fresh memory
const resource = "customer";

export const conversation = () => ({ thread, resource }); // the current conversation

// The routes write to the same memory, through Mastra's API (the agent saves its own turns).
export async function remember(userMessage: string, reply: string) {
  if (!(await memory.getThreadById({ threadId: thread }))) await memory.createThread({ threadId: thread, resourceId: resource });
  const now = Date.now();
  const msg = (role: "user" | "assistant", text: string, at: number) => ({
    id: randomUUID(), role, createdAt: new Date(at), threadId: thread, resourceId: resource,
    content: { format: 2 as const, parts: [{ type: "text" as const, text }] },
  });
  await memory.saveMessages({ messages: [msg("user", userMessage, now - 1), msg("assistant", reply, now)] });
}

export function resetMemory() {
  thread = randomUUID(); // a new conversation; the old one stays in storage, unused
}
