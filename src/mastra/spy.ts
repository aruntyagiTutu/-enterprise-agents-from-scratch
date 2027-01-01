// Ep 7: get the "What the LLM received" panel back.
// Mastra makes the LLM calls now, not our llm.ts, so callLog stays empty.
// But in the end every framework still does an HTTP POST. We wrap fetch, read a copy of each
// request and response, and put them in the same callLog the page already shows.
// S2 Ep 3: also keep the tool list (name, description, schema), so the page can show what the model was offered.
// Plumbing only, prebuilt.

import { callLog, type Message } from "../scratch/llm.js";

let installed = false;
const pending = new Set<Promise<void>>();

// Wait until every copy is read, so the panel gets complete calls.
export const spyDone = () => Promise.all(pending);

export function installSpy() {
  if (installed) return;
  installed = true;
  const realFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.endsWith("/chat/completions") || typeof init?.body !== "string") return realFetch(input, init);

    const body = JSON.parse(init.body);
    if (body.stream) body.stream_options = { include_usage: true }; // ask for token counts, like llm.ts does
    const res = await realFetch(input, { ...init, body: JSON.stringify(body) });
    const entry = {
      sent: (body.messages ?? []).map(plain) as Message[],
      tools: !!body.tools?.length,
      toolList: (body.tools ?? []).map((t: any) => ({ name: t.function?.name, description: t.function?.description, parameters: t.function?.parameters })),
      reply: { role: "assistant", content: "" } as Extract<Message, { role: "assistant" }>,
      finishReason: "",
      inputTokens: 0,
      outputTokens: 0,
    };
    callLog.push(entry);
    const reading = readCopy(res.clone(), entry).catch(() => {}); // the copy is ours; Mastra reads the original
    pending.add(reading);
    reading.finally(() => pending.delete(reading));
    return res;
  };
}

// Mastra sends content as [{ type: "text", text }] parts; the page shows plain strings.
function plain(m: any) {
  const content = Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? "").join("") : m.content;
  return { ...m, content };
}

async function readCopy(res: Response, entry: (typeof callLog)[number]) {
  const text = await res.text();
  const reply = entry.reply as { content: string; tool_calls?: any[] };
  const add = (choice: any, usage: any) => {
    const d = choice?.delta ?? choice?.message ?? {};
    if (d.content) reply.content += d.content;
    for (const tc of d.tool_calls ?? []) {
      reply.tool_calls ??= [];
      const i = tc.index ?? reply.tool_calls.length;
      reply.tool_calls[i] ??= { id: tc.id, type: "function", function: { name: "", arguments: "" } };
      if (tc.function?.name) reply.tool_calls[i].function.name += tc.function.name;
      if (tc.function?.arguments) reply.tool_calls[i].function.arguments += tc.function.arguments;
    }
    if (choice?.finish_reason) entry.finishReason = choice.finish_reason;
    if (usage) {
      entry.inputTokens = usage.prompt_tokens;
      entry.outputTokens = usage.completion_tokens;
    }
  };

  if (!text.startsWith("data:")) {
    const data = JSON.parse(text); // not streamed: one JSON answer
    return add(data.choices?.[0], data.usage);
  }
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    const chunk = JSON.parse(line.slice(6));
    add(chunk.choices?.[0], chunk.usage);
  }
}
