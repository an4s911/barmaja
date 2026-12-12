import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Barmaja: a human review of what an agent changed in one thread, split into logical changes. */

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
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  /** Identifies the diff the review describes; a new diff gets a new review. */
  diffHash: TrimmedNonEmptyString,
  generatedAt: Schema.String,
  /**
   * `agent` was saved turn by turn by the thread's agent; `model` and `fallback` were generated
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

export const ChangeReviewGetInput = Schema.Struct({
  threadId: ThreadId,
  /** Write a review with the change review model when none is saved for this diff. */
  generate: Schema.optionalKey(Schema.Boolean),
  /** Write a new review with the change review model, replacing what is shown. */
  regenerate: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReviewGetInput = typeof ChangeReviewGetInput.Type;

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
