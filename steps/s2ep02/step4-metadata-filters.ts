// S2 Ep 2 · Step 4: metadata filters
// What's different from the last step:
//   + tool input: policy (optional: returns | shipping | warranty) → passed to searchPolicies
//   ~ searchPolicies(question, topK, policy): filter { source: "warranty.md" } in store.query
//   ~ SEARCH_RULES: "...or without the policy filter"
//   + console.log of every search, with its filter (server terminal)
// Try:
//   "I washed my jacket and it shrank, is that covered?"   (agent picks warranty ✓)
//   the scarf question again (the planner tends to pick returns ✗ and never sees the warranty)
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { readFileSync, readdirSync } from "node:fs";
import { MDocument } from "@mastra/rag";
import { PgVector } from "@mastra/pg";
import type { Emit } from "../scratch/llm.js";
import { AGENT_PROMPT } from "../config.js";
import { getOrderStatus } from "../orders.js";
import { model, noThinking } from "./model.js";
import { installSpy, spyDone } from "./spy.js";
import { tools, hasError } from "./tools.js";
import { memory, conversation, remember } from "./memory.js";
import { runReturnWorkflow } from "./workflows.js";
import { write } from "./writer.js";
import { planAndExecute } from "./plan-reflect.js";

export { returnWorkflow } from "./workflows.js"; // for Mastra Studio (index.ts)
export { resetMemory } from "./memory.js"; // for the chat page's "New chat" button

installSpy(); // keeps the "What the LLM received" panel working

// ─── S2 Ep 2: search is a tool now. The agent decides whether, what and how often to search ──
export const search_policies = createTool({
  id: "search_policies",
  description: "Search UrbanKart's policy documents (returns, refunds, delivery, warranty, damaged items). Returns the most relevant passages. Use it for ANY question about store rules, and answer only from what it returns.",
  inputSchema: z.object({
    query: z.string().describe("What to look for, as a short standalone question. Include details from the conversation (item, payment method, country)."),
    policy: z.enum(["returns", "shipping", "warranty"]).optional().describe("Only search this document, if you know which one."),
  }),
  execute: async ({ query, policy }) => {
    const hits = await searchPolicies(query, 3, policy); // the model picks the filter
    return hits.length ? hits.map((h) => ({ source: h.source, text: h.text })) : { result: "nothing relevant found" };
  },
});

// The store facts are gone from the prompt (AGENT_PROMPT). If they're there, the agent answers from them instead of searching.
const SEARCH_RULES = `
- You don't know UrbanKart's rules by heart. For anything about returns, refunds, delivery, warranty or damaged items, call search_policies and answer only from what it returns.
- One message can need both: order tools for the facts about their order, search_policies for the rules.
- If the order tools say no (for example the return window has closed), search the policies for other options before you answer.
- If the results don't answer the question, search again with different words, or without the policy filter.
- Never state a rule, time limit or price that search_policies didn't give you in this conversation. Not even "usually".
- Never end your reply with "let me check" or "I'll look into it": call the tool now, then answer.`;

// ─── The agent: replaces llm.ts and our whole THINK → ACT → OBSERVE loop ──────
export const shopAssist = new Agent({
  id: "shopassist",
  name: "ShopAssist",
  instructions: AGENT_PROMPT + SEARCH_RULES,
  model,
  tools: { ...tools, search_policies },
  memory,
});

export async function agent(userMessage: string, emit: Emit = () => {}, signal?: AbortSignal) {
  const route = await router(userMessage);

  let text: string;
  if (route.intent === "return" && route.customerName) {
    emit({ type: "route", path: "workflow: return" });
    const facts = await runReturnWorkflow(route.customerName, emit);
    text = facts ? await write(userMessage, facts, emit, signal) : `I couldn't find any orders under the name ${route.customerName}. Could you share your order ID?`;
  } else if (route.intent === "complex") {
    emit({ type: "route", path: "plan-and-execute" });
    text = await planAndExecute(userMessage, emit, signal, { search_policies }); // the planner can search too
  } else if (route.intent === "order_status" && route.orderId) {
    emit({ type: "route", path: "workflow: order status" });
    emit({ type: "step", name: "getOrderStatus", args: route.orderId });
    text = await write(userMessage, getOrderStatus(route.orderId.toUpperCase()), emit, signal);
  } else {
    // "policy" questions land here now: the agent searches with its own query, as often as it needs
    emit({ type: "route", path: "agent" });
    text = await runAgent(userMessage, emit, signal); // the agent saves the turn to memory itself
    await spyDone();
    return { text };
  }

  await remember(userMessage, text); // the routes write to the same memory
  await spyDone();
  return { text };
}

// The Ep 4 agent, now 10 lines: Mastra runs the loop. We only translate its stream into our events.
async function runAgent(userMessage: string, emit: Emit, signal?: AbortSignal) {
  const stream = await shopAssist.stream(userMessage, { memory: conversation(), maxSteps: 5, abortSignal: signal });
  for await (const chunk of stream.fullStream) {
    if (chunk.type === "reasoning-delta") emit({ type: "thinking", text: chunk.payload.text });
    if (chunk.type === "text-delta") emit({ type: "token", text: chunk.payload.text });
    if (chunk.type === "tool-call") emit({ type: "tool_call", name: chunk.payload.toolName, args: JSON.stringify(chunk.payload.args) });
    if (chunk.type === "tool-result") emit({ type: "tool_result", name: chunk.payload.toolName, ok: !hasError(chunk.payload.result) });
    if (chunk.type === "tool-error") emit({ type: "tool_result", name: chunk.payload.toolName, ok: false });
  }
  return stream.text;
}

// ─── The router: structured output replaces "Reply with JSON only" + JSON.parse + try/catch ──
const Route = z.object({
  intent: z.enum(["return", "order_status", "complex", "policy", "other"]),
  customerName: z.string().nullable(),
  orderId: z.string().nullable(),
});

const routerAgent = new Agent({
  id: "router",
  name: "Router",
  // The schema replaced our "Reply with JSON only: {...}" line, so each intent now needs its meaning in words.
  instructions: `Classify the customer's message.
- "return": they want to return or send back ONE thing.
- "order_status": they ask where ONE order is, and give its order ID.
- "complex": TWO OR MORE problems or questions (for example a return AND a delivery question), even if one of them is a return.
  Also "complex": something they bought is damaged, faulty or broken (it needs their order AND the warranty rules).
- "policy": a general question about the store's rules, like "can I return swimwear?", refund times, delivery options and prices, warranty. Not about one of their own orders.
- "other": anything else (greetings, what did I order, questions about the chat).
Count the customer's problems or questions first.
customerName and orderId: only if the customer wrote them, otherwise null.`,
  model,
});

async function router(userMessage: string): Promise<z.infer<typeof Route>> {
  try {
    const r = await routerAgent.generate(userMessage, { structuredOutput: { schema: Route }, ...noThinking });
    return r.object ?? { intent: "other", customerName: null, orderId: null };
  } catch {
    return { intent: "other", customerName: null, orderId: null }; // still a default route
  }
}

// ─── Policies (S2 Ep 1): answer store questions from docs/policies/, not from the model's memory ──
const POLICY_DIR = "docs/policies";

// Embeddings: text → 768 numbers. Always Ollama, whatever LLM_PROVIDER says (Groq has no embeddings).
// The chat model can change; the embedding model must not, or old vectors stop matching new questions.
const EMBED_URL = "http://localhost:11434/v1/embeddings";
const EMBED_MODEL = "nomic-embed-text";

async function embed(texts: string[]): Promise<number[][]> {
  const res = await fetch(EMBED_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBED_MODEL, input: texts }),
  });
  if (!res.ok) throw new Error(`embeddings failed (${res.status}): is Ollama running? ollama pull ${EMBED_MODEL}`);
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  return json.data.map((d) => d.embedding);
}

// nomic-embed-text was trained with task prefixes: one for stored chunks, one for questions.
const DOC = "search_document: ", QUERY = "search_query: ";

// Chunking: one topic per piece. Our docs are Markdown, so we cut at the headings.
type Chunk = { text: string; source: string };

async function chunkPolicies(): Promise<Chunk[]> {
  const chunks: Chunk[] = [];
  for (const file of readdirSync(POLICY_DIR)) {
    const doc = MDocument.fromMarkdown(readFileSync(`${POLICY_DIR}/${file}`, "utf8"));
    const pieces = await doc.chunk({ strategy: "markdown", maxSize: 600, overlap: 50 });
    for (const p of pieces) chunks.push({ text: p.text, source: file });
  }
  return chunks;
}

// The vectors now live in Postgres (pgvector). Same maths as our cosine, with an index, for millions of rows.
const store = new PgVector({
  id: "policies",
  connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:shopassist@localhost:5433/postgres",
});
const INDEX = "policies";

// A safety net, not the fix: right answers score ~0.66+, gift wrapping 0.625, the weather 0.554.
const MIN_SCORE = 0.6;

// INGEST (once per start): chunk → embed → store. Starts clean, so a restart = a fresh index.
let ready: Promise<boolean> | undefined;

async function ingest() {
  const chunks = await chunkPolicies();
  const vectors = await embed(chunks.map((c) => DOC + c.text));
  await store.deleteIndex({ indexName: INDEX }).catch(() => {}); // nothing to delete on the first run
  await store.createIndex({ indexName: INDEX, dimension: vectors[0].length });
  await store.upsert({ indexName: INDEX, vectors, metadata: chunks }); // metadata = { text, source }
  console.log(`ingested ${chunks.length} chunks into pgvector, ${vectors[0].length} numbers each`);
}

// Start ingesting when the server starts (in the background), so it's ready before the first question.
// If Docker or Ollama is down, the server still starts and the next policy question tries again.
const startIngest = () =>
  (ready = ingest().then(() => true, (err) => { console.error(`policy ingest failed: ${err.message || err.cause?.code}`); ready = undefined; return false; }));
startIngest();

// QUERY (every question): embed the question → pgvector finds the closest chunks.
// policy = a metadata filter: only rows whose source is that file (every chunk was stored with { text, source }).
async function searchPolicies(question: string, topK = 3, policy?: string) {
  if (!(await (ready ?? startIngest()))) throw new Error("the policies aren't ingested yet (are Docker and Ollama running?)");
  const [queryVector] = await embed([QUERY + question]);
  const filter = policy ? { source: `${policy}.md` } : undefined;
  const results = await store.query({ indexName: INDEX, queryVector, topK, minScore: MIN_SCORE, filter });
  const hits = results.map((r) => ({ text: String(r.metadata?.text), source: String(r.metadata?.source), score: r.score }));
  console.log(`search "${question}"${policy ? ` [only ${policy}.md]` : ""}`);
  for (const h of hits) console.log(`  ${h.score.toFixed(3)}  ${h.source.padEnd(12)} ${h.text.split("\n")[0]}`);
  return hits;
}
