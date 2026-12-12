import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Barmaja: a human review of one source of a project's changes, split into logical changes. */

export const ChangeReviewKind = Schema.Literals(["logic", "visual", "minor"]);
export type ChangeReviewKind = typeof ChangeReviewKind.Type;

export const ChangeReviewHunk = Schema.Struct({
  /** Stable within one review: `h<n>` in diff order. */
  id: TrimmedNonEmptyString,
  /** The `@@ -a,b +c,d @@` line. */
  header: Schema.String,
  /** The hunk's body lines as Git prints them, each starting with ` `, `+`, `-` or `\`. */
  lines: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  /** The body was cut to keep the review small. */
  truncated: Schema.optionalKey(Schema.Boolean),
  /** Lines in this hunk are edits not committed yet. */
  uncommitted: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReviewHunk = typeof ChangeReviewHunk.Type;

export const ChangeReviewFile = Schema.Struct({
  path: TrimmedNonEmptyString,
  previousPath: Schema.optionalKey(TrimmedNonEmptyString),
  status: Schema.Literals(["added", "modified", "deleted", "renamed"]),
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  binary: Schema.optionalKey(Schema.Boolean),
  hunks: Schema.Array(ChangeReviewHunk),
});
export type ChangeReviewFile = typeof ChangeReviewFile.Type;

/** A screenshot an agent saved with its review, kept in the thread's attachments. */
export const ChangeReviewImage = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  alt: Schema.String,
});
export type ChangeReviewImage = typeof ChangeReviewImage.Type;

export const ChangeReviewPart = Schema.Struct({
  title: TrimmedNonEmptyString,
  before: Schema.String,
  after: Schema.String,
  example: Schema.optionalKey(Schema.String),
  hunkIds: Schema.Array(TrimmedNonEmptyString),
  beforeImage: Schema.optionalKey(ChangeReviewImage),
  afterImage: Schema.optionalKey(ChangeReviewImage),
});
export type ChangeReviewPart = typeof ChangeReviewPart.Type;

export const ChangeReviewChange = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ChangeReviewKind,
  /** A logic change that also shows on screen, or the reverse. */
  secondaryKind: Schema.optionalKey(Schema.Literals(["logic", "visual"])),
  title: TrimmedNonEmptyString,
  why: Schema.String,
  details: Schema.Array(Schema.String),
  parts: Schema.Array(ChangeReviewPart),
  /** Set once the agent has replaced this change after first saving it. */
  updates: Schema.optionalKey(Schema.Struct({ count: NonNegativeInt, lastAt: Schema.String })),
});
export type ChangeReviewChange = typeof ChangeReviewChange.Type;

export const ChangeReview = Schema.Struct({
  projectId: ProjectId,
  sourceKey: TrimmedNonEmptyString,
  /** Identifies the diff the review describes; a new diff gets a new review. */
  diffHash: TrimmedNonEmptyString,
  generatedAt: Schema.String,
  /**
   * `agent` was saved turn by turn by the agents working on the source; `model` and `fallback` were generated
   * (fallback: one change per file); `none` means nothing is saved and nothing was generated yet.
   */
  source: Schema.Literals(["agent", "model", "fallback", "none"]),
  fallbackReason: Schema.optionalKey(Schema.String),
  title: TrimmedNonEmptyString,
  files: Schema.Array(ChangeReviewFile),
  /** In story order. Minor changes are included with kind `minor`. */
  changes: Schema.Array(ChangeReviewChange),
  /** Some hunks were left out to keep the review small. */
  truncated: Schema.optionalKey(Schema.Boolean),
  /** The code changed after this review was saved, in ways it does not describe. */
  outdated: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReview = typeof ChangeReview.Type;

export const ChangeReviewSourceKind = Schema.Literals(["main", "branch", "pull-request"]);
export type ChangeReviewSourceKind = typeof ChangeReviewSourceKind.Type;

export const ChangeReviewPullRequestRef = Schema.Struct({
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  host: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ChangeReviewPullRequestRef = typeof ChangeReviewPullRequestRef.Type;

/** One row of a project's change review: the main branch, a branch or worktree, or a PR. */
export const ChangeReviewSource = Schema.Struct({
  key: TrimmedNonEmptyString,
  kind: ChangeReviewSourceKind,
  name: TrimmedNonEmptyString,
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  worktreePath: Schema.optionalKey(TrimmedNonEmptyString),
  pullRequest: Schema.optionalKey(
    Schema.Struct({
      ...ChangeReviewPullRequestRef.fields,
      title: Schema.String,
      url: Schema.String,
    }),
  ),
  files: NonNegativeInt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  /** Some of the source's changes are not committed yet. */
  uncommitted: Schema.Boolean,
  review: Schema.Literals(["agent", "generated", "none"]),
  /** Steps a reviewer walks, and how many of them are not viewed yet. */
  steps: NonNegativeInt,
  unviewed: NonNegativeInt,
  approved: Schema.Boolean,
  generating: Schema.Boolean,
  outdated: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReviewSource = typeof ChangeReviewSource.Type;

export const ChangeReviewProjectState = Schema.Struct({
  projectId: ProjectId,
  computedAt: Schema.String,
  sources: Schema.Array(ChangeReviewSource),
  /** The project's sources could not be read, e.g. it is not a Git repository. */
  error: Schema.optionalKey(Schema.String),
});
export type ChangeReviewProjectState = typeof ChangeReviewProjectState.Type;

/** A reviewer's progress through one review; kept on the server so every device shares it. */
export const ChangeReviewProgress = Schema.Struct({
  viewed: Schema.Array(Schema.String),
  /** Change id → the reviewer's comment. */
  comments: Schema.Record(Schema.String, Schema.String),
  /** Change id → what the reviewer wants changed. */
  requests: Schema.Record(Schema.String, Schema.String),
  note: Schema.String,
  /** A change id, or `finish` for the summary page. */
  position: Schema.NullOr(Schema.String),
  requestedAt: Schema.NullOr(Schema.String),
});
export type ChangeReviewProgress = typeof ChangeReviewProgress.Type;

export const EMPTY_CHANGE_REVIEW_PROGRESS: ChangeReviewProgress = {
  viewed: [],
  comments: {},
  requests: {},
  note: "",
  position: null,
  requestedAt: null,
};

export const ChangeReviewSourceState = Schema.Struct({
  projectId: ProjectId,
  sourceKey: TrimmedNonEmptyString,
  /** Null once the source left the project's list (merged, closed, removed). */
  source: Schema.NullOr(ChangeReviewSource),
  review: Schema.NullOr(ChangeReview),
  progress: ChangeReviewProgress,
  generating: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});
export type ChangeReviewSourceState = typeof ChangeReviewSourceState.Type;

export const ChangeReviewProjectInput = Schema.Struct({ projectId: ProjectId });
export type ChangeReviewProjectInput = typeof ChangeReviewProjectInput.Type;

export const ChangeReviewSourceInput = Schema.Struct({
  projectId: ProjectId,
  sourceKey: TrimmedNonEmptyString,
});
export type ChangeReviewSourceInput = typeof ChangeReviewSourceInput.Type;

export const ChangeReviewGenerateInput = Schema.Struct({
  ...ChangeReviewSourceInput.fields,
  /** Replace a review already generated or saved for this diff. */
  regenerate: Schema.Boolean,
});
export type ChangeReviewGenerateInput = typeof ChangeReviewGenerateInput.Type;

export const ChangeReviewProgressInput = Schema.Struct({
  ...ChangeReviewSourceInput.fields,
  /** The review the progress belongs to; a newer review starts with its own. */
  diffHash: TrimmedNonEmptyString,
  progress: ChangeReviewProgress,
});
export type ChangeReviewProgressInput = typeof ChangeReviewProgressInput.Type;

export const ChangeReviewApproveInput = Schema.Struct({
  ...ChangeReviewSourceInput.fields,
  approved: Schema.Boolean,
});
export type ChangeReviewApproveInput = typeof ChangeReviewApproveInput.Type;

export const ChangeReviewPullRequestInput = Schema.Struct({
  projectId: ProjectId,
  pullRequest: ChangeReviewPullRequestRef,
});
export type ChangeReviewPullRequestInput = typeof ChangeReviewPullRequestInput.Type;

export const changeReviewPullRequestKey = (pullRequest: ChangeReviewPullRequestRef) =>
  `pr:${pullRequest.host ?? ""}:${pullRequest.repository}#${pullRequest.number}`;

export const MINOR_CHANGE_REVIEW_STEP_ID = "minor";

/** What marks a step viewed; each update makes a new key, so an updated step is unviewed again. */
export const changeReviewViewKey = (id: string, updates: number) =>
  updates === 0 ? id : `${id}@${updates}`;

/** The view keys of a review's steps: its main changes in order, then one step for all minor ones. */
export function changeReviewStepKeys(changes: ReadonlyArray<ChangeReviewChange>): Array<string> {
  const keys = changes
    .filter((change) => change.kind !== "minor")
    .map((change) => changeReviewViewKey(change.id, change.updates?.count ?? 0));
  const minor = changes.filter((change) => change.kind === "minor");
  if (minor.length > 0) {
    keys.push(
      changeReviewViewKey(
        MINOR_CHANGE_REVIEW_STEP_ID,
        minor.reduce((sum, change) => sum + (change.updates?.count ?? 0), 0),
      ),
    );
  }
  return keys;
}

export class ChangeReviewError extends Schema.TaggedError<ChangeReviewError>()(
  "ChangeReviewError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** What the model returns; the server validates it against the diff before building a review. */
export const ChangeReviewModelOutput = Schema.Struct({
  title: Schema.String,
  changes: Schema.Array(
    Schema.Struct({
      kind: ChangeReviewKind,
      secondaryKind: Schema.NullOr(Schema.Literals(["logic", "visual"])),
      title: Schema.String,
      why: Schema.String,
      details: Schema.Array(Schema.String),
      parts: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          before: Schema.String,
          after: Schema.String,
          example: Schema.NullOr(Schema.String),
          hunks: Schema.Array(Schema.String),
        }),
      ),
    }),
  ),
});
export type ChangeReviewModelOutput = typeof ChangeReviewModelOutput.Type;

const AgentText = (max: number) => Schema.String.check(Schema.isMaxLength(max));

/** One file a sub-change touched, with the new-file lines it changed when known. */
export const ChangeReviewAgentFile = Schema.Struct({
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  lines: Schema.optional(
    Schema.Array(Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt })).check(
      Schema.isMaxLength(50),
    ),
  ),
});
export type ChangeReviewAgentFile = typeof ChangeReviewAgentFile.Type;

export const ChangeReviewAgentPart = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  before: AgentText(2000),
  after: AgentText(2000),
  example: Schema.optional(AgentText(2000)),
  files: Schema.Array(ChangeReviewAgentFile).check(Schema.isMaxLength(50)),
  beforeScreenshot: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  afterScreenshot: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
});
export type ChangeReviewAgentPart = typeof ChangeReviewAgentPart.Type;

export const ChangeReviewAgentChange = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  kind: ChangeReviewKind,
  secondaryKind: Schema.optional(Schema.Literals(["logic", "visual"])),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  why: AgentText(1000),
  details: Schema.optional(Schema.Array(AgentText(500)).check(Schema.isMaxLength(5))),
  parts: Schema.Array(ChangeReviewAgentPart).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
});
export type ChangeReviewAgentChange = typeof ChangeReviewAgentChange.Type;

/** What the thread's agent saves after a turn: new changes, or replacements by `id`. */
export const ChangeReviewSaveInput = Schema.Struct({
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  changes: Schema.Array(ChangeReviewAgentChange).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
  ),
});
export type ChangeReviewSaveInput = typeof ChangeReviewSaveInput.Type;

export const ChangeReviewSaveResult = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      title: TrimmedNonEmptyString,
      status: Schema.Literals(["added", "updated"]),
    }),
  ),
  totalChanges: NonNegativeInt,
});
export type ChangeReviewSaveResult = typeof ChangeReviewSaveResult.Type;
