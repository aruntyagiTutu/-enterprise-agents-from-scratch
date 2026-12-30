# ShopAssist

An open-source AI customer support agent for **UrbanKart**, a fake online clothing store. It's built from scratch, one episode at a time, starting as a simple chatbot and growing into a production-ready managed agent platform.

This repo is the code for a YouTube series on building AI agents. Each episode adds one feature and is saved as a git tag, so you can check out the code exactly as it was at the end of any episode.

## Quick Start

```bash
npm install
cp .env.example .env      # pick your LLM provider (see below)
npm start                 # → open http://localhost:3000 (the Mastra agent, Ep 7+)
AGENT=scratch npm start   # the hand-built agent from Ep 1-6, same chat page
npm run studio            # Mastra Studio → http://localhost:4111
```

Requires Node.js 20+.

**Policy answers (S2 Ep 1+)** need two free, local extras, set up once:
```bash
ollama pull nomic-embed-text      # the embedding model (~270 MB)
docker run -d --name shopassist-pg -e POSTGRES_PASSWORD=shopassist \
  -p 5433:5432 pgvector/pgvector:pg17    # Postgres with pgvector
```
`DATABASE_URL` is already in `.env.example`. Embeddings always run on Ollama, whatever `LLM_PROVIDER` says. Without these, the chat still works; only policy questions fail.

You get a chat page, plus a panel showing **exactly what was sent to the LLM** on each turn.

## Run It Free: Pick Any LLM

ShopAssist works with any of these providers. Switch by changing **one line** in `.env`:

```bash
LLM_PROVIDER=ollama      # ollama | gemini | groq | grok
```

| Provider | Cost | Key needed | Default model |
|---|---|---|---|
| `ollama` | **Free**, runs on your laptop | No | `qwen3:8b` |
| `gemini` | Free tier | `GEMINI_API_KEY` | `gemini-2.5-flash` |
| `groq` | Free tier | `GROQ_API_KEY` | `llama-3.3-70b-versatile` |
| `grok` (xAI) | Free credits / paid | `XAI_API_KEY` | `grok-4` |

No SDK: `src/scratch/llm.ts` is a single `fetch` call. All four providers accept the same OpenAI-style chat request, so only the URL, key and model name change. To add another OpenAI-compatible provider, add one entry to `PROVIDERS`.

To use a different model, set `LLM_MODEL` in `.env`. Free tiers and model names change often, so check the provider's site for current ones.

**Using Ollama (fully free):**
```bash
# install from https://ollama.com, then:
ollama pull qwen3:8b
```

Small local models are less capable than hosted ones, especially for tool calling in later episodes. If something behaves oddly, try a bigger model or a hosted provider.

## Episodes

| Tag | Episode | What it adds |
|---|---|---|
| `s1-ep01` | Chatbot with a persona and memory | LLM call, system prompt, conversation memory, token usage, switchable LLM provider |
| `s1-ep02` | ShopAssist looks up an order | First tool (`get_order_status`): tool definitions, tool calls, the 2-call round trip, validating tool inputs |
| `s1-ep03` | ShopAssist solves multi-step tasks | The agent loop (ReAct: think → act → observe), chained tools, `MAX_STEPS`, tool crashes as observations |
| `s1-ep04` | Live streaming in the chat | SSE streaming, thinking tokens, Stop button, our own event stream |
| `s1-ep05` | Refactor a feature into a workflow | A router (JSON mode), return and status workflows, the agent as the default route |
| `s1-ep06` | Complex complaint: plan and reflect | Plan-and-execute with re-planning, handoff tickets, a checklist critic |
| `s1-ep07` | ShopAssist on Mastra | The same agent rebuilt on Mastra, next to the hand-built one: zod tools, Memory, structured output, a workflow, Studio |
| `s2-ep01` | Answer questions from policies (RAG) | A `policy` route: chunk the docs (`@mastra/rag`), embed with `nomic-embed-text`, store and search in pgvector (`@mastra/pg`), answer only from the top chunks |
| `s2-ep02` | ShopAssist decides when and how to search (agentic RAG) | `search_policies` becomes a tool for the agent and the planner (the model writes the query and searches again if needed), metadata filters (and why the model shouldn't pick them), an LLM reranker: fetch 8, keep the best 3 |

Check out any episode (in Ep 1-6 the agent files were directly in `src/`; from Ep 7 they're in `src/scratch/`):

```bash
git checkout s1-ep01
```

## Project Structure

```
src/
  orders.ts       fake order database + order/return/ticket functions (shared by both agents)
  config.ts       system prompts (SYSTEM_PROMPT for scratch, AGENT_PROMPT without store facts for Mastra), memory size
  server.ts       tiny web server; AGENT=mastra (default) or AGENT=scratch picks the agent

  scratch/        ← the hand-built agent (Ep 1-6), frozen at tag s1-ep06
    agent.ts      the agent loop, router, workflows, planner, critic
    llm.ts        plain fetch to the LLM picked in .env, no SDK
    tools.ts      tool definitions + runTool()

  mastra/         ← the Mastra agent (Ep 7+)
    agent.ts      the file each episode changes: the agent, the router, the routes (+ policy search: RAG in S2 Ep 1, the search_policies tool and reranker in S2 Ep 2)
    tools.ts      the order tools (zod)
    memory.ts     Mastra memory, shared by every route
    workflows.ts  the return workflow
    writer.ts     turns facts into a friendly answer
    plan-reflect.ts  planner + critic for messages with several problems (agent.ts can hand it extra tools)
    model.ts      the same .env provider switch, for Mastra
    spy.ts        wraps fetch so the "What the LLM received" panel works with Mastra too
    index.ts      registers the agent for Mastra Studio (npm run studio)
public/
  index.html      chat page + "What the LLM received" panel (plumbing)
docs/
  policies/       UrbanKart's returns, shipping and warranty policies (what RAG searches)
```

`npm start` runs in watch mode, so edit `src/mastra/agent.ts` (or `src/scratch/agent.ts` with `AGENT=scratch`), save, refresh the browser.

Episodes 1-6 use no frameworks, no SDKs and zero runtime dependencies: everything is written by hand so you can see how it works. That code stays in the repo. From Ep 7 on, the default agent runs on [Mastra](https://mastra.ai), once you know what a framework is doing for you.

## Roadmap

- **Series 1: Agents from Scratch.** Tools, the ReAct loop, streaming, workflows, planning and reflection, then the same agent on Mastra.
- **Series 2: Knowledge & Hands.** RAG, MCP, skills, long-term memory.
- **Series 3: Production-Ready.** RBAC, guardrails, tool policies, human approval, LLM gateway, caching, observability, evals.
- **Series 4: Agent Platform.** Agent definitions, CRUD API, A2A, multi-agent, multi-tenancy.

## License

MIT
