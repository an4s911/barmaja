import {
  type ChangeReview,
  type ChangeReviewChange,
  type ChangeReviewFile,
  type ChangeReviewHunk,
  type ChangeReviewPart,
  type ChangeReviewProgress,
  type ChangeReviewSource,
  type ChangeReviewTerm,
  EMPTY_CHANGE_REVIEW_PROGRESS,
  UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
  changeReviewStepGroups,
} from "@t3tools/contracts";

/** Where the reviewer is and what they wrote; the server keeps it per source and diff. */
export type ChangeReviewSession = ChangeReviewProgress;

export const EMPTY_CHANGE_REVIEW_SESSION: ChangeReviewSession = EMPTY_CHANGE_REVIEW_PROGRESS;

export const FINISH_POSITION = "finish";

// The model wraps on-screen names (buttons, fields, screens) in «…»; see buildChangeReviewPrompt.
const MARKED_TERM = /«([^«»\n]+)»/g;

/** Review text split into plain runs and «marked» names; a lone marker stays plain text. */
export function splitMarkedText(text: string): Array<{ text: string; marked: boolean }> {
  const runs: Array<{ text: string; marked: boolean }> = [];
  let last = 0;
  for (const match of text.matchAll(MARKED_TERM)) {
    const term = match[1]?.trim() ?? "";
    if (term.length === 0) continue;
    if (match.index > last) runs.push({ text: text.slice(last, match.index), marked: false });
    runs.push({ text: term, marked: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), marked: false });
  return runs;
}

/** Review text with its markers removed, for labels and the message to the agent. */
export function plainText(text: string) {
  return splitMarkedText(text)
    .map((run) => run.text)
    .join("");
}

export const MINOR_STEP_ID = "minor";

/** A change the reviewer walks; the last one may gather every minor change as `members`. */
export type ReviewStep = ChangeReviewChange & {
  readonly members?: ReadonlyArray<ChangeReviewChange>;
};

/**
 * The main changes in order, then one "Minor changes" step holding the minor ones untouched, then
 * one step listing every file the saved review does not describe.
 */
export function reviewSteps(review: ChangeReview): Array<ReviewStep> {
  const { main, minor, undescribed } = changeReviewStepGroups(review.changes);
  const steps: Array<ReviewStep> = [...main];
  if (minor.length > 0) {
    steps.push({
      id: MINOR_STEP_ID,
      kind: "minor",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- the agent message stays English; the UI shows a translated title
      title: "Minor changes",
      why: "",
      details: [],
      parts: minor.flatMap((change) => change.parts),
      members: minor,
    });
  }
  if (undescribed.length > 0) {
    steps.push({
      id: UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
      kind: "minor",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- the agent message stays English; the UI shows a translated title
      title: "Not described by the saved review",
      why: "",
      details: [],
      parts: undescribed.flatMap((change) => change.parts),
      members: undescribed,
    });
  }
  return steps;
}

/** Where the reviewer is: the saved step if it still exists, else the first one. */
/** What marks a step viewed; each update makes a new key, so an updated step is unviewed again. */
export function viewKey(step: ReviewStep) {
  const updates = step.members
    ? step.members.reduce((sum, member) => sum + (member.updates?.count ?? 0), 0)
    : (step.updates?.count ?? 0);
  return updates === 0 ? step.id : `${step.id}@${updates}`;
}

/** Moves to a position and marks the step there viewed. */
export function visit(
  review: ChangeReview,
  session: ChangeReviewSession,
  position: string,
): Partial<ChangeReviewSession> {
  const step = reviewSteps(review).find((candidate) => candidate.id === position);
  if (step === undefined) return { position };
  const key = viewKey(step);
  return session.viewed.includes(key)
    ? { position }
    : { position, viewed: [...session.viewed, key] };
}

export function currentPosition(review: ChangeReview, session: ChangeReviewSession) {
  const steps = reviewSteps(review);
  if (session.position === FINISH_POSITION || steps.length === 0) return FINISH_POSITION;
  return steps.some((step) => step.id === session.position)
    ? (session.position as string)
    : (steps[0]?.id ?? FINISH_POSITION);
}

/** Whether any of a step's code is not committed yet. */
export function stepHasUncommitted(review: ChangeReview, step: ReviewStep) {
  const ids = new Set(step.parts.flatMap((part) => part.hunkIds));
  return review.files.some((file) =>
    file.hunks.some((hunk) => hunk.uncommitted === true && ids.has(hunk.id)),
  );
}

export function reviewTotals(files: ReadonlyArray<ChangeReviewFile>) {
  return files.reduce(
    (totals, file) => ({
      files: totals.files + 1,
      additions: totals.additions + file.additions,
      deletions: totals.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}

export interface ChangeReviewCodeBlock {
  readonly file: ChangeReviewFile;
  readonly hunks: ChangeReviewFile["hunks"];
  readonly additions: number;
  readonly deletions: number;
}

/** A part's hunks grouped by file, in diff order. */
export function partCodeBlocks(
  files: ReadonlyArray<ChangeReviewFile>,
  part: ChangeReviewPart,
): Array<ChangeReviewCodeBlock> {
  const wanted = new Set(part.hunkIds);
  return files.flatMap((file) => {
    const hunks = file.hunks.filter((hunk) => wanted.has(hunk.id));
    // A file with no hunks (binary, rename only) is named by the part's title instead.
    const named = file.hunks.length === 0 && part.title === file.path;
    if (hunks.length === 0 && !named) return [];
    return [
      {
        file,
        hunks,
        additions: hunks.reduce((sum, hunk) => sum + hunk.additions, 0),
        deletions: hunks.reduce((sum, hunk) => sum + hunk.deletions, 0),
      },
    ];
  });
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function hunkRange(header: string) {
  const match = HUNK_HEADER.exec(header);
  if (!match) return null;
  return {
    oldStart: Number(match[1]),
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4]),
  };
}

export interface DiffRow {
  readonly kind: "add" | "delete" | "context" | "note";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

/** A hunk's lines with old and new line numbers, counted from its `@@` header. */
export function hunkRows(hunk: ChangeReviewHunk): Array<DiffRow> {
  const range = hunkRange(hunk.header);
  let oldLine = range?.oldStart ?? null;
  let newLine = range?.newStart ?? null;
  return hunk.lines.split("\n").map((line): DiffRow => {
    const text = line.slice(1);
    if (line.startsWith("\\")) return { kind: "note", oldLine: null, newLine: null, text: line };
    if (line.startsWith("+")) {
      const row = { kind: "add" as const, oldLine: null, newLine, text };
      if (newLine !== null) newLine += 1;
      return row;
    }
    if (line.startsWith("-")) {
      const row = { kind: "delete" as const, oldLine, newLine: null, text };
      if (oldLine !== null) oldLine += 1;
      return row;
    }
    const row = { kind: "context" as const, oldLine, newLine, text };
    if (oldLine !== null) oldLine += 1;
    if (newLine !== null) newLine += 1;
    return row;
  });
}

/** File lines not shown before `next`: since `previous`, or since the top of the file. */
export function linesSkippedBefore(previous: ChangeReviewHunk | undefined, next: ChangeReviewHunk) {
  const after = hunkRange(next.header);
  if (after === null) return 0;
  const before = previous ? hunkRange(previous.header) : null;
  if (previous && before === null) return 0;
  // A deleted file has no new side, so count its old side.
  const useOld = after.newCount === 0 && (before === null || before.newCount === 0);
  const end =
    before === null
      ? 1
      : useOld
        ? before.oldStart + before.oldCount
        : before.newStart + before.newCount;
  return Math.max(0, (useOld ? after.oldStart : after.newStart) - end);
}

export function hasFeedback(session: ChangeReviewSession) {
  return (
    Object.values(session.requests).some((text) => text.trim().length > 0) ||
    Object.values(session.comments).some((text) => text.trim().length > 0) ||
    session.note.trim().length > 0
  );
}

/** Names the reviewed changes for the agent, which may work somewhere else in the project. */
export function describeSource(source: ChangeReviewSource) {
  switch (source.kind) {
    case "main":
      return `${source.branch ? `the default branch \`${source.branch}\`` : "the default branch"} (not pushed yet)`;
    case "pull-request": {
      const pullRequest = source.pullRequest;
      if (!pullRequest) return `pull request ${source.name}`;
      return `pull request ${pullRequest.repository}#${pullRequest.number} ("${pullRequest.title}")${
        source.branch ? ` on branch \`${source.branch}\`` : ""
      }`;
    }
    default:
      if (source.branch) {
        return source.worktreePath
          ? `branch \`${source.branch}\` (worktree at ${source.worktreePath})`
          : `branch \`${source.branch}\``;
      }
      return source.worktreePath ? `the worktree at ${source.worktreePath}` : source.name;
  }
}

/**
 * What "Generate review" (no review yet) and "Update review" (code changed since it was saved)
 * send to the open thread's agent. It stays English: it is a prompt for the agent, not UI copy.
 */
export function buildReviewRequestMessage(source: ChangeReviewSource, kind: "write" | "update") {
  const name = `«${describeSource(source)}» (source \`${source.key}\`)`;
  const read = `t3_change_review_read (source: "${source.key}")`;
  const save = `t3_change_review_save (source: "${source.key}")`;
  return kind === "write"
    ? // oxlint-disable-next-line t3code/no-untranslated-copy -- a prompt for the agent, not UI copy
      `Please write the change review for ${name}. It has no review yet. Read its changes with ${read}, then save them with ${save}, including screenshots for visual changes.`
    : // oxlint-disable-next-line t3code/no-untranslated-copy -- a prompt for the agent, not UI copy
      `The change review for ${name} needs updating: its code changed since the review was saved, or some edits aren't described yet. Read it with ${read}; it lists the edits no saved change describes. Describe those with ${save}: add them as new changes, or resend an existing change with its id if an edit belongs to it.`;
}

/** Splits text at the review's project terms, matching whole words regardless of case. */
export function splitTerms(
  text: string,
  terms: ReadonlyArray<ChangeReviewTerm>,
): Array<{ text: string; term?: ChangeReviewTerm }> {
  const usable = terms.filter((term) => term.term.trim().length > 0);
  if (usable.length === 0) return [{ text }];
  const byName = new Map(usable.map((term) => [term.term.toLowerCase(), term]));
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${[...byName.keys()]
      .toSorted((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  const pieces: Array<{ text: string; term?: ChangeReviewTerm }> = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const term = byName.get(match[0].toLowerCase());
    if (term === undefined) continue;
    if (match.index > last) pieces.push({ text: text.slice(last, match.index) });
    pieces.push({ text: match[0], term });
    last = match.index + match[0].length;
  }
  if (last < text.length || pieces.length === 0) pieces.push({ text: text.slice(last) });
  return pieces;
}
