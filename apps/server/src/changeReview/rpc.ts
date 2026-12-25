import type { VcsCreateWorktreeInput } from "@t3tools/contracts/git";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as ChangeReviewService from "./ChangeReviewService.ts";

// Record the starting branch as the review base, as task folders do.
export function withBase(input: VcsCreateWorktreeInput) {
  return { ...input, baseRefName: input.baseRefName ?? input.refName };
}

export const handlers = Effect.gen(function* () {
  const review = yield* ChangeReviewService.ChangeReviewService;
  return {
    [WS_METHODS.changeReviewSubscribeProject]: review.projectState,
    [WS_METHODS.changeReviewSubscribeSource]: review.sourceState,
    [WS_METHODS.changeReviewRefresh]: review.refresh,
    [WS_METHODS.changeReviewUpdateProgress]: review.updateProgress,
    [WS_METHODS.changeReviewApprove]: review.approve,
    [WS_METHODS.changeReviewPrepareFeedback]: review.prepareFeedback,
    [WS_METHODS.changeReviewMarkFeedbackSent]: review.markFeedbackSent,
    [WS_METHODS.changeReviewSetRequestThread]: review.setRequestThread,
    [WS_METHODS.changeReviewAddPullRequest]: review.addPullRequest,
    [WS_METHODS.changeReviewRemovePullRequest]: review.removePullRequest,
  };
});
