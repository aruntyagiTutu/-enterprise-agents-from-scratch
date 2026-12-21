// Talk to any LLM with plain fetch. No SDK.
//
// Ollama, Gemini, Groq and xAI Grok all accept the same "OpenAI-style" chat request:
//   POST <url>   { model, messages: [{ role, content }, ...], tools?: [...] }
// So switching providers = changing the URL, the API key and the model name. That's it.

// A tool call the model ASKS us to make. `arguments` is a JSON *string* written by the model.
export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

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

// Every LLM call made during the current chat turn, so the web viewer can show
// "what the LLM received" (and what it sent back) for each one. server.ts clears it per turn.
export const callLog: { sent: Message[]; tools: boolean; reply: Message; finishReason: string; inputTokens: number; outputTokens: number }[] = [];

export async function chat(messages: Message[], tools?: object[]) {
  const response = await fetch(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({ model: MODEL, messages, ...(tools?.length ? { tools } : {}) }),
  });

  if (!response.ok) {
    throw new Error(`${PROVIDER} returned ${response.status}: ${await response.text()}`);
  }

  const data = await response.json();
  const choice = data.choices[0];
  const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).map((c: ToolCall, i: number) => ({
    ...c,
    id: c.id || `call_${Date.now()}_${i}`, // some providers leave the id empty
  }));
  // The assistant's reply exactly as we must store it in history
  const message: Message = toolCalls.length
    ? { role: "assistant", content: choice.message.content ?? null, tool_calls: toolCalls }
    : { role: "assistant", content: choice.message.content ?? "" };

  const result = {
    text: (choice.message.content ?? "") as string,
    toolCalls, // [] unless the model asked us to run a tool
    message,
    finishReason: choice.finish_reason as string, // "stop" | "tool_calls" | "length" | ...
    inputTokens: data.usage?.prompt_tokens as number,
    outputTokens: data.usage?.completion_tokens as number,
  };
  callLog.push({ sent: [...messages], tools: !!tools?.length, reply: message, finishReason: result.finishReason, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
  return result;
}
