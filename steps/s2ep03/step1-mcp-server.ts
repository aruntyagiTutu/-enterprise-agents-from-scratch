// S2 Ep 3 · Step 1: ShopAssist as an MCP server, three read-only tools     → copy into src/mastra/mcp.ts
// What's different from the last step:
//   (starts from the prebuilt empty server in mcp.ts: tools: {}. Do the BEFORE part below first)
//   + import { get_order_status, check_return_eligibility } from "./tools.js"; import { search_policies } from "./agent.js"
//   ~ tools: {} → { get_order_status, check_return_eligibility, search_policies }
// BEFORE you paste: how our MCP server runs (prebuilt, but SHOW it; viewers need it)
//   0a. SHOW src/server.ts, the /mcp branch at the top of createServer:
//         if (... pathname === "/mcp") return await mcpFile.mcp.startHTTP({ ..., httpPath: "/mcp", req, res });
//       → "Any request to /mcp goes to the MCP server. Everything else is our chat app. Same port, same process."
//         Like our web server exposes APIs for programs, the MCP server exposes tools for models.
//   0b. SHOW src/mastra/mcp.ts: new MCPServer({ id, name, version, tools: {} })   → the empty server
//   0c. SHOW the npm start terminal:  MCP server → http://localhost:3000/mcp
//   0d. Browser, open:  http://localhost:3000/mcp
//        → 405 "Method not allowed" (allow: POST): an endpoint, not a web page
//   0e. RUN:  curl -s -X POST http://localhost:3000/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | sed -n 's/^data: //p' | jq
//        → "tools": []   "The door is open, nothing behind it."
//
// AFTER you paste (we call our tools by hand, the way an AI client would; no chat prompt yet):
//   1. RUN the same tools/list curl again
//        → "What can you do?": 3 tools, each with name, description and inputSchema (our zod as JSON Schema)
//   2. RUN:  curl -s -X POST http://localhost:3000/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_order_status","arguments":{"order_id":"UK-1002"}}}' | sed -n 's/^data: //p' | jq
//        → "Do it": result.content[0].text = {"orderId":"UK-1002",...,"status":"shipped","estimatedDelivery":"2027-01-01"}, isError: false
//   3. RUN:  curl -s -X POST http://localhost:3000/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_order_status","arguments":{"order_id":1002}}}' | sed -n 's/^data: //p' | jq
//        → "Tool input validation failed... expected string, received number", isError: true
//      (drop "| sed ... | jq" once to show the raw reply: "event: message / data: {...}")
//      → "That's all MCP is on the wire: JSON-RPC over HTTP. Two questions: what can you do, and do it."
//      SHOW the npm start terminal: our server prints every message it received (logMcp in server.ts):
//        MCP ← tools/list
//        MCP ← tools/call get_order_status {"order_id":"UK-1002"}
//   4. RUN:  npx @modelcontextprotocol/inspector
//        → Transport: Streamable HTTP, URL http://localhost:3000/mcp, Connect   (the friendly view of the same calls)
//   5. Tools → List Tools: 3 tools. Point at the inputSchema
//   6. search_policies, query:  How long does a refund to PayPal take?
//        → Refunds first (~6 s); server terminal: OUR reranker ran for someone else's call
// ShopAssist as an MCP server (S2 Ep 3). Any MCP client can discover and call these tools:
// the MCP Inspector, Claude Code, Claude Desktop. server.ts sends http://localhost:3000/mcp here.
import { MCPServer } from "@mastra/mcp";
import { get_order_status, check_return_eligibility } from "./tools.js";
import { search_policies } from "./agent.js";

export const mcp = new MCPServer({
  id: "shopassist",
  name: "ShopAssist",
  version: "1.0.0",
  description: "UrbanKart's order lookup and store policies",
  // The same createTool objects our agent uses. zod becomes JSON Schema, and still checks every call.
  // Read-only tools only: there's no login yet (Series 3). No find_orders, no create_return.
  tools: { get_order_status, check_return_eligibility, search_policies }, // search runs on OUR server (pgvector + reranker)
  // We speak MCP 2026-07-28. This also answers older (2025) clients, like the MCP Inspector, over HTTP.
  legacy: "stateless",
});
