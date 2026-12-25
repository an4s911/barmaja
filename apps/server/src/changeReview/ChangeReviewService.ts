import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ChangeReview,
  type ChangeReviewApproveInput,
  type ChangeReviewBox,
  ChangeReviewError,
  type ChangeReviewFeedback,
  type ChangeReviewFile,
  type ChangeReviewLink,
  type ChangeReviewMarkFeedbackSentInput,
  type ChangeReviewProgressInput,
  type ChangeReviewProjectState,
  type ChangeReviewPullRequestInput,
  type ChangeReviewPullRequestRef,
  type ChangeReviewReadInput,
  type ChangeReviewRequestThreadInput,
  type ChangeReviewReadResult,
  type ChangeReviewSaveInput,
  type ChangeReviewSaveResult,
  type ChangeReviewSetRequestThreadToolInput,
  type ChangeReviewSetRequestThreadToolResult,
  type ChangeReviewSource,
  type ChangeReviewSourceInput,
  type ChangeReviewSourceState,
  EMPTY_CHANGE_REVIEW_PROGRESS,
  changeReviewPullRequestKey,
  changeReviewStepKeys,
  changeReviewFeedbackRows,
  isChangeReviewFeedbackKey,
} from "@t3tools/contracts/changeReview";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  applyAgentSave,
  currentMainReview,
  materializeAgentReview,
  notPathPages,
  overLimitFields,
  type ResolvedAgentChange,
  type SavedAgentPart,
  type SavedAgentReview,
} from "./agentReview.ts";
import { parseReviewDiff, reviewDiffMaterial } from "./changeReviewDiff.ts";
import {
  buildFeedbackMessage,
  type FeedbackSection,
  foldProgress,
  markSent,
  sentFeedbackOf,
  unsentFeedback,
  verdictOf,
  withSentTracked,
} from "./changeReviewFeedback.ts";
import {
  MAIN_SOURCE_KEY,
  branchSourceKey,
  commitSubject,
  type GitSourceDiff,
  readGitSources,
  remoteNames,
  resolveStart,
  sourceKeyForCheckout,
} from "./changeReviewSources.ts";
import * as ChangeReviewStore from "./changeReviewStore.ts";
import { ChangeReviewTurnEvents } from "./ChangeReviewTurnEvents.ts";

const MAX_PULL_REQUEST_DIFF_PAGES = 10;
const MAX_PROGRESS_ENTRIES = 10;
// Bounds the uncovered diff an agent reads in one call; it can read the files for the rest.
const MAX_READ_HUNK_CHARS = 60_000;

/** A source as last read, with its diff once it is known; a PR's diff loads when it is opened. */
interface SourceEntry {
  readonly main?: GitSourceDiff["main"];
  readonly key: string;
  readonly kind: ChangeReviewSource["kind"];
  readonly name: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  readonly baseRef?: string;
  readonly baseCommit?: string;
  readonly startApplied?: boolean;
  readonly startLost?: boolean;
  readonly cwd: string;
  readonly diffHash: string;
  readonly counts: {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
  };
  readonly uncommitted: boolean;
  readonly pullRequest?: NonNullable<ChangeReviewSource["pullRequest"]> & {
    readonly headBranch: string;
  };
  files: ReadonlyArray<ChangeReviewFile> | null;
  truncated: boolean;
}

interface ProjectCache {
  readonly root: string | null;
  readonly entries: ReadonlyArray<SourceEntry>;
  readonly error?: string;
  readonly computedAt: string;
}

/** Barmaja: a project's change review: its sources, their reviews, and the reviewer's progress. */
export class ChangeReviewService extends Context.Service<
  ChangeReviewService,
  {
    readonly projectState: (input: {
      readonly projectId: ProjectId;
    }) => Stream.Stream<ChangeReviewProjectState, ChangeReviewError>;
    readonly sourceState: (
      input: ChangeReviewSourceInput,
    ) => Stream.Stream<ChangeReviewSourceState, ChangeReviewError>;
    readonly refresh: (input: { readonly projectId: ProjectId }) => Effect.Effect<void>;
    readonly updateProgress: (
      input: ChangeReviewProgressInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    readonly approve: (input: ChangeReviewApproveInput) => Effect.Effect<void, ChangeReviewError>;
    /** Barmaja: one message with every source's feedback not sent yet; empty text for none. */
    readonly prepareFeedback: (input: {
      readonly projectId: ProjectId;
    }) => Effect.Effect<ChangeReviewFeedback, ChangeReviewError>;
    /** Records what a message that an agent's thread accepted held, so it is not sent again. */
    readonly markFeedbackSent: (
      input: ChangeReviewMarkFeedbackSentInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    /** Where requests go when no thread is open beside the review; null clears it. */
    readonly setRequestThread: (
      input: ChangeReviewRequestThreadInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    readonly addPullRequest: (
      input: ChangeReviewPullRequestInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    readonly removePullRequest: (
      input: ChangeReviewPullRequestInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    /** A thread's agent adds or replaces changes in its own source's review, or a named one's. */
    readonly save: (input: {
      readonly threadId: ThreadId;
      readonly review: ChangeReviewSaveInput;
    }) => Effect.Effect<ChangeReviewSaveResult, ChangeReviewError>;
    /** An agent names the thread for a project's requests: by default its own, in its own project. */
    readonly setRequestThreadFor: (input: {
      readonly threadId: ThreadId;
      readonly input: ChangeReviewSetRequestThreadToolInput;
    }) => Effect.Effect<ChangeReviewSetRequestThreadToolResult, ChangeReviewError>;
    /** A source's saved review and the edits it does not describe, for an agent to extend. */
    readonly read: (input: {
      readonly threadId: ThreadId;
      readonly input: ChangeReviewReadInput;
    }) => Effect.Effect<ChangeReviewReadResult, ChangeReviewError>;
  }
>()("t3/changeReview/ChangeReviewService") {}

const failure = (message: string, cause?: unknown) =>
  new ChangeReviewError({ message, ...(cause === undefined ? {} : { cause }) });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const turnEvents = yield* ChangeReviewTurnEvents;
  const scope = yield* Effect.scope;
  const storeDir = path.join(path.dirname(config.attachmentsDir), "change-reviews");
  const storeContext = yield* Effect.context<FileSystem.FileSystem | Path.Path | Digest.Digest>();
  // Every read-change-write of a project's file runs alone, so no update is lost.
  const storeLock = yield* Semaphore.make(1);
  const computeLock = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<ProjectId>();
  const caches = new Map<ProjectId, ProjectCache>();
  const watchers = new Map<ProjectId, number>();
  const recomputes = new Map<ProjectId, { dirty: boolean }>();

  const readStored = (projectId: ProjectId) =>
    ChangeReviewStore.readStored(storeDir, projectId).pipe(Effect.provideContext(storeContext));
  const updateStored = <E>(
    projectId: ProjectId,
    change: (
      stored: ChangeReviewStore.StoredProject,
    ) => Effect.Effect<ChangeReviewStore.StoredProject, E>,
  ) =>
    storeLock.withPermits(1)(
      readStored(projectId).pipe(
        Effect.flatMap(change),
        Effect.tap((stored) =>
          ChangeReviewStore.writeStored(storeDir, projectId, stored).pipe(
            Effect.provideContext(storeContext),
          ),
        ),
      ),
    );
  const storedSource = (stored: ChangeReviewStore.StoredProject, key: string) =>
    stored.sources[key] ?? ChangeReviewStore.EMPTY_STORED_SOURCE;
  const withSource = (
    stored: ChangeReviewStore.StoredProject,
    key: string,
    change: (source: ChangeReviewStore.StoredSource) => ChangeReviewStore.StoredSource,
  ): ChangeReviewStore.StoredProject => ({
    ...stored,
    sources: { ...stored.sources, [key]: change(withSentTracked(storedSource(stored, key))) },
  });

  const hashDiff = (diff: string) =>
    digest
      .digestHex(Digest.sha256, new TextEncoder().encode(reviewDiffMaterial({ diff })))
      .pipe(Effect.map((hash) => hash.slice(0, 24)));

  const projectRoot = (projectId: ProjectId) =>
    projects.get(projectId).pipe(
      Effect.option,
      Effect.map((project) =>
        Option.flatten(project).pipe(
          Option.map((value) => value.workspaceRoot),
          Option.getOrNull,
        ),
      ),
    );

  const gitEntry = (source: GitSourceDiff, diffHash: string): SourceEntry => ({
    key: source.key,
    kind: source.kind,
    main: source.main,
    name: source.name,
    ...(source.branch === undefined ? {} : { branch: source.branch }),
    ...(source.worktreePath === undefined ? {} : { worktreePath: source.worktreePath }),
    ...(source.baseRef === undefined ? {} : { baseRef: source.baseRef }),
    ...(source.baseCommit === undefined ? {} : { baseCommit: source.baseCommit }),
    ...(source.startApplied ? { startApplied: true } : {}),
    ...(source.startLost ? { startLost: true } : {}),
    cwd: source.cwd,
    diffHash,
    counts: {
      files: source.files.length,
      additions: source.files.reduce((sum, file) => sum + file.additions, 0),
      deletions: source.files.reduce((sum, file) => sum + file.deletions, 0),
    },
    uncommitted: source.uncommitted,
    files: source.files,
    truncated: source.truncated,
  });

  /** Reads the project's sources from Git and its forge; merged or closed PRs leave the list. */
  const compute = Effect.fn("ChangeReviewService.compute")(function* (projectId: ProjectId) {
    const computedAt = DateTime.formatIso(yield* DateTime.now);
    const root = yield* projectRoot(projectId);
    if (root === null) {
      return {
        root,
        entries: [],
        computedAt,
        error: "This project's folder could not be found.",
      } satisfies ProjectCache;
    }
    const stored = yield* readStored(projectId);
    const starts = new Map(
      Object.entries(stored.sources).flatMap(([key, source]) =>
        source.start === undefined ? [] : [[key, source.start.commit] as const],
      ),
    );
    const gitSources = yield* readGitSources(
      git,
      root,
      starts,
      storedSource(stored, MAIN_SOURCE_KEY).agent,
    );
    const entries: Array<SourceEntry> = [];
    for (const source of gitSources) entries.push(gitEntry(source, yield* hashDiff(source.diff)));

    const previous = caches.get(projectId);
    const closed: Array<ChangeReviewPullRequestRef> = [];
    for (const added of stored.pullRequests) {
      const summary = yield* pullRequests
        .summary({
          projectId,
          repository: added.repository,
          number: added.number,
          ...(added.host === undefined ? {} : { host: added.host }),
        })
        .pipe(Effect.option);
      if (Option.isNone(summary)) continue;
      if (summary.value.state !== "open") {
        closed.push(added);
        continue;
      }
      const key = changeReviewPullRequestKey(added);
      const diffHash = summary.value.headSha ?? summary.value.updatedAt;
      const known = previous?.entries.find((entry) => entry.key === key);
      const sameHead = known?.diffHash === diffHash;
      entries.push({
        key,
        kind: "pull-request",
        name: summary.value.title,
        cwd: root,
        diffHash,
        counts: {
          files: summary.value.changedFiles ?? 0,
          additions: summary.value.additions ?? 0,
          deletions: summary.value.deletions ?? 0,
        },
        uncommitted: false,
        pullRequest: {
          repository: added.repository,
          number: added.number,
          ...(added.host === undefined ? {} : { host: added.host }),
          title: summary.value.title,
          url: summary.value.url,
          headBranch: summary.value.headBranch,
        },
        // The diff is read again only when the PR's head moved.
        files: sameHead && known !== undefined ? known.files : null,
        truncated: sameHead && known !== undefined ? known.truncated : false,
      });
    }
    if (closed.length > 0) {
      const gone = new Set(closed.map(changeReviewPullRequestKey));
      yield* updateStored(projectId, (current) =>
        Effect.succeed({
          ...current,
          pullRequests: current.pullRequests.filter(
            (entry) => !gone.has(changeReviewPullRequestKey(entry)),
          ),
        }),
      ).pipe(Effect.ignore);
    }
    return { root, entries, computedAt } satisfies ProjectCache;
  });

  const refreshSources = (projectId: ProjectId) =>
    computeLock.withPermits(1)(
      compute(projectId).pipe(
        Effect.tap((cache) => Effect.sync(() => caches.set(projectId, cache))),
        Effect.tap(() => PubSub.publish(changes, projectId)),
      ),
    );

  const computeAndPublish = (projectId: ProjectId) =>
    refreshSources(projectId).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning("Change review sources could not be read", { projectId, cause }),
      ),
    );

  /** Reads the project's sources again in the background; overlapping requests run once more. */
  const invalidate = (projectId: ProjectId): Effect.Effect<void> =>
    Effect.suspend(() => {
      const running = recomputes.get(projectId);
      if (running !== undefined) {
        running.dirty = true;
        return Effect.void;
      }
      const state = { dirty: false };
      recomputes.set(projectId, state);
      const loop: Effect.Effect<void> = computeAndPublish(projectId).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (!state.dirty) return Effect.void;
            state.dirty = false;
            return loop;
          }),
        ),
      );
      return loop.pipe(
        Effect.ensuring(Effect.sync(() => recomputes.delete(projectId))),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

  // A turn ending may have committed or edited files; only projects someone is watching re-read.
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const listener = (projectId: ProjectId) => {
    if (caches.has(projectId)) runFork(invalidate(projectId));
  };
  turnEvents.listeners.add(listener);
  yield* Effect.addFinalizer(() => Effect.sync(() => turnEvents.listeners.delete(listener)));

  const ensureCache = Effect.fn("ChangeReviewService.ensureCache")(function* (
    projectId: ProjectId,
  ) {
    const cached = caches.get(projectId);
    if (cached !== undefined) return cached;
    yield* computeAndPublish(projectId);
    return (
      caches.get(projectId) ?? ({ root: null, entries: [], computedAt: "" } satisfies ProjectCache)
    );
  });

  /** The PR's diff, read page by page from its forge. */
  const loadPullRequestFiles = Effect.fn("ChangeReviewService.loadPullRequestFiles")(function* (
    projectId: ProjectId,
    entry: SourceEntry,
  ) {
    if (entry.files !== null || entry.pullRequest === undefined) return;
    const pullRequest = entry.pullRequest;
    let patch = "";
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PULL_REQUEST_DIFF_PAGES; page += 1) {
      const result = yield* pullRequests
        .diff({
          projectId,
          repository: pullRequest.repository,
          number: pullRequest.number,
          ...(pullRequest.host === undefined ? {} : { host: pullRequest.host }),
          ...(cursor === undefined ? {} : { cursor }),
        })
        .pipe(
          Effect.mapError((cause) => failure("The pull request's diff could not be read.", cause)),
        );
      patch +=
        result.patch.length === 0 || result.patch.endsWith("\n")
          ? result.patch
          : `${result.patch}\n`;
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }
    const parsed = parseReviewDiff({ diff: patch });
    entry.files = parsed.files;
    entry.truncated = parsed.truncated;
  });

  /** Comments or requests the review shows, on its steps and their parts. */
  const feedbackCount = (
    rows: ReturnType<typeof changeReviewFeedbackRows>,
    texts: Readonly<Record<string, string>>,
  ) =>
    Object.entries(texts).filter(
      ([key, text]) => isChangeReviewFeedbackKey(rows, key) && text.trim().length > 0,
    ).length;

  /** The review shown for a source: the newer of the agents' saved one and the generated one. */
  const deriveReview = (
    projectId: ProjectId,
    entry: SourceEntry,
    stored: ChangeReviewStore.StoredProject,
  ) => {
    const own = storedSource(stored, entry.key);
    // A PR of a local branch reuses what its agents saved there.
    const agent: SavedAgentReview | null =
      (entry.main ? currentMainReview(own.agent, entry.main) : own.agent) ??
      (entry.pullRequest === undefined
        ? null
        : storedSource(stored, branchSourceKey(entry.pullRequest.headBranch)).agent);
    const generated =
      entry.main && own.generated?.diffHash !== entry.diffHash ? null : own.generated;
    const files = entry.files ?? [];
    const base = {
      projectId,
      sourceKey: entry.key,
      files,
      ...(entry.truncated ? { truncated: true } : {}),
    };
    const shownAgent =
      agent !== null && entry.files !== null ? materializeAgentReview(agent, entry.files) : null;
    let review: ChangeReview;
    if (
      agent !== null &&
      shownAgent !== null &&
      (generated === null || agent.updatedAt >= generated.generatedAt)
    ) {
      review = {
        ...base,
        // Stable for the saved review, so progress carries over between the agents' turns.
        diffHash: `agent-${agent.progressKey ?? agent.createdAt}`,
        generatedAt: agent.updatedAt,
        source: "agent",
        title: agent.title ?? entry.name,
        changes: shownAgent.changes,
        ...(own.agent !== null &&
        own.savedDiffHash !== undefined &&
        own.savedDiffHash !== entry.diffHash
          ? { outdated: true }
          : {}),
      };
    } else if (generated !== null) {
      review = generated.diffHash === entry.diffHash ? generated : { ...generated, outdated: true };
    } else {
      review = {
        ...base,
        diffHash: entry.diffHash,
        generatedAt: "",
        source: "none",
        title: entry.name,
        changes: [],
      };
    }
    const rows = changeReviewFeedbackRows(review.changes);
    const progress = foldProgress(
      rows,
      own.progress[review.diffHash] ?? EMPTY_CHANGE_REVIEW_PROGRESS,
    );
    const steps = changeReviewStepKeys(review.changes);
    const comments = feedbackCount(rows, progress.comments);
    const requests = feedbackCount(rows, progress.requests);
    const verdict = verdictOf(own, entry.diffHash);
    const unsent = unsentFeedback({
      sourceKey: entry.key,
      diffHash: entry.diffHash,
      review,
      progress,
      verdict,
      sent: sentFeedbackOf(own),
    });
    const source: ChangeReviewSource = {
      key: entry.key,
      kind: entry.kind,
      name: entry.name,
      ...(entry.branch === undefined ? {} : { branch: entry.branch }),
      ...(entry.worktreePath === undefined ? {} : { worktreePath: entry.worktreePath }),
      ...(entry.baseRef === undefined ? {} : { baseRef: entry.baseRef }),
      ...(entry.pullRequest === undefined
        ? {}
        : {
            pullRequest: {
              repository: entry.pullRequest.repository,
              number: entry.pullRequest.number,
              ...(entry.pullRequest.host === undefined ? {} : { host: entry.pullRequest.host }),
              title: entry.pullRequest.title,
              url: entry.pullRequest.url,
            },
          }),
      ...entry.counts,
      uncommitted: entry.uncommitted,
      review: review.source === "agent" ? "agent" : review.source === "none" ? "none" : "generated",
      steps: steps.length,
      unviewed: steps.filter((key) => !progress.viewed.includes(key)).length,
      ...(comments > 0 ? { comments } : {}),
      approved: verdict === "approved",
      ...(verdict === "rejected" ? { rejected: true } : {}),
      ...(verdict === null && progress.requestedAt !== null ? { changesRequested: true } : {}),
      ...(requests > 0 ? { requests } : {}),
      ...(unsent === null ? {} : { unsentFeedback: true }),
      ...(agent?.savedBy === undefined ? {} : { savedBy: agent.savedBy }),
      ...(review.outdated ? { outdated: true } : {}),
      ...(own.start !== undefined && (entry.startApplied || entry.startLost)
        ? { start: own.start }
        : {}),
      ...(entry.startLost ? { startLost: true } : {}),
      ...(review.source === "agent" && shownAgent !== null && shownAgent.uncovered.length > 0
        ? { undescribed: shownAgent.uncovered.length }
        : {}),
    };
    // Hunk ids of a model-written review belong to the diff it read, so all of a newer diff is new.
    const uncovered =
      review.source === "agent" && shownAgent !== null
        ? shownAgent.uncovered
        : review.source === "none" || review.outdated
          ? files
          : [];
    return { review, progress, source, uncovered, verdict, unsent, rows };
  };

  const currentProjectState = Effect.fn("ChangeReviewService.currentProjectState")(function* (
    projectId: ProjectId,
  ) {
    const cache = yield* ensureCache(projectId);
    const stored = yield* readStored(projectId);
    return {
      projectId,
      computedAt: cache.computedAt,
      sources: cache.entries.map((entry) => deriveReview(projectId, entry, stored).source),
      requestThreadId: stored.requestThreadId ?? null,
      ...(cache.error === undefined ? {} : { error: cache.error }),
    } satisfies ChangeReviewProjectState;
  });

  const currentSourceState = Effect.fn("ChangeReviewService.currentSourceState")(function* (
    projectId: ProjectId,
    sourceKey: string,
  ) {
    const cache = yield* ensureCache(projectId);
    const entry = cache.entries.find((candidate) => candidate.key === sourceKey);
    if (entry === undefined) {
      return {
        projectId,
        sourceKey,
        source: null,
        review: null,
        progress: EMPTY_CHANGE_REVIEW_PROGRESS,
      } satisfies ChangeReviewSourceState;
    }
    const loadError = yield* loadPullRequestFiles(projectId, entry).pipe(
      Effect.as(undefined),
      Effect.catch((cause) => Effect.succeed(cause.message)),
    );
    const derived = deriveReview(projectId, entry, yield* readStored(projectId));
    return {
      projectId,
      sourceKey,
      source: derived.source,
      review: entry.files === null ? null : derived.review,
      progress: derived.progress,
      ...(loadError === undefined ? {} : { error: loadError }),
    } satisfies ChangeReviewSourceState;
  });

  /** Streams a project's state while anyone watches; the last watcher leaving drops the cache. */
  const watch = <A>(projectId: ProjectId, current: Effect.Effect<A, ChangeReviewError>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => watchers.set(projectId, (watchers.get(projectId) ?? 0) + 1)),
          () =>
            Effect.sync(() => {
              const left = (watchers.get(projectId) ?? 1) - 1;
              if (left > 0) {
                watchers.set(projectId, left);
                return;
              }
              watchers.delete(projectId);
              caches.delete(projectId);
            }),
        );
        // Subscribe before reading so no change is lost.
        const subscription = yield* PubSub.subscribe(changes);
        const initial = yield* current;
        return Stream.concat(
          Stream.make(initial),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === projectId),
            Stream.mapEffect(() => current),
          ),
        );
      }),
    ).pipe(
      // Every project change wakes every watcher; only states that differ go over the wire.
      Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
      Stream.scoped,
    );

  const projectState: ChangeReviewService["Service"]["projectState"] = ({ projectId }) =>
    watch(projectId, currentProjectState(projectId));

  const sourceState: ChangeReviewService["Service"]["sourceState"] = ({ projectId, sourceKey }) =>
    watch(projectId, currentSourceState(projectId, sourceKey));

  const refresh: ChangeReviewService["Service"]["refresh"] = ({ projectId }) =>
    invalidate(projectId);

  const updateProgress: ChangeReviewService["Service"]["updateProgress"] = Effect.fn(
    "ChangeReviewService.updateProgress",
  )(function* ({ projectId, sourceKey, diffHash, progress }) {
    yield* updateStored(projectId, (stored) =>
      Effect.succeed(
        withSource(stored, sourceKey, (source) => {
          const kept = Object.entries(source.progress)
            .filter(([key]) => key !== diffHash)
            .slice(-(MAX_PROGRESS_ENTRIES - 1));
          return { ...source, progress: Object.fromEntries([...kept, [diffHash, progress]]) };
        }),
      ),
    ).pipe(Effect.mapError((cause) => failure("Your progress could not be saved.", cause)));
    yield* PubSub.publish(changes, projectId);
  });

  const approve: ChangeReviewService["Service"]["approve"] = Effect.fn(
    "ChangeReviewService.approve",
  )(function* ({ projectId, sourceKey, approved, rejected = false }) {
    const cache = yield* ensureCache(projectId);
    const entry = cache.entries.find((candidate) => candidate.key === sourceKey);
    if (entry === undefined) return yield* failure("These changes are no longer in the project.");
    yield* updateStored(projectId, (stored) =>
      Effect.succeed(
        withSource(stored, sourceKey, (source) => ({
          ...source,
          approvedDiffHash: approved ? entry.diffHash : null,
          rejectedDiffHash: rejected && !approved ? entry.diffHash : null,
          // A verdict replaces Request changes.
          progress:
            approved || rejected
              ? Object.fromEntries(
                  Object.entries(source.progress).map(([hash, progress]) => [
                    hash,
                    { ...progress, requestedAt: null },
                  ]),
                )
              : source.progress,
        })),
      ),
    ).pipe(Effect.mapError((cause) => failure("The approval could not be saved.", cause)));
    yield* PubSub.publish(changes, projectId);
  });

  const prepareFeedback: ChangeReviewService["Service"]["prepareFeedback"] = Effect.fn(
    "ChangeReviewService.prepareFeedback",
  )(function* ({ projectId }) {
    // Fresh diffs, so an approval of code that changed since is not sent.
    const cache = yield* refreshSources(projectId);
    const stored = yield* readStored(projectId);
    const sections: Array<FeedbackSection> = [];
    for (const entry of cache.entries) {
      if (stored.sources[entry.key] === undefined) continue;
      yield* loadPullRequestFiles(projectId, entry).pipe(Effect.ignore);
      const derived = deriveReview(projectId, entry, stored);
      if (derived.unsent === null) continue;
      sections.push({
        source: derived.source,
        review: derived.review,
        verdict: derived.verdict,
        unsent: derived.unsent,
      });
    }
    const remotes =
      cache.root === null || sections.length === 0 ? [] : yield* remoteNames(git, cache.root);
    return {
      text: buildFeedbackMessage(sections, remotes),
      sources: sections.map((section) => section.unsent),
    };
  });

  const markFeedbackSent: ChangeReviewService["Service"]["markFeedbackSent"] = Effect.fn(
    "ChangeReviewService.markFeedbackSent",
  )(function* ({ projectId, sources }) {
    const cache = yield* ensureCache(projectId);
    yield* updateStored(projectId, (stored) =>
      Effect.succeed(
        sources.reduce((current, item) => {
          const entry = cache.entries.find((candidate) => candidate.key === item.sourceKey);
          const derived = entry === undefined ? null : deriveReview(projectId, entry, stored);
          const rows = derived?.review.diffHash === item.reviewDiffHash ? derived.rows : undefined;
          return withSource(current, item.sourceKey, (source) => markSent(source, item, rows));
        }, stored),
      ),
    ).pipe(Effect.mapError((cause) => failure("The sent feedback could not be recorded.", cause)));
    yield* PubSub.publish(changes, projectId);
  });

  const setRequestThread: ChangeReviewService["Service"]["setRequestThread"] = Effect.fn(
    "ChangeReviewService.setRequestThread",
  )(function* ({ projectId, threadId }) {
    if (threadId !== null) {
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => failure("This thread could not be found.", cause)));
      if (shell === null) return yield* failure("This thread could not be found.");
    }
    yield* updateStored(projectId, (stored) => {
      const { requestThreadId: _previous, ...rest } = stored;
      return Effect.succeed(threadId === null ? rest : { ...rest, requestThreadId: threadId });
    }).pipe(Effect.mapError((cause) => failure("The setting could not be saved.", cause)));
    yield* PubSub.publish(changes, projectId);
  });

  const setRequestThreadFor: ChangeReviewService["Service"]["setRequestThreadFor"] = Effect.fn(
    "ChangeReviewService.setRequestThreadFor",
  )(function* ({ threadId, input }) {
    const known = yield* projects
      .listShells()
      .pipe(Effect.mapError((cause) => failure("The projects could not be read.", cause)));
    let projectId: ProjectId;
    if (input.project === undefined) {
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => failure("This thread could not be found.", cause)));
      if (shell === null) return yield* failure("This thread could not be found.");
      projectId = shell.projectId;
    } else {
      const wanted = input.project.trim().toLowerCase();
      const byId = known.find((project) => project.id === input.project);
      const byName = known.filter((project) => project.title.toLowerCase() === wanted);
      const match = byId ?? (byName.length === 1 ? byName[0] : undefined);
      if (match === undefined) {
        const names = known.map((project) => project.title).join(", ");
        return yield* failure(
          byName.length > 1
            ? `More than one project is named "${input.project}". Give its id.`
            : `No project "${input.project}". Projects: ${names}.`,
        );
      }
      projectId = match.id;
    }
    const target = input.thread === undefined ? threadId : input.thread;
    yield* setRequestThread({ projectId, threadId: target });
    return {
      projectId,
      project: known.find((project) => project.id === projectId)?.title ?? projectId,
      threadId: target,
    };
  });

  const addPullRequest: ChangeReviewService["Service"]["addPullRequest"] = Effect.fn(
    "ChangeReviewService.addPullRequest",
  )(function* ({ projectId, pullRequest }) {
    const key = changeReviewPullRequestKey(pullRequest);
    const addedAt = DateTime.formatIso(yield* DateTime.now);
    yield* updateStored(projectId, (stored) =>
      Effect.succeed(
        stored.pullRequests.some((entry) => changeReviewPullRequestKey(entry) === key)
          ? stored
          : { ...stored, pullRequests: [...stored.pullRequests, { ...pullRequest, addedAt }] },
      ),
    ).pipe(Effect.mapError((cause) => failure("The pull request could not be added.", cause)));
    yield* invalidate(projectId);
  });

  const removePullRequest: ChangeReviewService["Service"]["removePullRequest"] = Effect.fn(
    "ChangeReviewService.removePullRequest",
  )(function* ({ projectId, pullRequest }) {
    const key = changeReviewPullRequestKey(pullRequest);
    yield* updateStored(projectId, (stored) =>
      Effect.succeed({
        ...stored,
        pullRequests: stored.pullRequests.filter(
          (entry) => changeReviewPullRequestKey(entry) !== key,
        ),
      }),
    ).pipe(Effect.mapError((cause) => failure("The pull request could not be removed.", cause)));
    yield* invalidate(projectId);
  });

  const copyScreenshot = (input: Parameters<typeof ChangeReviewStore.copyScreenshot>[0]) =>
    ChangeReviewStore.copyScreenshot(input).pipe(Effect.provideContext(storeContext));

  /** The thread's own checkout: its worktree when that still exists, else the project folder. */
  const threadCheckout = Effect.fn("ChangeReviewService.threadCheckout")(function* (
    threadId: ThreadId,
  ) {
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => failure("This thread could not be found.", cause)));
    if (shell === null) return yield* failure("This thread could not be found.");
    const root = yield* projectRoot(shell.projectId);
    if (root === null) return yield* failure("This thread's project folder could not be found.");
    const worktreeExists =
      shell.worktreePath !== null &&
      (yield* fileSystem.exists(shell.worktreePath).pipe(Effect.orElseSucceed(() => false)));
    const cwd = worktreeExists && shell.worktreePath !== null ? shell.worktreePath : root;
    return { projectId: shell.projectId, root, cwd };
  });

  /** A source the agent named, which must be in the project's list. */
  const namedEntry = Effect.fn("ChangeReviewService.namedEntry")(function* (
    cache: ProjectCache,
    key: string,
  ) {
    const entry = cache.entries.find((candidate) => candidate.key === key);
    if (entry !== undefined) return entry;
    const known = cache.entries.map((candidate) => candidate.key).join(", ");
    return yield* failure(
      `This project's change review has no source "${key}".${known ? ` Its sources: ${known}.` : ""}`,
    );
  });

  /**
   * Barmaja: the start a save gives a branch's review: the `base` it names, else the one saved
   * before, else where the branch left its base now. Null keeps the saved one.
   */
  const chooseStart = Effect.fn("ChangeReviewService.chooseStart")(function* (
    projectId: ProjectId,
    sourceKey: string,
    base: string | undefined,
  ) {
    const entry = (yield* refreshSources(projectId)).entries.find(
      (candidate) => candidate.key === sourceKey,
    );
    const saved = storedSource(yield* readStored(projectId), sourceKey).start;
    if (entry === undefined || entry.kind !== "branch") {
      if (base === undefined) return null;
      return yield* failure(
        "Nothing was saved. `base` only applies to a branch or worktree with changes.",
      );
    }
    const head = entry.worktreePath === undefined ? (entry.branch ?? "HEAD") : "HEAD";
    let commit: string | undefined;
    if (base !== undefined) {
      const resolved = yield* resolveStart(git, entry.cwd, head, base);
      if (!resolved.ok) return yield* failure(`Nothing was saved. ${resolved.error}`);
      commit = resolved.commit;
    } else if (entry.startLost && saved !== undefined) {
      return yield* failure(
        `Nothing was saved. This review starts at ${saved.commit.slice(0, 10)} («${saved.subject}»), which is no longer in the branch's history, maybe after a rebase. Save again with \`base\` set to the branch or commit it starts from now.`,
      );
    } else if (saved === undefined && entry.baseCommit !== undefined) {
      const resolved = yield* resolveStart(git, entry.cwd, head, entry.baseCommit);
      if (resolved.ok) commit = resolved.commit;
    }
    if (commit === undefined || commit === saved?.commit) return null;
    return { commit, subject: yield* commitSubject(git, entry.cwd, commit) };
  });

  const save: ChangeReviewService["Service"]["save"] = Effect.fn("ChangeReviewService.save")(
    function* (input) {
      yield* Effect.annotateCurrentSpan({ "change_review.thread_id": input.threadId });
      const over = overLimitFields(input.review);
      if (over.length > 0) {
        return yield* failure(
          `Nothing was saved. Shorten these and save again: ${over.join("; ")}.`,
        );
      }
      const notPaths = notPathPages(input.review);
      if (notPaths.length > 0) {
        return yield* failure(
          `Nothing was saved. Give these as a path only, like /pricing, without the domain: ${notPaths.join("; ")}.`,
        );
      }
      const checkout = yield* threadCheckout(input.threadId);
      const projectId = checkout.projectId;
      const target =
        input.review.source === undefined
          ? null
          : yield* namedEntry(yield* ensureCache(projectId), input.review.source);
      const sourceKey =
        target?.key ?? (yield* sourceKeyForCheckout(git, checkout.root, checkout.cwd));
      // Files are named from the saved source's checkout; screenshots from where the agent works.
      const filesRoot = target?.cwd ?? checkout.cwd;

      const shot = (file: string | undefined, alt: string, box: ChangeReviewBox | undefined) =>
        file === undefined
          ? Effect.undefined
          : copyScreenshot({
              attachmentsDir: config.attachmentsDir,
              threadId: input.threadId,
              cwd: checkout.cwd,
              file,
              alt,
              box,
            });
      const resolved: Array<ResolvedAgentChange> = [];
      for (const change of input.review.changes) {
        const parts: Array<SavedAgentPart> = [];
        for (const part of change.parts) {
          const title = part.title.trim();
          const beforeImage = yield* shot(
            part.beforeScreenshot,
            `Before: ${title}`,
            part.beforeBox,
          );
          const afterImage = yield* shot(part.afterScreenshot, `After: ${title}`, part.afterBox);
          const beforeImageDark = yield* shot(
            part.beforeScreenshotDark,
            `Before, dark theme: ${title}`,
            part.beforeBox,
          );
          const afterImageDark = yield* shot(
            part.afterScreenshotDark,
            `After, dark theme: ${title}`,
            part.afterBox,
          );
          const linkedFrom: Array<ChangeReviewLink> = [];
          for (const link of part.linkedFrom ?? []) {
            const where = link.where.trim();
            const image = yield* shot(link.screenshot, `Link on ${link.page.trim()}`, link.box);
            const imageDark = yield* shot(
              link.screenshotDark,
              `Link on ${link.page.trim()}, dark theme`,
              link.box,
            );
            linkedFrom.push({
              page: link.page.trim(),
              where,
              ...(link.linkText?.trim() ? { linkText: link.linkText.trim() } : {}),
              ...(image === undefined ? {} : { image }),
              ...(imageDark === undefined ? {} : { imageDark }),
            });
          }
          parts.push({
            title,
            before: part.before.trim(),
            after: part.after.trim(),
            ...(part.example?.trim() ? { example: part.example.trim() } : {}),
            files: part.files.map((file) => ({
              ...file,
              path: path.isAbsolute(file.path) ? path.relative(filesRoot, file.path) : file.path,
            })),
            ...(beforeImage === undefined ? {} : { beforeImage }),
            ...(afterImage === undefined ? {} : { afterImage }),
            ...(beforeImageDark === undefined ? {} : { beforeImageDark }),
            ...(afterImageDark === undefined ? {} : { afterImageDark }),
            ...(part.page?.trim() ? { page: part.page.trim() } : {}),
            ...(part.label?.trim() ? { label: part.label.trim() } : {}),
            ...(part.change === undefined ? {} : { change: part.change }),
            ...(part.linkedFrom === undefined ? {} : { linkedFrom }),
            ...(part.redirectsTo?.trim() ? { redirectsTo: part.redirectsTo.trim() } : {}),
          });
        }
        resolved.push({ ...change, parts });
      }
      const start = yield* chooseStart(projectId, sourceKey, input.review.base);
      if (start !== null) {
        yield* updateStored(projectId, (stored) =>
          Effect.succeed(withSource(stored, sourceKey, (source) => ({ ...source, start }))),
        );
      }
      // The diff the review describes as of this save; a later one makes it outdated.
      const entry = (yield* refreshSources(projectId)).entries.find(
        (candidate) => candidate.key === sourceKey,
      );
      if (sourceKey === MAIN_SOURCE_KEY && !entry?.main) {
        return yield* failure("Nothing was saved. The default branch has no changes to review.");
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const saved = yield* storeLock.withPermits(1)(
        Effect.gen(function* () {
          const stored = yield* readStored(projectId);
          const previous = storedSource(stored, sourceKey).agent;
          const outcome = applyAgentSave(
            entry?.main ? currentMainReview(previous, entry.main) : previous,
            {
              main: entry?.main,
              title: input.review.title,
              changes: resolved,
              savedBy: input.threadId,
            },
            now,
          );
          if (!outcome.ok) return yield* failure(outcome.message);
          yield* ChangeReviewStore.writeStored(
            storeDir,
            projectId,
            withSource(stored, sourceKey, (source) => ({
              ...source,
              agent: outcome.review,
              ...(entry === undefined ? {} : { savedDiffHash: entry.diffHash }),
            })),
          ).pipe(Effect.provideContext(storeContext));
          return {
            source: sourceKey,
            changes: outcome.results,
            totalChanges: outcome.review.changes.length,
          };
        }),
      );
      if (caches.has(projectId)) yield* invalidate(projectId);
      if (entry === undefined) return { ...saved, files: 0, undescribedFiles: 0 };
      yield* loadPullRequestFiles(projectId, entry);
      const { source: shown, uncovered } = deriveReview(
        projectId,
        entry,
        yield* readStored(projectId),
      );
      return {
        ...saved,
        ...(shown.start === undefined ? {} : { start: shown.start }),
        files: entry.counts.files,
        undescribedFiles: uncovered.length,
      };
    },
  );

  const read: ChangeReviewService["Service"]["read"] = Effect.fn("ChangeReviewService.read")(
    function* ({ threadId, input }) {
      const checkout = yield* threadCheckout(threadId);
      const projectId = checkout.projectId;
      // A mid-turn edit can invalidate approval before the turn-end cache refresh.
      const cache = yield* refreshSources(projectId);
      const key = input.source ?? (yield* sourceKeyForCheckout(git, checkout.root, checkout.cwd));
      const entry =
        input.source === undefined
          ? cache.entries.find((candidate) => candidate.key === key)
          : yield* namedEntry(cache, input.source);
      const stored = yield* readStored(projectId);
      // The agent's own checkout has no changes left to review.
      if (entry === undefined) {
        return {
          approved: false,
          rejected: false,
          outdated: false,
          source: { key, kind: "branch", name: key },
          title: key === MAIN_SOURCE_KEY ? null : (storedSource(stored, key).agent?.title ?? null),
          changes: [],
          uncovered: [],
          truncated: false,
          otherSources: cache.entries.map((candidate) => candidate.key),
        } satisfies ChangeReviewReadResult;
      }
      yield* loadPullRequestFiles(projectId, entry);
      const derived = deriveReview(projectId, entry, stored);
      let budget = MAX_READ_HUNK_CHARS;
      let truncated = entry.truncated;
      const uncovered = derived.uncovered.flatMap((file) => {
        const hunks: Array<string> = [];
        for (const hunk of file.hunks) {
          const text = `${hunk.header}\n${hunk.lines}`;
          if (text.length > budget) {
            truncated = true;
            break;
          }
          budget -= text.length;
          hunks.push(text);
        }
        return [{ path: file.path, status: file.status, hunks }];
      });
      const files = new Map(
        entry.files?.flatMap((file) => file.hunks.map((hunk) => [hunk.id, file.path] as const)) ??
          [],
      );
      return {
        approved: derived.source.approved,
        rejected: derived.verdict === "rejected",
        outdated: derived.source.outdated ?? false,
        source: {
          key: entry.key,
          kind: entry.kind,
          name: entry.name,
          ...(entry.branch === undefined ? {} : { branch: entry.branch }),
          ...(entry.worktreePath === undefined ? {} : { worktreePath: entry.worktreePath }),
          ...(entry.baseRef === undefined ? {} : { baseRef: entry.baseRef }),
          ...(derived.source.start === undefined ? {} : { start: derived.source.start }),
          ...(derived.source.startLost ? { startLost: true } : {}),
          ...(entry.pullRequest === undefined ? {} : { pullRequestUrl: entry.pullRequest.url }),
        },
        title: derived.review.source === "none" ? null : derived.review.title,
        // Agent changes have `a` ids; the `c` ones are the by-file extras `uncovered` already holds.
        changes: derived.review.changes
          .filter((change) => derived.review.source !== "agent" || change.id.startsWith("a"))
          .map((change) => ({
            id: change.id,
            kind: change.kind,
            title: change.title,
            why: change.why,
            parts: change.parts.map((part) => ({
              title: part.title,
              before: part.before,
              after: part.after,
              files: [...new Set(part.hunkIds.flatMap((id) => files.get(id) ?? []))],
              screenshots: part.beforeImage !== undefined || part.afterImage !== undefined,
            })),
          })),
        uncovered,
        truncated,
        otherSources: cache.entries
          .map((candidate) => candidate.key)
          .filter((candidate) => candidate !== entry.key),
      } satisfies ChangeReviewReadResult;
    },
  );

  return ChangeReviewService.of({
    projectState,
    sourceState,
    refresh,
    updateProgress,
    approve,
    prepareFeedback,
    markFeedbackSent,
    setRequestThread,
    setRequestThreadFor,
    addPullRequest,
    removePullRequest,
    save,
    read,
  });
});

export const layer = Layer.effect(ChangeReviewService, make);
