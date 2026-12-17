import {
  type ChangeReview,
  type ChangeReviewChange,
  type ChangeReviewProgress,
  type ChangeReviewSentFeedback,
  type ChangeReviewSource,
  MINOR_CHANGE_REVIEW_STEP_ID,
  UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
  changeReviewStepGroups,
} from "@t3tools/contracts";

import type { SentFeedback, SentReviewFeedback, StoredSource } from "./changeReviewStore.ts";

/** Barmaja: which feedback is new since it was last sent, and the message that sends it. */

const EMPTY_SENT_REVIEW: SentReviewFeedback = { requests: {}, comments: {}, note: "" };

const trimmedEntries = (texts: Readonly<Record<string, string>>) =>
  Object.entries(texts).flatMap(([id, text]) => {
    const trimmed = text.trim();
    return trimmed.length === 0 ? [] : [[id, trimmed] as const];
  });

/**
 * What was sent for a source. State saved before this was tracked counts its approval and any
 * feedback sent the old way (`requestedAt`) as sent, so neither goes out again.
 */
export function sentFeedbackOf(source: StoredSource): SentFeedback {
  if (source.sent !== undefined) return source.sent;
  return {
    verdict: source.approvedDiffHash === null ? null : `approved:${source.approvedDiffHash}`,
    reviews: Object.fromEntries(
      Object.entries(source.progress)
        .filter(([, progress]) => progress.requestedAt !== null)
        .map(([hash, progress]) => [
          hash,
          {
            requests: Object.fromEntries(trimmedEntries(progress.requests)),
            comments: Object.fromEntries(trimmedEntries(progress.comments)),
            note: progress.note.trim(),
          },
        ]),
    ),
  };
}

/** Fixes the reading of old state before the first write changes the source. */
export const withSentTracked = (source: StoredSource): StoredSource =>
  source.sent === undefined ? { ...source, sent: sentFeedbackOf(source) } : source;

export function verdictOf(source: StoredSource, diffHash: string) {
  if (source.approvedDiffHash === diffHash) return "approved" as const;
  if (source.rejectedDiffHash === diffHash) return "rejected" as const;
  return null;
}

interface Step {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly changes: ReadonlyArray<ChangeReviewChange>;
}

/** The steps a reviewer walks: main changes in order, then one for every minor change. */
function reviewSteps(review: ChangeReview): Array<Step> {
  const { main, minor, undescribed } = changeReviewStepGroups(review.changes);
  const steps: Array<Step> = main.map((change, index) => ({
    id: change.id,
    number: index + 1,
    title: change.title,
    changes: [change],
  }));
  if (minor.length > 0) {
    steps.push({
      id: MINOR_CHANGE_REVIEW_STEP_ID,
      number: steps.length + 1,
      title: "Minor changes",
      changes: minor,
    });
  }
  if (undescribed.length > 0) {
    steps.push({
      id: UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
      number: steps.length + 1,
      title: "Not described by the saved review",
      changes: undescribed,
    });
  }
  return steps;
}

/** Feedback on the review's own steps that differs from what was last sent. */
export function unsentFeedback(input: {
  readonly sourceKey: string;
  readonly diffHash: string;
  readonly review: ChangeReview;
  readonly progress: ChangeReviewProgress;
  readonly verdict: "approved" | "rejected" | null;
  readonly sent: SentFeedback;
}): ChangeReviewSentFeedback | null {
  const stepIds = new Set(reviewSteps(input.review).map((step) => step.id));
  const sentReview = input.sent.reviews[input.review.diffHash] ?? EMPTY_SENT_REVIEW;
  const fresh = (texts: Readonly<Record<string, string>>, sent: Readonly<Record<string, string>>) =>
    Object.fromEntries(
      trimmedEntries(texts).filter(
        ([id, text]) => stepIds.has(id) && text !== (sent[id] ?? "").trim(),
      ),
    );
  // An approval or rejection answers the review; change requests written before it are dropped.
  const requests =
    input.verdict === null ? fresh(input.progress.requests, sentReview.requests) : {};
  const comments = fresh(input.progress.comments, sentReview.comments);
  const note = input.progress.note.trim();
  const verdict = input.verdict === null ? null : `${input.verdict}:${input.diffHash}`;
  const item: ChangeReviewSentFeedback = {
    sourceKey: input.sourceKey,
    reviewDiffHash: input.review.diffHash,
    ...(verdict !== null && verdict !== input.sent.verdict ? { verdict } : {}),
    requests,
    comments,
    ...(note.length > 0 && note !== sentReview.note.trim() ? { note } : {}),
  };
  const empty =
    item.verdict === undefined &&
    item.note === undefined &&
    Object.keys(requests).length === 0 &&
    Object.keys(comments).length === 0;
  return empty ? null : item;
}

/** Records feedback as sent; later edits differ from it, so they count as unsent again. */
export function markSent(source: StoredSource, item: ChangeReviewSentFeedback): StoredSource {
  const sent = sentFeedbackOf(source);
  const review = sent.reviews[item.reviewDiffHash] ?? EMPTY_SENT_REVIEW;
  // Old reviews go once their progress is no longer kept.
  const kept = Object.entries(sent.reviews).filter(
    ([hash]) => hash !== item.reviewDiffHash && source.progress[hash] !== undefined,
  );
  return {
    ...source,
    sent: {
      verdict: item.verdict ?? sent.verdict,
      reviews: Object.fromEntries([
        ...kept,
        [
          item.reviewDiffHash,
          {
            requests: { ...review.requests, ...item.requests },
            comments: { ...review.comments, ...item.comments },
            note: item.note ?? review.note,
          },
        ],
      ]),
    },
  };
}

const MARKED_TERM = /«([^«»\n]+)»/g;
const plainText = (text: string) =>
  text.replace(MARKED_TERM, (_match, term: string) => term.trim());

type FeedbackSource = Pick<
  ChangeReviewSource,
  "key" | "kind" | "name" | "branch" | "worktreePath" | "baseRef" | "pullRequest" | "start"
>;

/** Names a source for an agent, which may work somewhere else in the project. */
export function describeSource(source: FeedbackSource) {
  switch (source.kind) {
    case "main":
      return `Default branch${source.branch ? ` \`${source.branch}\`` : ""}, not pushed yet`;
    case "pull-request": {
      const pullRequest = source.pullRequest;
      if (!pullRequest) return `Pull request ${source.name}`;
      return `Pull request ${pullRequest.repository}#${pullRequest.number}, "${pullRequest.title}"`;
    }
    default:
      if (source.branch) {
        return source.worktreePath
          ? `Branch \`${source.branch}\`, worktree at ${source.worktreePath}`
          : `Branch \`${source.branch}\``;
      }
      return source.worktreePath ? `Worktree at ${source.worktreePath}` : source.name;
  }
}

/** A base compared on a remote (`origin/anas`) names its local branch; local names may hold a slash. */
export function localBaseBranch(baseRef: string, remotes: ReadonlyArray<string>) {
  const remote = remotes.find((name) => baseRef.startsWith(`${name}/`));
  return remote === undefined ? baseRef : baseRef.slice(remote.length + 1);
}

function approvalText(source: FeedbackSource, remotes: ReadonlyArray<string>) {
  const read = `t3_change_review_read (source: "${source.key}")`;
  const base = source.baseRef ? localBaseBranch(source.baseRef, remotes) : undefined;
  const action =
    source.kind === "main"
      ? `push it${source.branch ? ` to \`${source.branch}\`` : ""}`
      : source.kind === "pull-request"
        ? "merge the pull request"
        : base
          ? `merge it into the local branch \`${base}\`. Do not push \`${base}\`: this approval does not cover that, and the merged result gets its own review`
          : "merge it into the local branch it was made from. Do not push that branch: this approval does not cover that, and the merged result gets its own review";
  const range =
    source.kind === "branch" && source.start
      ? ` It covers only the changes after ${source.start.commit.slice(0, 10)}: if the branch you merge into lacks the commits before that, stop and tell me, and check that the merge brings in nothing else.`
      : "";
  return `Approved. Go ahead for exactly the code I approved, with nothing added: ${action}.${range} Right before you do, call ${read} and check that it says approved: true and outdated: false. If not, stop and tell me.`;
}

function rejectionText(source: FeedbackSource) {
  const read = `t3_change_review_read (source: "${source.key}")`;
  const undo =
    source.kind === "pull-request"
      ? "close the pull request without merging it"
      : source.kind === "main"
        ? `revert them${source.branch ? ` on \`${source.branch}\`` : ""}`
        : source.branch && source.worktreePath
          ? `revert them, or delete branch \`${source.branch}\` and its worktree at ${source.worktreePath} if they hold nothing else`
          : source.branch
            ? `revert them, or delete branch \`${source.branch}\` if it holds nothing else`
            : `revert them, or remove the worktree at ${source.worktreePath ?? source.name} if it holds nothing else`;
  return `Rejected. These changes are bad, so undo them: ${undo}. Undo only the rejected changes and keep any unrelated work. Right before you undo anything, call ${read} and check that it says rejected: true; if not, stop and tell me. Then tell me the last commit hash, and stash rather than discard uncommitted edits, so the changes can be restored.`;
}

/** The files a change touches, for the agent. */
function stepFilePaths(review: ChangeReview, step: Step) {
  const parts = step.changes.flatMap((change) => change.parts);
  const ids = new Set(parts.flatMap((part) => part.hunkIds));
  const paths = review.files
    .filter((file) => file.hunks.some((hunk) => ids.has(hunk.id)))
    .map((file) => file.path);
  if (paths.length > 0) return paths;
  // Hunkless file changes are titled by their path.
  return parts
    .map((part) => part.title)
    .filter((title) => review.files.some((file) => file.path === title));
}

function describeStep(review: ChangeReview, step: Step) {
  const paths = stepFilePaths(review, step);
  return [
    `#### Change ${step.number}: ${plainText(step.title)}`,
    ...(paths.length === 0 ? [] : [`Files: ${paths.join(", ")}`]),
    // The review hides this text under screenshots; the agent still needs it to know what was shown.
    ...step.changes
      .flatMap((change) => change.parts)
      .flatMap((part) =>
        part.beforeImage === undefined && part.afterImage === undefined
          ? []
          : [
              `Screens (${plainText(part.title)}): before: ${plainText(part.before) || "nothing"}; after: ${plainText(part.after) || "nothing"}`,
            ],
      ),
  ];
}

export interface FeedbackSection {
  readonly source: FeedbackSource;
  readonly review: ChangeReview;
  /** The source's verdict now, which may have been sent before. */
  readonly verdict: "approved" | "rejected" | null;
  readonly unsent: ChangeReviewSentFeedback;
}

function sectionLines(
  { source, review, verdict, unsent }: FeedbackSection,
  remotes: ReadonlyArray<string>,
) {
  const steps = reviewSteps(review);
  const lines = [`## ${describeSource(source)} (source \`${source.key}\`)`, ""];
  const requested = steps.filter((step) => unsent.requests[step.id] !== undefined);
  const commented = steps.filter((step) => unsent.comments[step.id] !== undefined);
  if (verdict !== null) {
    if (unsent.verdict !== undefined) {
      lines.push(
        verdict === "approved" ? approvalText(source, remotes) : rejectionText(source),
        "",
      );
    } else {
      lines.push(
        verdict === "approved"
          ? "I approved these changes earlier; this adds to that."
          : "I rejected these changes earlier; this adds to that.",
        "",
      );
    }
    if (unsent.note !== undefined) {
      lines.push(`${verdict === "rejected" ? "Reason" : "Note"}: ${unsent.note}`, "");
    }
    if (commented.length > 0) {
      lines.push("### Comments", "For context only; do not change the code for these.", "");
      for (const step of commented) {
        lines.push(...describeStep(review, step), `Comment: ${unsent.comments[step.id]}`, "");
      }
    }
    return lines;
  }
  const commentOnly = commented.filter((step) => !requested.includes(step));
  if (requested.length === 0 && commentOnly.length === 0) {
    if (unsent.note !== undefined) lines.push("My note on these changes:", "", unsent.note, "");
    return lines;
  }
  lines.push("I reviewed these changes. Please update them as described below.", "");
  if (requested.length > 0) {
    lines.push("### Changes to make", "");
    for (const step of requested) {
      lines.push(...describeStep(review, step), `Requested: ${unsent.requests[step.id]}`);
      const comment = unsent.comments[step.id];
      if (comment !== undefined) lines.push(`Comment: ${comment}`);
      lines.push("");
    }
  }
  if (commentOnly.length > 0) {
    lines.push("### Comments", "Act on these only where they point to a real problem.", "");
    for (const step of commentOnly) {
      lines.push(...describeStep(review, step), `Comment: ${unsent.comments[step.id]}`, "");
    }
  }
  if (unsent.note !== undefined) lines.push("### Overall note", unsent.note, "");
  lines.push(
    "Keep every other change as it is. When you are done, list what you changed for each item above.",
    "",
  );
  return lines;
}

/** One message with every source's unsent feedback. It stays English: it is a prompt for an agent. */
export function buildFeedbackMessage(
  sections: ReadonlyArray<FeedbackSection>,
  remotes: ReadonlyArray<string> = [],
) {
  if (sections.length === 0) return "";
  return [
    "Here is my change review feedback. Each section is one source of this project's change review, named by its source key.",
    "",
    ...sections.flatMap((section) => sectionLines(section, remotes)),
  ]
    .join("\n")
    .trimEnd();
}
