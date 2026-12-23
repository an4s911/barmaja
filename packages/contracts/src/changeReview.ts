import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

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

/** An area of a screenshot, in its pixels. */
export const ChangeReviewBox = Schema.Struct({
  x: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  y: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  width: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  height: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type ChangeReviewBox = typeof ChangeReviewBox.Type;

/** A screenshot an agent saved with its review, kept in the thread's attachments. */
export const ChangeReviewImage = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  alt: Schema.String,
  /** Pixel size, read when it was saved, so the marker and close-up can be laid out at once. */
  width: Schema.optionalKey(PositiveInt),
  height: Schema.optionalKey(PositiveInt),
  /** The changed area the review marks and zooms into. */
  box: Schema.optionalKey(ChangeReviewBox),
  /** Set when this is a screen recording, played with a player rather than shown as an image. */
  clip: Schema.optionalKey(Schema.Literal(true)),
});
export type ChangeReviewImage = typeof ChangeReviewImage.Type;

/** A page that links to a new page, or still links to a deleted one. */
export const ChangeReviewLink = Schema.Struct({
  /** A path, like /pricing. */
  page: Schema.String,
  /** Where on that page the link is, like "footer". */
  where: Schema.String,
  linkText: Schema.optionalKey(Schema.String),
  image: Schema.optionalKey(ChangeReviewImage),
  imageDark: Schema.optionalKey(ChangeReviewImage),
});
export type ChangeReviewLink = typeof ChangeReviewLink.Type;

export const ChangeReviewScreenChange = Schema.Literals(["added", "changed", "removed"]);
export type ChangeReviewScreenChange = typeof ChangeReviewScreenChange.Type;

export const ChangeReviewPart = Schema.Struct({
  title: TrimmedNonEmptyString,
  before: Schema.String,
  after: Schema.String,
  example: Schema.optionalKey(Schema.String),
  hunkIds: Schema.Array(TrimmedNonEmptyString),
  beforeImage: Schema.optionalKey(ChangeReviewImage),
  afterImage: Schema.optionalKey(ChangeReviewImage),
  /** The same screenshots in the project's dark theme, when it has one. */
  beforeImageDark: Schema.optionalKey(ChangeReviewImage),
  afterImageDark: Schema.optionalKey(ChangeReviewImage),
  /** The page shown in the screenshots' browser bar, like /pricing. */
  page: Schema.optionalKey(Schema.String),
  /** What changed on screen, like "3 cards". */
  label: Schema.optionalKey(Schema.String),
  change: Schema.optionalKey(ChangeReviewScreenChange),
  /** For a new page, the pages linking to it; for a deleted page, those still linking to it. */
  linkedFrom: Schema.optionalKey(Schema.Array(ChangeReviewLink)),
  /** For a deleted page, the path its old links now go to. */
  redirectsTo: Schema.optionalKey(Schema.String),
});
export type ChangeReviewPart = typeof ChangeReviewPart.Type;

/** A project-specific word in a change's title or why, and what it is. */
export const ChangeReviewTerm = Schema.Struct({
  term: TrimmedNonEmptyString,
  meaning: Schema.String,
});
export type ChangeReviewTerm = typeof ChangeReviewTerm.Type;

export const ChangeReviewChange = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ChangeReviewKind,
  /** A logic change that also shows on screen, or the reverse. */
  secondaryKind: Schema.optionalKey(Schema.Literals(["logic", "visual"])),
  title: TrimmedNonEmptyString,
  why: Schema.String,
  details: Schema.Array(Schema.String),
  terms: Schema.optionalKey(Schema.Array(ChangeReviewTerm)),
  parts: Schema.Array(ChangeReviewPart),
  /** Set once the agent has replaced this change after first saving it. */
  updates: Schema.optionalKey(Schema.Struct({ count: NonNegativeInt, lastAt: Schema.String })),
  /** A file's edits that no saved change describes, listed by the review itself. */
  undescribed: Schema.optionalKey(Schema.Boolean),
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
  /** The code changed after an agent last saved this review. */
  outdated: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReview = typeof ChangeReview.Type;

/** Barmaja: the commit a branch's review starts from, fixed on its agent's first save. */
export const ChangeReviewStart = Schema.Struct({
  commit: TrimmedNonEmptyString,
  subject: Schema.String,
});
export type ChangeReviewStart = typeof ChangeReviewStart.Type;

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
  /** The branch its changes are compared with; unset for the main branch's unpushed work and PRs. */
  baseRef: Schema.optionalKey(TrimmedNonEmptyString),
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
  /** Barmaja: how many reviewer comments its steps and their parts carry; unset for none. */
  comments: Schema.optionalKey(PositiveInt),
  approved: Schema.Boolean,
  /** Barmaja: rejected for its current diff; never set together with `approved`. */
  rejected: Schema.optionalKey(Schema.Boolean),
  /** Barmaja: the reviewer pressed Request changes; unset once approved or rejected. */
  changesRequested: Schema.optionalKey(Schema.Boolean),
  /** Barmaja: how many change requests its steps and their parts carry; unset for none. */
  requests: Schema.optionalKey(PositiveInt),
  /** Barmaja: some of its verdict, requests, comments or note were not sent to an agent yet. */
  unsentFeedback: Schema.optionalKey(Schema.Boolean),
  /** The thread whose agent last saved this source's review. */
  savedBy: Schema.optionalKey(ThreadId),
  outdated: Schema.optionalKey(Schema.Boolean),
  /** Barmaja: the commit its review starts from; its changes are compared with it. */
  start: Schema.optionalKey(ChangeReviewStart),
  /** Barmaja: `start` is no longer in the branch's history, so the default base is used. */
  startLost: Schema.optionalKey(Schema.Boolean),
  /** Barmaja: how many of its files the saved review does not describe yet; unset for none. */
  undescribed: Schema.optionalKey(PositiveInt),
});
export type ChangeReviewSource = typeof ChangeReviewSource.Type;

export const ChangeReviewProjectState = Schema.Struct({
  projectId: ProjectId,
  computedAt: Schema.String,
  sources: Schema.Array(ChangeReviewSource),
  /** Where requests go when no thread is open beside the review; null for none. */
  requestThreadId: Schema.NullOr(ThreadId),
  /** The project's sources could not be read, e.g. it is not a Git repository. */
  error: Schema.optionalKey(Schema.String),
});
export type ChangeReviewProjectState = typeof ChangeReviewProjectState.Type;

/** A reviewer's progress through one review; kept on the server so every device shares it. */
export const ChangeReviewProgress = Schema.Struct({
  viewed: Schema.Array(Schema.String),
  /** Change id, or `changeReviewPartKey` for one of its parts → the reviewer's comment. */
  comments: Schema.Record(Schema.String, Schema.String),
  /** Change id, or `changeReviewPartKey` for one of its parts → what the reviewer wants changed. */
  requests: Schema.Record(Schema.String, Schema.String),
  note: Schema.String,
  /** A change id, or `finish` for the summary page. */
  position: Schema.NullOr(Schema.String),
  /** When the reviewer pressed Request changes; null for not requested. */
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

export const ChangeReviewProgressInput = Schema.Struct({
  ...ChangeReviewSourceInput.fields,
  /** The review the progress belongs to; a newer review starts with its own. */
  diffHash: TrimmedNonEmptyString,
  progress: ChangeReviewProgress,
});
export type ChangeReviewProgressInput = typeof ChangeReviewProgressInput.Type;

/** Sets the source's verdict: approved, rejected (Barmaja), or neither when both are false. */
export const ChangeReviewApproveInput = Schema.Struct({
  ...ChangeReviewSourceInput.fields,
  approved: Schema.Boolean,
  rejected: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReviewApproveInput = typeof ChangeReviewApproveInput.Type;

/** Barmaja: one source's feedback as it went into a message to an agent. */
export const ChangeReviewSentFeedback = Schema.Struct({
  sourceKey: TrimmedNonEmptyString,
  /** The review the requests, comments and note belong to. */
  reviewDiffHash: TrimmedNonEmptyString,
  /** `approved:<diff hash>` or `rejected:<diff hash>`, when the verdict was in the message. */
  verdict: Schema.optionalKey(Schema.String),
  requests: Schema.Record(Schema.String, Schema.String),
  comments: Schema.Record(Schema.String, Schema.String),
  note: Schema.optionalKey(Schema.String),
});
export type ChangeReviewSentFeedback = typeof ChangeReviewSentFeedback.Type;

/** Barmaja: the message holding every source's unsent feedback, and what it holds. */
export const ChangeReviewFeedback = Schema.Struct({
  /** Empty when nothing is left to send. */
  text: Schema.String,
  sources: Schema.Array(ChangeReviewSentFeedback),
});
export type ChangeReviewFeedback = typeof ChangeReviewFeedback.Type;

export const ChangeReviewMarkFeedbackSentInput = Schema.Struct({
  projectId: ProjectId,
  sources: Schema.Array(ChangeReviewSentFeedback),
});
export type ChangeReviewMarkFeedbackSentInput = typeof ChangeReviewMarkFeedbackSentInput.Type;

export const ChangeReviewRequestThreadInput = Schema.Struct({
  projectId: ProjectId,
  /** Null clears it, so requests go to the thread that saved the review. */
  threadId: Schema.NullOr(ThreadId),
});
export type ChangeReviewRequestThreadInput = typeof ChangeReviewRequestThreadInput.Type;

export const ChangeReviewPullRequestInput = Schema.Struct({
  projectId: ProjectId,
  pullRequest: ChangeReviewPullRequestRef,
});
export type ChangeReviewPullRequestInput = typeof ChangeReviewPullRequestInput.Type;

export const changeReviewPullRequestKey = (pullRequest: ChangeReviewPullRequestRef) =>
  `pr:${pullRequest.host ?? ""}:${pullRequest.repository}#${pullRequest.number}`;

export const MINOR_CHANGE_REVIEW_STEP_ID = "minor";
export const UNDESCRIBED_CHANGE_REVIEW_STEP_ID = "undescribed";

/** How a review's changes become steps: main ones in order, then one step each for minor and undescribed. */
export function changeReviewStepGroups<Change extends ChangeReviewChange>(
  changes: ReadonlyArray<Change>,
) {
  const described = changes.filter((change) => change.undescribed !== true);
  return {
    main: described.filter((change) => change.kind !== "minor"),
    minor: described.filter((change) => change.kind === "minor"),
    undescribed: changes.filter((change) => change.undescribed === true),
  };
}

/** Barmaja: feedback on one row of a step (a part, or a minor or undescribed member) is kept under this key. */
export const changeReviewPartKey = (stepId: string, title: string) => `${stepId}::${title}`;

export function changeReviewPartOfKey(key: string) {
  const at = key.indexOf("::");
  return at < 0 ? null : { stepId: key.slice(0, at), title: key.slice(at + 2) };
}

/** Barmaja: each step's rows that take their own feedback, by title; a step of one row has none. */
export function changeReviewFeedbackRows(
  changes: ReadonlyArray<ChangeReviewChange>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const { main, minor, undescribed } = changeReviewStepGroups(changes);
  const rows = new Map<string, ReadonlyArray<string>>();
  const add = (stepId: string, titles: ReadonlyArray<string>) => {
    const unique = [...new Set(titles)];
    rows.set(stepId, unique.length > 1 ? unique : []);
  };
  for (const change of main)
    add(
      change.id,
      change.parts.map((part) => part.title),
    );
  if (minor.length > 0)
    add(
      MINOR_CHANGE_REVIEW_STEP_ID,
      minor.map((member) => member.title),
    );
  if (undescribed.length > 0) {
    add(
      UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
      undescribed.map((member) => member.parts[0]?.title ?? member.title),
    );
  }
  return rows;
}

/** Barmaja: whether a comment or request key names a step, or a row of one, that the review shows. */
export function isChangeReviewFeedbackKey(
  rows: ReadonlyMap<string, ReadonlyArray<string>>,
  key: string,
) {
  if (rows.has(key)) return true;
  const part = changeReviewPartOfKey(key);
  return part !== null && (rows.get(part.stepId)?.includes(part.title) ?? false);
}

const updateCount = (changes: ReadonlyArray<ChangeReviewChange>) =>
  changes.reduce((sum, change) => sum + (change.updates?.count ?? 0), 0);

/** What marks a step viewed; each update makes a new key, so an updated step is unviewed again. */
export const changeReviewViewKey = (id: string, updates: number) =>
  updates === 0 ? id : `${id}@${updates}`;

/** The view keys of a review's steps, in the order of changeReviewStepGroups. */
export function changeReviewStepKeys(changes: ReadonlyArray<ChangeReviewChange>): Array<string> {
  const { main, minor, undescribed } = changeReviewStepGroups(changes);
  const keys = main.map((change) => changeReviewViewKey(change.id, change.updates?.count ?? 0));
  if (minor.length > 0) {
    keys.push(changeReviewViewKey(MINOR_CHANGE_REVIEW_STEP_ID, updateCount(minor)));
  }
  if (undescribed.length > 0) keys.push(UNDESCRIBED_CHANGE_REVIEW_STEP_ID);
  return keys;
}

export class ChangeReviewError extends Schema.TaggedError<ChangeReviewError>()(
  "ChangeReviewError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * Hard caps well above the limits the save tool asks for (CHANGE_REVIEW_TEXT_LIMITS); the server
 * checks those itself so it can ask the agent to shorten named fields.
 */
const AgentText = (max: number) => Schema.String.check(Schema.isMaxLength(max));

/** Barmaja: what a reviewer reads at a glance; the save tool asks for these and rejects longer. */
export const CHANGE_REVIEW_TEXT_LIMITS = {
  title: 80,
  why: 140,
  before: 140,
  after: 140,
  example: 100,
  detail: 140,
  label: 30,
  where: 30,
  linkText: 60,
  term: 40,
  meaning: 140,
} as const;

export const ChangeReviewAgentLink = Schema.Struct({
  page: AgentText(400),
  where: AgentText(400),
  linkText: Schema.optional(AgentText(400)),
  screenshot: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  screenshotDark: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  box: Schema.optional(ChangeReviewBox),
});
export type ChangeReviewAgentLink = typeof ChangeReviewAgentLink.Type;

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

const AgentScreenshot = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));

export const ChangeReviewAgentPart = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(400)).annotate({
    description:
      'What this part changed, said as a change, like "«Checkout» is now a green «Pay now»"; never a topic like "Button markup".',
  }),
  before: AgentText(2000),
  after: AgentText(2000),
  example: Schema.optional(AgentText(2000)),
  files: Schema.Array(ChangeReviewAgentFile).check(Schema.isMaxLength(50)),
  page: Schema.optional(AgentText(400)),
  label: Schema.optional(AgentText(400)),
  change: Schema.optional(ChangeReviewScreenChange),
  beforeScreenshot: Schema.optional(AgentScreenshot),
  afterScreenshot: Schema.optional(AgentScreenshot),
  beforeScreenshotDark: Schema.optional(AgentScreenshot),
  afterScreenshotDark: Schema.optional(AgentScreenshot),
  beforeBox: Schema.optional(ChangeReviewBox),
  afterBox: Schema.optional(ChangeReviewBox),
  linkedFrom: Schema.optional(Schema.Array(ChangeReviewAgentLink).check(Schema.isMaxLength(6))),
  redirectsTo: Schema.optional(AgentText(400)),
});
export type ChangeReviewAgentPart = typeof ChangeReviewAgentPart.Type;

export const ChangeReviewAgentChange = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  kind: ChangeReviewKind,
  secondaryKind: Schema.optional(Schema.Literals(["logic", "visual"])),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(400)).annotate({
    description:
      'What is different now, ≤ 80 characters, like "Branch reviews now compare with the parent branch, not main"; never a heading like "Branch sources".',
  }),
  why: AgentText(2000),
  details: Schema.optional(Schema.Array(AgentText(1000)).check(Schema.isMaxLength(5))),
  terms: Schema.optional(
    Schema.Array(
      Schema.Struct({
        term: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
        meaning: AgentText(1000),
      }),
    ).check(Schema.isMaxLength(8)),
  ),
  parts: Schema.Array(ChangeReviewAgentPart).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
});
export type ChangeReviewAgentChange = typeof ChangeReviewAgentChange.Type;

const AgentSourceKey = TrimmedNonEmptyString.check(Schema.isMaxLength(512));

/** What an agent saves: new changes, or replacements by `id`, to its own source or a named one. */
export const ChangeReviewSaveInput = Schema.Struct({
  source: Schema.optional(AgentSourceKey),
  base: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  title: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(400)).annotate({
      description:
        'What the whole review changes, like "Cart takes coupons and checkout says «Pay now»"; never a branch name like "feat/cart vs main".',
    }),
  ),
  changes: Schema.Array(ChangeReviewAgentChange).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
  ),
});
export type ChangeReviewSaveInput = typeof ChangeReviewSaveInput.Type;

export const ChangeReviewSaveResult = Schema.Struct({
  source: TrimmedNonEmptyString,
  changes: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      title: TrimmedNonEmptyString,
      status: Schema.Literals(["added", "updated"]),
    }),
  ),
  totalChanges: NonNegativeInt,
  start: Schema.optionalKey(ChangeReviewStart),
  files: NonNegativeInt,
  undescribedFiles: NonNegativeInt,
});
export type ChangeReviewSaveResult = typeof ChangeReviewSaveResult.Type;

/** An agent sets which thread gets a project's change review requests when none is open. */
export const ChangeReviewSetRequestThreadToolInput = Schema.Struct({
  /** The project's id or name; leave it out for the calling thread's project. */
  project: Schema.optionalKey(TrimmedNonEmptyString),
  /** The thread; leave it out for the calling thread, or null to clear the setting. */
  thread: Schema.optionalKey(Schema.NullOr(ThreadId)),
});
export type ChangeReviewSetRequestThreadToolInput =
  typeof ChangeReviewSetRequestThreadToolInput.Type;

export const ChangeReviewSetRequestThreadToolResult = Schema.Struct({
  projectId: ProjectId,
  project: Schema.String,
  threadId: Schema.NullOr(ThreadId),
});
export type ChangeReviewSetRequestThreadToolResult =
  typeof ChangeReviewSetRequestThreadToolResult.Type;

/** An agent adds a pull request to its project's change review, or takes it out. */
export const ChangeReviewAddPullRequestToolInput = Schema.Struct({
  pullRequest: ChangeReviewPullRequestRef,
  remove: Schema.optionalKey(Schema.Boolean),
});
export type ChangeReviewAddPullRequestToolInput = typeof ChangeReviewAddPullRequestToolInput.Type;

export const ChangeReviewAddPullRequestToolResult = Schema.Struct({
  /** The pull request's source key, for t3_change_review_read and t3_change_review_save. */
  source: TrimmedNonEmptyString,
  inChangeReview: Schema.Boolean,
});
export type ChangeReviewAddPullRequestToolResult = typeof ChangeReviewAddPullRequestToolResult.Type;

export const ChangeReviewReadInput = Schema.Struct({
  source: Schema.optional(AgentSourceKey),
});
export type ChangeReviewReadInput = typeof ChangeReviewReadInput.Type;

/** One source's saved review and the edits it does not describe yet, for an agent to extend. */
export const ChangeReviewReadResult = Schema.Struct({
  approved: Schema.Boolean,
  rejected: Schema.Boolean,
  outdated: Schema.Boolean,
  source: Schema.Struct({
    key: TrimmedNonEmptyString,
    kind: ChangeReviewSourceKind,
    name: TrimmedNonEmptyString,
    branch: Schema.optionalKey(Schema.String),
    worktreePath: Schema.optionalKey(Schema.String),
    baseRef: Schema.optionalKey(Schema.String),
    start: Schema.optionalKey(ChangeReviewStart),
    startLost: Schema.optionalKey(Schema.Boolean),
    pullRequestUrl: Schema.optionalKey(Schema.String),
  }),
  title: Schema.NullOr(Schema.String),
  changes: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      kind: ChangeReviewKind,
      title: Schema.String,
      why: Schema.String,
      parts: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          before: Schema.String,
          after: Schema.String,
          files: Schema.Array(Schema.String),
          screenshots: Schema.Boolean,
        }),
      ),
    }),
  ),
  /** Edits no saved change describes, as diff hunks. */
  uncovered: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      status: Schema.String,
      hunks: Schema.Array(Schema.String),
    }),
  ),
  truncated: Schema.Boolean,
  /** The project's other sources, by key. */
  otherSources: Schema.Array(Schema.String),
});
export type ChangeReviewReadResult = typeof ChangeReviewReadResult.Type;
