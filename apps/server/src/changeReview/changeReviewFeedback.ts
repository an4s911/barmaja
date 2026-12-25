import {
  type ChangeReview,
  type ChangeReviewChange,
  type ChangeReviewProgress,
  type ChangeReviewSentFeedback,
  type ChangeReviewSource,
  MINOR_CHANGE_REVIEW_STEP_ID,
  UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
  changeReviewFeedbackRows,
  changeReviewPartKey,
  changeReviewPartOfKey,
  changeReviewStepGroups,
  isChangeReviewFeedbackKey,
} from "@t3tools/contracts/changeReview";

import { reviewHeading, reviewQuote } from "@t3tools/shared/changeReviewMessage";
import type { SentFeedback, SentReviewFeedback, StoredSource } from "./changeReviewStore.ts";

/** Barmaja: which feedback is new since it was last sent, and the message that sends it. */

const MARKED_TERM = /«([^«»\n]+)»/g;
const plainText = (text: string) =>
  text.replace(MARKED_TERM, (_match, term: string) => term.trim());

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

type FeedbackRows = ReturnType<typeof changeReviewFeedbackRows>;

/**
 * Part feedback whose part a revision removed joins its step's own, naming the part, so none of it
 * is lost. Sorted, so progress and its sent copy fold to the same text.
 */
export function foldPartFeedback(
  rows: FeedbackRows,
  texts: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const moved = Object.entries(texts)
    .flatMap(([key, text]) => {
      const part = changeReviewPartOfKey(key);
      return part !== null && rows.has(part.stepId) && !isChangeReviewFeedbackKey(rows, key)
        ? [{ key, ...part, text: text.trim() }]
        : [];
    })
    .toSorted((left, right) => (left.key < right.key ? -1 : 1));
  if (moved.length === 0) return texts;
  const gone = new Set(moved.map(({ key }) => key));
  const folded: Record<string, string> = Object.fromEntries(
    Object.entries(texts).filter(([key]) => !gone.has(key)),
  );
  for (const { stepId, title, text } of moved) {
    if (text.length === 0) continue;
    const own = folded[stepId]?.trim() ?? "";
    const note = `On the part "${plainText(title)}":\n${text}`;
    folded[stepId] = own.length === 0 ? note : `${own}\n\n${note}`;
  }
  return folded;
}

export const foldProgress = (
  rows: FeedbackRows,
  progress: ChangeReviewProgress,
): ChangeReviewProgress => {
  const comments = foldPartFeedback(rows, progress.comments);
  const requests = foldPartFeedback(rows, progress.requests);
  return comments === progress.comments && requests === progress.requests
    ? progress
    : { ...progress, comments, requests };
};

/** Feedback on the review's own steps and their parts that differs from what was last sent. */
export function unsentFeedback(input: {
  readonly sourceKey: string;
  readonly diffHash: string;
  readonly review: ChangeReview;
  readonly progress: ChangeReviewProgress;
  readonly verdict: "approved" | "rejected" | null;
  readonly sent: SentFeedback;
}): ChangeReviewSentFeedback | null {
  const rows = changeReviewFeedbackRows(input.review.changes);
  const sentReview = input.sent.reviews[input.review.diffHash] ?? EMPTY_SENT_REVIEW;
  const fresh = (
    texts: Readonly<Record<string, string>>,
    sent: Readonly<Record<string, string>>,
  ) => {
    const sentFolded = foldPartFeedback(rows, sent);
    return Object.fromEntries(
      trimmedEntries(foldPartFeedback(rows, texts)).filter(
        ([id, text]) =>
          isChangeReviewFeedbackKey(rows, id) && text !== (sentFolded[id] ?? "").trim(),
      ),
    );
  };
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

/**
 * Records feedback as sent; later edits differ from it, so they count as unsent again. `rows` are
 * the review's current ones, so what was sent on a removed part is kept as folded, like the progress.
 */
export function markSent(
  source: StoredSource,
  item: ChangeReviewSentFeedback,
  rows?: FeedbackRows,
): StoredSource {
  const sent = sentFeedbackOf(source);
  const stored = sent.reviews[item.reviewDiffHash] ?? EMPTY_SENT_REVIEW;
  const review =
    rows === undefined
      ? stored
      : {
          ...stored,
          requests: foldPartFeedback(rows, stored.requests),
          comments: foldPartFeedback(rows, stored.comments),
        };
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

type FeedbackSource = Pick<
  ChangeReviewSource,
  "key" | "kind" | "name" | "branch" | "worktreePath" | "baseRef" | "pullRequest" | "start"
>;

/** A base compared on a remote (`origin/anas`) names its local branch; local names may hold a slash. */
export function localBaseBranch(baseRef: string, remotes: ReadonlyArray<string>) {
  const remote = remotes.find((name) => baseRef.startsWith(`${name}/`));
  return remote === undefined ? baseRef : baseRef.slice(remote.length + 1);
}

function approvalText(source: FeedbackSource, remotes: ReadonlyArray<string>) {
  const base = source.baseRef ? localBaseBranch(source.baseRef, remotes) : undefined;
  const action =
    source.kind === "main"
      ? "Push the default branch."
      : source.kind === "pull-request"
        ? "Merge the pull request."
        : `Merge locally into ${base ? `\`${base}\`` : "the original base branch"}. Do not push. The merged result needs a separate review.`;
  const range =
    source.kind === "branch" && source.start
      ? `Only changes after \`${source.start.commit.slice(0, 10)}\` are approved. Stop and report if the target lacks that commit or its history, or the merge includes anything else.`
      : "";
  return {
    action,
    checks: [
      range || "Include only the exact approved changes.",
      "Immediately before acting, call `t3_change_review_read` for this source. Stop and report unless `approved: true` and `outdated: false`.",
    ],
  };
}

function rejectionText(source: FeedbackSource) {
  const action =
    source.kind === "pull-request"
      ? "Close the pull request without merging."
      : source.kind === "main"
        ? "Revert the rejected changes on the default branch."
        : `Revert the rejected changes. Alternatively, if no other work is present, delete ${source.branch ? (source.worktreePath ? "the branch and its worktree" : "the branch") : "the worktree"}.`;
  return {
    action,
    checks: [
      "Preserve unrelated work. Report the hash of the last commit and stash uncommitted edits before undoing anything.",
      "Immediately before undoing anything, call `t3_change_review_read` for this source. Stop and report unless `rejected: true`.",
    ],
  };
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
  const paths = stepFilePaths(review, step).filter((path) => path !== plainText(step.title));
  return [
    `**${step.number}. ${plainText(step.title)}**`,
    ...(paths.length ? [paths.map((path) => `\`${path}\``).join(", ")] : []),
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

function feedbackSection(
  { source, review, verdict, unsent }: FeedbackSection,
  remotes: ReadonlyArray<string>,
) {
  const rows = changeReviewFeedbackRows(review.changes);
  const keys = [...new Set([...Object.keys(unsent.requests), ...Object.keys(unsent.comments)])];
  const stepOf = (key: string) => changeReviewPartOfKey(key)?.stepId ?? key;
  const steps = reviewSteps(review).filter(({ id }) => keys.some((key) => stepOf(key) === id));
  const requests = Object.keys(unsent.requests).length > 0;
  const comments = Object.keys(unsent.comments).length > 0;
  const status =
    verdict !== null
      ? unsent.verdict === undefined
        ? `Follow-up on ${verdict === "approved" ? "approval" : "rejection"}`
        : verdict === "approved"
          ? "Approved ✅"
          : "Rejected ❌"
      : requests
        ? "Changes requested"
        : comments
          ? "Comments"
          : "Note";
  const blocks = [reviewHeading(source, status)];
  const instructions: string[] = [];
  if (verdict !== null) {
    if (unsent.verdict !== undefined) {
      const { action, checks } =
        verdict === "approved" ? approvalText(source, remotes) : rejectionText(source);
      blocks.push(action);
      instructions.push(...checks);
    }
    if (comments) instructions.push("Comments are for context only. Do not change code for them.");
  } else if (steps.length > 0) {
    if (requests) instructions.push("Make the requested changes.");
    if (Object.keys(unsent.comments).some((key) => unsent.requests[key] === undefined)) {
      instructions.push("Act on standalone comments only where they identify a real problem.");
    }
    instructions.push("Keep everything else unchanged and report what changed for each item.");
  }
  if (unsent.note !== undefined) blocks.push(reviewQuote("Review note", unsent.note));
  const quotes = (key: string) => {
    const request = unsent.requests[key];
    const comment = unsent.comments[key];
    if (request !== undefined) blocks.push(reviewQuote("Request", request));
    if (comment !== undefined) blocks.push(reviewQuote("Comment", comment));
  };
  for (const step of steps) {
    blocks.push(describeStep(review, step).join("  \n"));
    quotes(step.id);
    for (const title of rows.get(step.id) ?? []) {
      const key = changeReviewPartKey(step.id, title);
      if (unsent.requests[key] === undefined && unsent.comments[key] === undefined) continue;
      blocks.push(`Part: ${plainText(title)}`);
      quotes(key);
    }
  }
  if (instructions.length) {
    blocks.push(["**Agent instructions**", ...instructions.map((line) => `- ${line}`)].join("\n"));
  }
  return blocks.join("\n\n");
}

/** One message with every source's unsent feedback. It stays English: it is a prompt for an agent. */
export function buildFeedbackMessage(
  sections: ReadonlyArray<FeedbackSection>,
  remotes: ReadonlyArray<string> = [],
) {
  return sections.map((section) => feedbackSection(section, remotes)).join("\n\n---\n\n");
}
