// Talk to any LLM with plain fetch. No SDK.
//
// Ollama, Gemini, Groq and xAI Grok all accept the same "OpenAI-style" chat request:
//   POST <url>   { model, messages: [{ role, content }, ...] }
// So switching providers = changing the URL, the API key and the model name. That's it.

export type Message = {
  role: "system" | "user" | "assistant";
  content: string;
};

const PROVIDERS = {
  ollama: {
    url: "http://localhost:11434/v1/chat/completions",
    apiKey: "", // runs on your laptop, no key
    model: "qwen3:8b",
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    apiKey: process.env.GEMINI_API_KEY,
    model: "gemini-2.5-flash",
  },
  groq: {
    url: "https://api.groq.com/openai/v1/chat/completions",
    apiKey: process.env.GROQ_API_KEY,
    model: "llama-3.3-70b-versatile",
  },
  grok: {
    url: "https://api.x.ai/v1/chat/completions",
    apiKey: process.env.XAI_API_KEY,
    model: "grok-4",
  },
};

// The ONE line you change (in .env): LLM_PROVIDER=ollama | gemini | groq | grok
export const PROVIDER = (process.env.LLM_PROVIDER ?? "ollama") as keyof typeof PROVIDERS;
const provider = PROVIDERS[PROVIDER];
if (!provider) throw new Error(`Unknown LLM_PROVIDER "${PROVIDER}". Use: ${Object.keys(PROVIDERS).join(", ")}`);
if (PROVIDER !== "ollama" && !provider.apiKey) throw new Error(`Missing API key for ${PROVIDER}. Add it to .env`);

export const MODEL = process.env.LLM_MODEL ?? provider.model;

// The last messages we sent, so the web viewer can show "what the LLM received".
export let lastRequest: Message[] = [];

export async function chat(messages: Message[]) {
  lastRequest = messages;
  const response = await fetch(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({ model: MODEL, messages }),
  });

  if (!response.ok) {
    throw new Error(`${PROVIDER} returned ${response.status}: ${await response.text()}`);
  }

  const data = await response.json();
  return {
    text: data.choices[0].message.content as string,
    finishReason: data.choices[0].finish_reason as string, // "stop" | "length" | "content_filter"
    inputTokens: data.usage?.prompt_tokens as number,
    outputTokens: data.usage?.completion_tokens as number,
  };
}
