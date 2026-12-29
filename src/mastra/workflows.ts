// Ep 7: the return chain from Ep 5, as Mastra workflow steps: find-orders → check-eligibility.
// Moved out of agent.ts in S2 Ep 1, because it doesn't change any more.
import { createWorkflow, createStep } from "@mastra/core/workflows";
import { z } from "zod";
import type { Emit } from "../scratch/llm.js";
import { findOrders, checkReturnEligibility } from "../orders.js";

const Orders = z.object({ orders: z.array(z.object({ orderId: z.string(), items: z.array(z.string()) })) });

const findStep = createStep({
  id: "find-orders",
  inputSchema: z.object({ name: z.string() }),
  outputSchema: Orders,
  execute: async ({ inputData }) => {
    const found = findOrders(inputData.name);
    return { orders: "error" in found ? [] : found.orders };
  },
});

const eligibilityStep = createStep({
  id: "check-eligibility",
  inputSchema: Orders,
  outputSchema: z.object({ facts: z.array(z.any()) }),
  execute: async ({ inputData }) => ({
    facts: inputData.orders.map((o) => ({ items: o.items, ...checkReturnEligibility(o.orderId) })),
  }),
});

export const returnWorkflow = createWorkflow({
  id: "return",
  inputSchema: z.object({ name: z.string() }),
  outputSchema: z.object({ facts: z.array(z.any()) }),
})
  .then(findStep)
  .then(eligibilityStep)
  .commit();

export async function runReturnWorkflow(name: string, emit: Emit) {
  emit({ type: "step", name: "workflow: find-orders → check-eligibility", args: name });
  const run = await returnWorkflow.createRun();
  const result = await run.start({ inputData: { name } });
  if (result.status !== "success" || result.result.facts.length === 0) return null; // gate: no LLM needed
  return result.result.facts;
}
