// Ep 7: which LLM the Mastra agent talks to. Same .env switch as llm.ts (LLM_PROVIDER, LLM_MODEL).
// Plumbing only, prebuilt. Mastra speaks to any OpenAI-compatible URL, so we just hand it the URL.

const PROVIDERS = {
  ollama: { url: "http://localhost:11434/v1", apiKey: undefined, model: "qwen3:8b" },
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: process.env.GEMINI_API_KEY, model: "gemini-2.5-flash" },
  groq: { url: "https://api.groq.com/openai/v1", apiKey: process.env.GROQ_API_KEY, model: "llama-3.3-70b-versatile" },
  grok: { url: "https://api.x.ai/v1", apiKey: process.env.XAI_API_KEY, model: "grok-4" },
};

const PROVIDER = (process.env.LLM_PROVIDER ?? "ollama") as keyof typeof PROVIDERS;
const p = PROVIDERS[PROVIDER];
if (!p) throw new Error(`Unknown LLM_PROVIDER "${PROVIDER}". Use: ${Object.keys(PROVIDERS).join(", ")}`);

export const model = { providerId: PROVIDER, modelId: process.env.LLM_MODEL ?? p.model, url: p.url, apiKey: p.apiKey };

// Same idea as `think: false` in llm.ts: skip the thinking step on easy jobs (router, writer).
// Only Ollama's thinking models understand it, so the other providers get nothing.
export const noThinking = PROVIDER === "ollama" ? { providerOptions: { ollama: { reasoningEffort: "none" } } } : {};
