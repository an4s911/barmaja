import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import { T, useGT } from "gt-react";
import { CheckIcon, ListChecksIcon } from "lucide-react";
import { createContext, useContext, useState, type ComponentType } from "react";
import { useQuietThreadShell } from "~/state/entities";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ReviewProject } from "./reviewActions";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { useChangeReviewPullRequests } from "./useChangeReviewPullRequests";

function reviewRef({ repository, number, host }: PullRequestRef) {
  return { repository, number, ...(host ? { host } : {}) };
}

/** Adds the open pull request to the thread's project change review, or takes it out again. */
function ChangeReviewPullRequestButton({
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
        await changeReview.toggle(reviewRef(reference));
        setBusy(false);
      }}
    >
      {busy ? <Spinner /> : added ? <CheckIcon /> : <ListChecksIcon />}
      {added ? <T>In change review</T> : <T>Add to change review</T>}
    </Button>
  );
}

export function ReviewDetailButton({
  environmentId,
  reference,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
}) {
  const projectId = useContext(ReviewProject);
  return projectId === null ? null : (
    <ChangeReviewPullRequestButton
      environmentId={environmentId}
      projectId={projectId}
      reference={reference}
    />
  );
}

// All visible rows share one project subscription and one set of pull requests.
const ReviewList = createContext<ReturnType<typeof useChangeReviewPullRequests>>(null);

export function ReviewRows({
  threadRef,
  panel: Panel,
}: {
  threadRef: ScopedThreadRef;
  panel: ComponentType<{ threadRef: ScopedThreadRef }>;
}) {
  const thread = useQuietThreadShell(threadRef);
  const review = useChangeReviewPullRequests(threadRef.environmentId, thread?.projectId ?? null);
  return (
    <ReviewList value={review}>
      <Panel threadRef={threadRef} />
    </ReviewList>
  );
}

export function ReviewRowButton({ reference }: { reference: PullRequestRef }) {
  const gt = useGT();
  const review = useContext(ReviewList);
  if (!review?.loaded) return null;
  const added = review.has(reference);
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon-micro"
          aria-label={added ? gt`Remove from change review` : gt`Add to change review`}
          aria-pressed={added}
          className="relative"
          onClick={() => void review.toggle(reviewRef(reference))}
        />
      }
      label={added ? gt`In change review. Click to remove` : gt`Add to change review`}
    >
      <ListChecksIcon className={cn("size-3.5", added && "text-info-foreground")} />
    </SharedTooltipTrigger>
  );
}
