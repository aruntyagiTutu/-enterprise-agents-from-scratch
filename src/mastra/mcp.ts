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
