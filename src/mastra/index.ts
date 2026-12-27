// Ep 7: register ShopAssist with Mastra, so `npm run studio` can show it in Mastra Studio:
// chat with it, run the return workflow step by step, and open the trace of every call.
// Our own chat page (npm start) doesn't need this file.

import { Mastra } from "@mastra/core";
import { InMemoryStore } from "@mastra/core/storage";
import { Observability, MastraStorageExporter } from "@mastra/observability";
import { shopAssist, returnWorkflow } from "./agent.js";

export const mastra = new Mastra({
  agents: { shopAssist },
  workflows: { returnWorkflow },
  storage: new InMemoryStore(), // lost on restart. Fine for learning.
  observability: new Observability({
    configs: { default: { serviceName: "shopassist", exporters: [new MastraStorageExporter()] } }, // traces → Studio
  }),
});
