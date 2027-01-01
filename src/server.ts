// Tiny web server: serves the chat page and passes messages to agent.ts.
// Plumbing only. You don't need to read this to follow the series.

import http from "node:http";
import { readFile } from "node:fs/promises";
import { callLog, MODEL, PROVIDER } from "./scratch/llm.js";

// Ep 7: two ShopAssists, one chat page. AGENT=mastra (default) or AGENT=scratch (the hand-built one, Ep 1-6).
const AGENT = process.env.AGENT === "scratch" ? "scratch" : "mastra";
const agentFile = AGENT === "scratch" ? await import("./scratch/agent.js") : await import("./mastra/agent.js");

// S2 Ep 3: ShopAssist's MCP server (src/mastra/mcp.ts) shares this port, at /mcp. Mastra agent only.
const mcpFile = AGENT === "mastra" ? await import("./mastra/mcp.js") : undefined;

const PORT = Number(process.env.PORT ?? 3000);
const PAGE = new URL("../public/index.html", import.meta.url);

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

async function readBody(req: http.IncomingMessage) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

// S2 Ep 3: show what MCP clients send us. We copy the body as it streams in (startHTTP still reads it)
// and print one line per JSON-RPC message: MCP ← tools/call get_order_status {"order_id":"UK-1002"}
function logMcp(req: http.IncomingMessage) {
  if (req.method !== "POST") return;
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    try {
      for (const m of [JSON.parse(raw)].flat()) {
        const p = m.params ?? {};
        const what = m.method === "tools/call" ? `${p.name} ${JSON.stringify(p.arguments ?? {})}`
          : m.method === "initialize" ? `(client: ${p.clientInfo?.name} ${p.clientInfo?.version ?? ""}, protocol ${p.protocolVersion})`
          : m.method === "resources/read" ? p.uri : "";
        console.log(`MCP ← ${m.method ?? "reply"} ${what}`.trimEnd());
      }
    } catch {}
  });
}

http
  .createServer(async (req, res) => {
    try {
      if (mcpFile && new URL(req.url ?? "/", "http://localhost").pathname === "/mcp") {
        // MCP clients (MCP Inspector, other agents, Claude) talk JSON-RPC here; mcp.ts decides what they can use
        logMcp(req); // S2 Ep 3: print every JSON-RPC message a client sends us, in this terminal
        return await mcpFile.mcp.startHTTP({ url: new URL(req.url ?? "/mcp", `http://localhost:${PORT}`), httpPath: "/mcp", req, res });
      }
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html" });
        return res.end(await readFile(PAGE));
      }
      if (req.method === "GET" && req.url === "/api/info") {
        return sendJson(res, 200, { provider: PROVIDER, model: MODEL, agent: AGENT });
      }
      if (req.method === "POST" && req.url === "/api/chat") {
        const { message } = await readBody(req);
        callLog.length = 0; // collect every LLM call made during this turn
        const result = await agentFile.agent(message);
        return sendJson(res, 200, { ...result, calls: callLog });
      }
      if (req.method === "POST" && req.url === "/api/chat/stream") {
        // Ep 4: answer with Server-Sent Events. Our own events, not the LLM's raw chunks.
        const { message } = await readBody(req);
        callLog.length = 0;
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no", // tell proxies like nginx not to buffer
        });
        const send = (event: object) => {
          if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
        };
        const stop = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) {
            console.log("[server] browser closed the stream (Stop)");
            stop.abort();
          }
        });
        try {
          // Step 1's agent ignores the extra arguments, the later steps use them
          const agent = agentFile.agent as (m: string, emit: (e: object) => void, signal: AbortSignal) => Promise<{ text: string }>;
          const result = await agent(message, send, stop.signal);
          send({ type: "done", ...result, calls: callLog });
        } catch (err) {
          // HTTP 200 was already sent, so errors become an event
          if (!stop.signal.aborted) send({ type: "error", error: err instanceof Error ? err.message : String(err) });
        }
        return res.end();
      }
      if (req.method === "POST" && req.url === "/api/reset") {
        // resetMemory only exists once agent.ts has memory (Step 3+)
        const reset = (agentFile as Record<string, unknown>).resetMemory;
        if (typeof reset === "function") reset();
        return sendJson(res, 200, { ok: true });
      }
      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (res.headersSent) return res.end();
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  })
  .listen(PORT, () => {
    console.log(`ShopAssist → http://localhost:${PORT}   (${AGENT} agent · ${PROVIDER} · ${MODEL})`);
    if (mcpFile) console.log(`MCP server → http://localhost:${PORT}/mcp`);
  });
