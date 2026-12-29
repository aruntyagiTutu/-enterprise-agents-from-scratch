// S2 Ep 1 · Step 6 of 6 (final): better search
// Copy this whole file into src/mastra/agent.ts and save.
//
// What's different from Step 5:
//  + DOC / QUERY prefixes ("search_document: " / "search_query: "): nomic-embed-text was trained with them
//  ~ ingest() embeds DOC + chunk, searchPolicies() embeds QUERY + question
//  + MIN_SCORE = 0.6, passed to store.query() (drops chunks that are clearly unrelated)
//
// Try: refund 0.758 → 0.823. Express now finds "Delivery options" first (0.689). Gift wrapping gets 1 chunk.

// ShopAssist on Mastra (end of Ep 7). Same behaviour as the hand-built agent in ../scratch/agent.ts:
// a router in front, workflows for the common cases, plan-and-execute + a critic for messages
// with several problems, and an agent as the safety net. All paths share one Mastra memory.
// What changed: Mastra owns the LLM calls, the tool loop, tool checks (zod) and memory.
// Ep 7 Step 6 added installSpy(): our "What the LLM received" panel works again.
// S2 Ep 1: the parts that don't change any more moved to their own files (tools, memory, workflows,
// writer, plan-reflect). This file keeps what we edit on camera: the agent, the router and the routes.
import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import { readFileSync, readdirSync } from "node:fs";
import { MDocument } from "@mastra/rag";
import { PgVector } from "@mastra/pg";
import type { Emit } from "../scratch/llm.js";
import { SYSTEM_PROMPT } from "../config.js";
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

// ─── The agent: replaces llm.ts and our whole THINK → ACT → OBSERVE loop ──────
export const shopAssist = new Agent({
  id: "shopassist",
  name: "ShopAssist",
  instructions: SYSTEM_PROMPT,
  model,
  tools,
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
    text = await planAndExecute(userMessage, emit, signal);
  } else if (route.intent === "policy") {
    emit({ type: "route", path: "rag: policies" });
    const hits = await searchPolicies(userMessage);
    emit({ type: "step", name: "searchPolicies", args: showHits(hits) });
    const policies = hits.map((h) => `[from ${h.source}]\n${h.text}`).join("\n\n");
    text = await answerFromPolicies(userMessage, policies || "(no matching policy found)", emit, signal);
  } else if (route.intent === "order_status" && route.orderId) {
    emit({ type: "route", path: "workflow: order status" });
    emit({ type: "step", name: "getOrderStatus", args: route.orderId });
    text = await write(userMessage, getOrderStatus(route.orderId.toUpperCase()), emit, signal);
  } else {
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
async function searchPolicies(question: string, topK = 3) {
  if (!(await (ready ?? startIngest()))) throw new Error("the policies aren't ingested yet (are Docker and Ollama running?)");
  const [queryVector] = await embed([QUERY + question]);
  const results = await store.query({ indexName: INDEX, queryVector, topK, minScore: MIN_SCORE });
  const hits = results.map((r) => ({ text: String(r.metadata?.text), source: String(r.metadata?.source), score: r.score }));
  for (const h of hits) console.log(`  ${h.score.toFixed(3)}  ${h.source.padEnd(12)} ${h.text.split("\n")[0]}`);
  return hits;
}

const showHits = (hits: { source: string; score: number }[]) =>
  hits.map((h) => `${h.source.replace(".md", "")} ${h.score.toFixed(3)}`).join(", ") || "nothing close enough";

const policyWriter = new Agent({
  id: "policy-writer",
  name: "PolicyWriter",
  instructions: `You are ShopAssist, the customer support assistant for UrbanKart, an online clothing store.
Answer the customer's question using ONLY the policy text you are given, and say which policy it comes from.
If the answer isn't in the policy text, say you don't know and offer to connect them to a human. Never guess.
Be friendly and brief (2-4 sentences), in plain text (no markdown).`,
  model,
});

async function answerFromPolicies(userMessage: string, policies: string, emit: Emit, signal?: AbortSignal) {
  const stream = await policyWriter.stream(`Policy text:\n${policies}\n\nCustomer's question: ${userMessage}`, { abortSignal: signal, ...noThinking });
  for await (const piece of stream.textStream) emit({ type: "token", text: piece });
  return stream.text;
}
