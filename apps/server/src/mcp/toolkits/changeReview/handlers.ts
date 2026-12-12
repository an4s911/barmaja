import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ChangeReviewService from "../../../changeReview/ChangeReviewService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ChangeReviewToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ChangeReviewToolkit, {
  t3_change_review_save: McpToolAccess.actsAsCaller((review) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      if (scope.changeReview !== true) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Change review is off in Settings.",
        });
      }
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Only an agent working in a thread can save its change review.",
        });
      }
      const service = yield* ChangeReviewService.ChangeReviewService;
      return yield* service
        .save({ threadId, review })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
});
