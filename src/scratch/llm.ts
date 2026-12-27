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

// Ep 5: extra options for small, fixed jobs (like the router)
export type ChatOptions = {
  json?: boolean; // ask for valid JSON only (response_format)
  think?: boolean; // false = skip the thinking step (thinking models only)
  model?: string; // use a different (e.g. smaller) model for this call
};

// Turning thinking off is provider-specific. Ollama and Gemini accept reasoning_effort "none".
function extras(options: ChatOptions) {
  return {
    ...(options.json ? { response_format: { type: "json_object" } } : {}),
    ...(options.think === false && (PROVIDER === "ollama" || PROVIDER === "gemini") ? { reasoning_effort: "none" } : {}),
  };
}

export async function chat(messages: Message[], tools?: object[], options: ChatOptions = {}) {
  const response = await fetch(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({ model: options.model ?? MODEL, messages, ...(tools?.length ? { tools } : {}), ...extras(options) }),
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

// ─── Ep 4: streaming ──────────────────────────────────────────────────────────
// Same request + "stream": true. The reply arrives as Server-Sent Events:
//   data: {"choices":[{"delta":{"content":"Your"}}]}
//   data: {"choices":[{"delta":{"content":" jacket"}}]}
//   data: [DONE]
// Returns the same result as chat(), but calls onToken(piece) for every text piece as it arrives.
// Thinking models (qwen3, o-series, Gemini 2.5…) also stream their reasoning, in a separate field.
export type StreamOptions = {
  onToken?: (piece: string) => void; // the answer, piece by piece
  onThinking?: (piece: string) => void; // the model's reasoning, if it sends it
  signal?: AbortSignal; // abort → the provider stops generating
  think?: boolean; // Ep 5: false = skip the thinking step
  json?: boolean; // Ep 6: valid JSON only (for a streamed plan)
};

export async function chatStream(messages: Message[], tools: object[] | undefined, options: StreamOptions = {}) {
  const { onToken = () => {}, onThinking = () => {}, signal, think, json } = options;
  const response = await fetch(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages,
      ...(tools?.length ? { tools } : {}),
      ...extras({ think, json }),
      stream: true,
      stream_options: { include_usage: true }, // token counts arrive in the LAST chunk
    }),
    signal, // Stop button → abort → the provider stops generating
  });

  if (!response.ok || !response.body) {
    throw new Error(`${PROVIDER} returned ${response.status}: ${await response.text()}`);
  }

  let text = "";
  let finishReason = "";
  let inputTokens = 0;
  let outputTokens = 0;
  // Tool calls arrive in PIECES. Collect them per index, parse only at the end.
  const parts: { id: string; name: string; args: string }[] = [];

  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!; // the last line may be incomplete: keep it for the next chunk

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        const chunk = JSON.parse(payload);

        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens;
          outputTokens = chunk.usage.completion_tokens;
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;

        const thought = choice.delta?.reasoning ?? choice.delta?.reasoning_content;
        if (thought) onThinking(thought);

        const piece = choice.delta?.content;
        if (piece) {
          text += piece; // glue the deltas together
          onToken(piece);
        }

        for (const [i, tc] of (choice.delta?.tool_calls ?? []).entries()) {
          const index = tc.index ?? i;
          parts[index] ??= { id: "", name: "", args: "" };
          if (tc.id) parts[index].id = tc.id;
          if (tc.function?.name) parts[index].name += tc.function.name;
          if (tc.function?.arguments) parts[index].args += tc.function.arguments; // a FRAGMENT, not JSON yet
        }
      }
    }
  } catch (err) {
    if (signal?.aborted) console.log(`[llm] aborted after ${text.length} characters`);
    throw err;
  }

  const toolCalls: ToolCall[] = parts.filter(Boolean).map((p, i) => ({
    id: p.id || `call_${Date.now()}_${i}`,
    type: "function",
    function: { name: p.name, arguments: p.args || "{}" },
  }));
  const message: Message = toolCalls.length
    ? { role: "assistant", content: text || null, tool_calls: toolCalls }
    : { role: "assistant", content: text };

  console.log(`[llm] stream finished: ${outputTokens || text.length + " chars"}${outputTokens ? " tokens" : ""} out`);
  const result = { text, toolCalls, message, finishReason, inputTokens, outputTokens };
  callLog.push({ sent: [...messages], tools: !!tools?.length, reply: message, finishReason, inputTokens, outputTokens });
  return result;
}

// Events our agent announces while it works. The server streams them to the browser.
export type AgentEvent =
  | { type: "token"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; name: string; args: string }
  | { type: "tool_result"; name: string; ok: boolean }
  | { type: "route"; path: string } // Ep 5: which path the router picked
  | { type: "step"; name: string; args: string } // Ep 5: a workflow step run by our code
  | { type: "plan"; round: number; steps: { tool: string; args: object; why?: string }[] } // Ep 6: the LLM's plan
  | { type: "plan_step"; index: number; ok: boolean } // Ep 6: our code ran step N of the plan
  | { type: "critique"; ok: boolean; fix?: string[] }; // Ep 6: the critic's verdict on a draft
export type Emit = (event: AgentEvent) => void;
