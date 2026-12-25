import { changeReviewPullRequestKey } from "@t3tools/contracts/changeReview";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ChangeReviewService from "../../../changeReview/ChangeReviewService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ChangeReviewToolkit } from "./tools.ts";

/** The calling agent's thread, once change review is on. */
const callingThread = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.changeReview !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Change review is off in Settings.",
    });
  }
  const threadId = scope.thread?.threadId;
  if (threadId === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Only an agent working in a thread can use the change review.",
    });
  }
  return threadId;
});

const asToolFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(ChangeReviewToolkit, {
  t3_change_review_save: McpToolAccess.actsAsCaller((review) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      const service = yield* ChangeReviewService.ChangeReviewService;
      return yield* service.save({ threadId, review }).pipe(Effect.mapError(asToolFailure));
    }),
  ),
  t3_change_review_set_request_thread: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      const service = yield* ChangeReviewService.ChangeReviewService;
      return yield* service
        .setRequestThreadFor({ threadId, input })
        .pipe(Effect.mapError(asToolFailure));
    }),
  ),
  t3_change_review_add_pull_request: McpToolAccess.actsAsCaller(({ pullRequest, remove }) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      const shell = yield* (yield* ThreadManagementService.ThreadManagementService)
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null)
        return yield* asToolFailure({ message: "This thread could not be found." });
      const service = yield* ChangeReviewService.ChangeReviewService;
      const input = { projectId: shell.projectId, pullRequest };
      yield* (
        remove === true ? service.removePullRequest(input) : service.addPullRequest(input)
      ).pipe(Effect.mapError(asToolFailure));
      return { source: changeReviewPullRequestKey(pullRequest), inChangeReview: remove !== true };
    }),
  ),
  t3_change_review_read: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callingThread;
      const service = yield* ChangeReviewService.ChangeReviewService;
      return yield* service.read({ threadId, input }).pipe(Effect.mapError(asToolFailure));
    }),
  ),
});
