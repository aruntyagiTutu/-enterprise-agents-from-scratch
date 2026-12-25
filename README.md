# ShopAssist

An open-source AI customer support agent for **UrbanKart**, a fake online clothing store. It's built from scratch, one episode at a time, starting as a simple chatbot and growing into a production-ready managed agent platform.

This repo is the code for a YouTube series on building AI agents. Each episode adds one feature and is saved as a git tag, so you can check out the code exactly as it was at the end of any episode.

## Quick Start

```bash
npm install
cp .env.example .env      # pick your LLM provider (see below)
npm start                 # → open http://localhost:3000
```

Requires Node.js 20+.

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

No SDK: `src/llm.ts` is a single `fetch` call. All four providers accept the same OpenAI-style chat request, so only the URL, key and model name change. To add another OpenAI-compatible provider, add one entry to `PROVIDERS`.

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

Check out any episode:

```bash
git checkout s1-ep01
```

## Project Structure

```
src/
  agent.ts        ← the agent. This is the file each episode changes.
  llm.ts          chat(): one fetch call to the LLM picked in .env
  config.ts       system prompt, memory size
  orders.ts       fake order database + order/return functions
  tools.ts        tool definitions + runTool() (Ep 3)
  server.ts       tiny web server (plumbing)
public/
  index.html      chat page + "What the LLM received" panel (plumbing)
```

`npm start` runs in watch mode, so edit `src/agent.ts`, save, refresh the browser.

No frameworks, no SDKs, zero runtime dependencies. Everything is written by hand so you can see how it works. (We port to Mastra at the end of Series 1, once you know what a framework is doing for you.)

## Roadmap

- **Series 1: Agents from Scratch.** Tools, the ReAct loop, streaming, workflows, planning and reflection, then porting to Mastra.
- **Series 2: Knowledge & Hands.** RAG, MCP, skills, long-term memory.
- **Series 3: Production-Ready.** RBAC, guardrails, tool policies, human approval, LLM gateway, caching, observability, evals.
- **Series 4: Agent Platform.** Agent definitions, CRUD API, A2A, multi-agent, multi-tenancy.

## License

MIT
