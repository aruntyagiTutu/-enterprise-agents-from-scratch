// Ep 7 Step 1: the starting point. This is the Mastra agent's file, but for now it just
// hands every message to our hand-built agent from Ep 1-6 (../scratch/agent.ts).
// Copy this into src/mastra/agent.ts, run `npm start`, and the chat works exactly like Ep 6.
// Then we replace it, piece by piece, with Mastra. ../scratch/agent.ts itself never changes again:
// run `AGENT=scratch npm start` any time to see the hand-built version.

export { agent, resetMemory } from "../scratch/agent.js";
