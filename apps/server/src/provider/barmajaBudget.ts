import upstream from "./agentContextBudget.json" with { type: "json" };

// Keep the upstream snapshot intact. Update only this difference when the fork's tools change.
const changeReviewToolBytes = 9645;

export const budget = {
  ...upstream,
  mcpToolListJsonBytes: upstream.mcpToolListJsonBytes + changeReviewToolBytes,
};
