import type { EnvironmentId, ProjectId, PullRequestRef } from "@t3tools/contracts";
import { T } from "gt-react";
import { CheckIcon, ListChecksIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { useChangeReviewPullRequests } from "./useChangeReviewPullRequests";

/** Adds the open pull request to the thread's project change review, or takes it out again. */
export function ChangeReviewPullRequestButton({
  environmentId,
  projectId,
  reference,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  reference: PullRequestRef;
}) {
  const changeReview = useChangeReviewPullRequests(environmentId, projectId);
  const [busy, setBusy] = useState(false);
  if (changeReview === null || !changeReview.loaded) return null;
  const added = changeReview.has(reference);
  return (
    <Button
      variant={added ? "secondary" : "outline"}
      size="xs"
      disabled={busy}
      aria-pressed={added}
      onClick={async () => {
        setBusy(true);
        await changeReview.toggle({
          repository: reference.repository,
          number: reference.number,
          ...(reference.host ? { host: reference.host } : {}),
        });
        setBusy(false);
      }}
    >
      {busy ? <Spinner /> : added ? <CheckIcon /> : <ListChecksIcon />}
      {added ? <T>In change review</T> : <T>Add to change review</T>}
    </Button>
  );
}
