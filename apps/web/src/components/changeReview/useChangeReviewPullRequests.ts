import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ChangeReviewPullRequestRef } from "@t3tools/contracts/changeReview";
import { msg, useMessages } from "gt-react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../ui/toast";
import { useChangeReviewEnabled } from "./useChangeReviewEnabled";

const pullRequestKey = (pullRequest: { repository: string; number: number }) =>
  `${pullRequest.repository.toLowerCase()}#${pullRequest.number}`;

/**
 * Which pull requests a thread's project has in its change review, and a toggle for them.
 * Null while change review is off, so callers show nothing.
 */
export function useChangeReviewPullRequests(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
) {
  const resolve = useMessages();
  const m = useStableCallback(resolve);
  const enabled = useChangeReviewEnabled(environmentId) && projectId !== null;
  const query = useEnvironmentQuery(
    enabled && projectId !== null
      ? reviewEnvironment.changeReviewProject({ environmentId, input: { projectId } })
      : null,
    resolve,
  );
  const add = useAtomCommand(reviewEnvironment.changeReviewAddPullRequest, {
    reportFailure: false,
  });
  const remove = useAtomCommand(reviewEnvironment.changeReviewRemovePullRequest, {
    reportFailure: false,
  });
  if (!enabled || projectId === null) return null;
  const added = new Set(
    (query.data?.sources ?? []).flatMap((source) =>
      source.pullRequest ? [pullRequestKey(source.pullRequest)] : [],
    ),
  );
  return {
    loaded: query.data !== null,
    has: (pullRequest: { repository: string; number: number }) =>
      added.has(pullRequestKey(pullRequest)),
    toggle: async (pullRequest: ChangeReviewPullRequestRef) => {
      const adding = !added.has(pullRequestKey(pullRequest));
      const command = adding ? add : remove;
      const result = await command({ environmentId, input: { projectId, pullRequest } });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        toastManager.add({
          type: "error",
          title: adding
            ? m(msg("Could not add the pull request to change review"))
            : m(msg("Could not remove the pull request from change review")),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            m(msg("Try again in a moment.")),
        });
        return;
      }
      toastManager.add({
        type: "success",
        title: adding ? m(msg("Added to change review")) : m(msg("Removed from change review")),
      });
    },
  };
}

export type ChangeReviewPullRequests = NonNullable<ReturnType<typeof useChangeReviewPullRequests>>;
