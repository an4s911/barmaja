import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";

/**
 * Barmaja: tells the change review a project's turn ended, so open reviews re-read its sources.
 * A plain listener set, so run finalization can call it without depending on the review service.
 */
export class ChangeReviewTurnEvents extends Context.Reference<{
  readonly listeners: Set<(projectId: ProjectId) => void>;
}>("t3/changeReview/ChangeReviewTurnEvents", {
  defaultValue: () => ({ listeners: new Set() }),
}) {}
