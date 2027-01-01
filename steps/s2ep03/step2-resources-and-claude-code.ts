// S2 Ep 3 · Step 2: policy docs as resources, and Claude Code uses ShopAssist   → copy into src/mastra/mcp.ts
// What's different from the last step:
//   + import { readFileSync, readdirSync }, POLICY_DIR
//   + resources: policy://returns, policy://shipping, policy://warranty
// Try after this change:
//   1. Inspector: Resources → List Resources → policy://shipping   → the shipping FAQ as text
//   2. RUN:  claude mcp add --transport http shopassist http://localhost:3000/mcp
//   3. In Claude Code type:  /mcp
//        → shopassist connected, 3 tools
//   4. In Claude Code (the hook, ~13 s; approve the tool calls)
//      PROMPT:  Where is UrbanKart order UK-1002, and what does UrbanKart charge for returns from Germany?
//        → shipped, arrives 1 January 2027 · returns from Germany £9.95, taken from your refund
//      SHOW the npm start terminal: what Claude Code sent our server (tested):
//        MCP ← server/discover          "who are you, which protocol?" (the 2026 handshake; the Inspector sends initialize)
//        MCP ← resources/list
//        MCP ← tools/list               "what can you do?"
//        MCP ← subscriptions/listen
//        MCP ← tools/call get_order_status {"order_id":"UK-1002"}    "do it"
//        MCP ← tools/call search_policies {"query":"..."}            (Claude wrote that query)
//   5. Type @, pick shopassist:policy://shipping, then
//      PROMPT:  summarise this in 3 bullets
//   6. PROMPT:  What resources does the shopassist MCP server offer? Read the shipping one
//        → ListMcpResourcesTool, then ReadMcpResourceTool policy://shipping
//   (afterwards, to remove it, RUN:  claude mcp remove shopassist)
// ShopAssist as an MCP server (S2 Ep 3). Any MCP client can discover and call these tools:
// the MCP Inspector, Claude Code, Claude Desktop. server.ts sends http://localhost:3000/mcp here.
import { readFileSync, readdirSync } from "node:fs";
import { MCPServer } from "@mastra/mcp";
import { get_order_status, check_return_eligibility } from "./tools.js";
import { search_policies } from "./agent.js";

const POLICY_DIR = "docs/policies";

export const mcp = new MCPServer({
  id: "shopassist",
  name: "ShopAssist",
  version: "1.0.0",
  description: "UrbanKart's order lookup and store policies",
  // The same createTool objects our agent uses. zod becomes JSON Schema, and still checks every call.
  // Read-only tools only: there's no login yet (Series 3). No find_orders, no create_return.
  tools: { get_order_status, check_return_eligibility, search_policies }, // search runs on OUR server (pgvector + reranker)
  // Resources: data the APP reads (like attaching a file). Tools: actions the MODEL calls.
  resources: {
    listResources: async () =>
      readdirSync(POLICY_DIR).map((file) => ({ uri: `policy://${file.replace(".md", "")}`, name: file, mimeType: "text/markdown" })),
    getResourceContent: async ({ uri }) => {
      const file = `${uri.replace("policy://", "")}.md`;
      if (!readdirSync(POLICY_DIR).includes(file)) throw new Error(`No policy ${uri}`); // only our 3 files, nothing else on disk
      return { text: readFileSync(`${POLICY_DIR}/${file}`, "utf8") };
    },
  },
  // We speak MCP 2026-07-28. This also answers older (2025) clients, like the MCP Inspector, over HTTP.
  legacy: "stateless",
});
