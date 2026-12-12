import {
  type ChangeReview,
  type ChangeReviewApproveInput,
  ChangeReviewError,
  type ChangeReviewFile,
  type ChangeReviewGenerateInput,
  type ChangeReviewProgressInput,
  type ChangeReviewProjectState,
  type ChangeReviewPullRequestInput,
  type ChangeReviewPullRequestRef,
  type ChangeReviewSaveInput,
  type ChangeReviewSaveResult,
  type ChangeReviewSource,
  type ChangeReviewSourceInput,
  type ChangeReviewSourceState,
  EMPTY_CHANGE_REVIEW_PROGRESS,
  type ProjectId,
  type ThreadId,
  changeReviewPullRequestKey,
  changeReviewStepKeys,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveChangeReviewModelSelection } from "@t3tools/shared/serverSettings";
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
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import {
  applyAgentSave,
  materializeAgentReview,
  type ResolvedAgentChange,
  type SavedAgentPart,
  type SavedAgentReview,
} from "./agentReview.ts";
import {
  buildChangeReviewPrompt,
  fallbackChanges,
  normalizeModelChanges,
  parseReviewDiff,
  reviewDiffMaterial,
} from "./changeReviewDiff.ts";
import {
  branchSourceKey,
  type GitSourceDiff,
  readGitSources,
  sourceKeyForCheckout,
} from "./changeReviewSources.ts";
import * as ChangeReviewStore from "./changeReviewStore.ts";
import { ChangeReviewTurnEvents } from "./ChangeReviewTurnEvents.ts";

const MAX_PULL_REQUEST_DIFF_PAGES = 10;
const MAX_PROGRESS_ENTRIES = 10;

/** A source as last read, with its diff once it is known; a PR's diff loads when it is opened. */
interface SourceEntry {
  readonly key: string;
  readonly kind: ChangeReviewSource["kind"];
  readonly name: string;
  readonly branch?: string;
  readonly worktreePath?: string;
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
    /** Starts writing a review with the change review model and returns before it finishes. */
    readonly generate: (input: ChangeReviewGenerateInput) => Effect.Effect<void, ChangeReviewError>;
    readonly updateProgress: (
      input: ChangeReviewProgressInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    readonly approve: (input: ChangeReviewApproveInput) => Effect.Effect<void, ChangeReviewError>;
    readonly addPullRequest: (
      input: ChangeReviewPullRequestInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    readonly removePullRequest: (
      input: ChangeReviewPullRequestInput,
    ) => Effect.Effect<void, ChangeReviewError>;
    /** A thread's agent adds or replaces changes in the review of the branch it works on. */
    readonly save: (input: {
      readonly threadId: ThreadId;
      readonly review: ChangeReviewSaveInput;
    }) => Effect.Effect<ChangeReviewSaveResult, ChangeReviewError>;
  }
>()("t3/changeReview/ChangeReviewService") {}

const failure = (message: string, cause?: unknown) =>
  new ChangeReviewError({ message, ...(cause === undefined ? {} : { cause }) });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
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
  const generating = new Set<string>();
  const generationErrors = new Map<string, string>();
  const generatingKey = (projectId: ProjectId, sourceKey: string) => `${projectId}\0${sourceKey}`;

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
    sources: { ...stored.sources, [key]: change(storedSource(stored, key)) },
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
    name: source.name,
    ...(source.branch === undefined ? {} : { branch: source.branch }),
    ...(source.worktreePath === undefined ? {} : { worktreePath: source.worktreePath }),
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
    const gitSources = yield* readGitSources(git, root);
    const entries: Array<SourceEntry> = [];
    for (const source of gitSources) entries.push(gitEntry(source, yield* hashDiff(source.diff)));

    const previous = caches.get(projectId);
    const stored = yield* readStored(projectId);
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

  const computeAndPublish = (projectId: ProjectId) =>
    computeLock
      .withPermits(1)(compute(projectId))
      .pipe(
        Effect.tap((cache) => Effect.sync(() => caches.set(projectId, cache))),
        Effect.andThen(PubSub.publish(changes, projectId)),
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

  /** The review shown for a source: the newer of the agents' saved one and the generated one. */
  const deriveReview = (
    projectId: ProjectId,
    entry: SourceEntry,
    stored: ChangeReviewStore.StoredProject,
  ) => {
    const own = storedSource(stored, entry.key);
    // A PR of a local branch reuses what its agents saved there.
    const agent: SavedAgentReview | null =
      own.agent ??
      (entry.pullRequest === undefined
        ? null
        : storedSource(stored, branchSourceKey(entry.pullRequest.headBranch)).agent);
    const generated = own.generated;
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
        diffHash: `agent-${agent.createdAt}`,
        generatedAt: agent.updatedAt,
        source: "agent",
        title: agent.title ?? entry.name,
        changes: shownAgent.changes,
        ...(shownAgent.outdated ? { outdated: true } : {}),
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
    const progress = own.progress[review.diffHash] ?? EMPTY_CHANGE_REVIEW_PROGRESS;
    const steps = changeReviewStepKeys(review.changes);
    const source: ChangeReviewSource = {
      key: entry.key,
      kind: entry.kind,
      name: entry.name,
      ...(entry.branch === undefined ? {} : { branch: entry.branch }),
      ...(entry.worktreePath === undefined ? {} : { worktreePath: entry.worktreePath }),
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
      approved: own.approvedDiffHash === entry.diffHash,
      generating: generating.has(generatingKey(projectId, entry.key)),
      ...(review.outdated ? { outdated: true } : {}),
    };
    return { review, progress, source };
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
      ...(cache.error === undefined ? {} : { error: cache.error }),
    } satisfies ChangeReviewProjectState;
  });

  const currentSourceState = Effect.fn("ChangeReviewService.currentSourceState")(function* (
    projectId: ProjectId,
    sourceKey: string,
  ) {
    const cache = yield* ensureCache(projectId);
    const entry = cache.entries.find((candidate) => candidate.key === sourceKey);
    const error = generationErrors.get(generatingKey(projectId, sourceKey));
    const busy = generating.has(generatingKey(projectId, sourceKey));
    if (entry === undefined) {
      return {
        projectId,
        sourceKey,
        source: null,
        review: null,
        progress: EMPTY_CHANGE_REVIEW_PROGRESS,
        generating: busy,
      } satisfies ChangeReviewSourceState;
    }
    const loadError = yield* loadPullRequestFiles(projectId, entry).pipe(
      Effect.as(undefined),
      Effect.catch((cause) => Effect.succeed(cause.message)),
    );
    const derived = deriveReview(projectId, entry, yield* readStored(projectId));
    const message = loadError ?? error;
    return {
      projectId,
      sourceKey,
      source: derived.source,
      review: entry.files === null ? null : derived.review,
      progress: derived.progress,
      generating: busy,
      ...(message === undefined ? {} : { error: message }),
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

  /** Writes a review with the change review model; a failure keeps a review grouped by file. */
  const writeReview = Effect.fn("ChangeReviewService.writeReview")(function* (
    projectId: ProjectId,
    entry: SourceEntry,
    files: ReadonlyArray<ChangeReviewFile>,
  ) {
    const generatedAt = DateTime.formatIso(yield* DateTime.now);
    const base = {
      projectId,
      sourceKey: entry.key,
      diffHash: entry.diffHash,
      generatedAt,
      title: entry.name,
      files,
      ...(entry.truncated ? { truncated: true } : {}),
    };
    const fallback = (reason: string): ChangeReview => ({
      ...base,
      source: "fallback",
      fallbackReason: reason,
      changes: fallbackChanges(files),
    });
    const settings = yield* serverSettings.getSettings.pipe(Effect.option);
    if (Option.isNone(settings)) return fallback("Settings could not be read.");
    const generateChangeReview = textGeneration.generateChangeReview;
    if (generateChangeReview === undefined) {
      return fallback("This server cannot group changes for a review.");
    }
    const projectSettings = resolveProjectSettings(settings.value, projectId).settings;
    return yield* generateChangeReview({
      cwd: entry.cwd,
      prompt: buildChangeReviewPrompt({ files, threadTitle: entry.name, request: "" }),
      modelSelection: resolveChangeReviewModelSelection(
        projectSettings,
        yield* providerRegistry.getProviders,
      ),
      projectId,
      responseTimeout: "4 minutes",
    }).pipe(
      Effect.map((output): ChangeReview => {
        const changes = normalizeModelChanges(output, files);
        if (changes.length === 0) return fallback("The model returned no usable changes.");
        const title = output.title.trim();
        return { ...base, ...(title.length > 0 ? { title } : {}), source: "model", changes };
      }),
      Effect.catchTags({
        TextGenerationError: (error) =>
          Effect.logWarning("Change review generation failed", {
            projectId,
            operation: error.operation,
          }).pipe(Effect.as(fallback(error.detail))),
      }),
    );
  });

  const generate: ChangeReviewService["Service"]["generate"] = Effect.fn(
    "ChangeReviewService.generate",
  )(function* ({ projectId, sourceKey, regenerate }) {
    const key = generatingKey(projectId, sourceKey);
    if (generating.has(key)) return;
    const cache = yield* ensureCache(projectId);
    const entry = cache.entries.find((candidate) => candidate.key === sourceKey);
    if (entry === undefined) return yield* failure("These changes are no longer in the project.");
    if (!regenerate) {
      const own = storedSource(yield* readStored(projectId), sourceKey);
      if (own.generated?.diffHash === entry.diffHash) return;
    }
    generating.add(key);
    generationErrors.delete(key);
    yield* PubSub.publish(changes, projectId);
    yield* Effect.gen(function* () {
      yield* loadPullRequestFiles(projectId, entry);
      const review = yield* writeReview(projectId, entry, entry.files ?? []);
      yield* updateStored(projectId, (stored) =>
        Effect.succeed(
          withSource(stored, sourceKey, (source) => ({ ...source, generated: review })),
        ),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Change review generation failed", { projectId, sourceKey, cause }).pipe(
          Effect.andThen(
            Effect.sync(() => generationErrors.set(key, "The review could not be written.")),
          ),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => generating.delete(key)).pipe(
          Effect.andThen(PubSub.publish(changes, projectId)),
        ),
      ),
      Effect.forkIn(scope),
    );
  });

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
  )(function* ({ projectId, sourceKey, approved }) {
    const cache = yield* ensureCache(projectId);
    const entry = cache.entries.find((candidate) => candidate.key === sourceKey);
    if (entry === undefined) return yield* failure("These changes are no longer in the project.");
    yield* updateStored(projectId, (stored) =>
      Effect.succeed(
        withSource(stored, sourceKey, (source) => ({
          ...source,
          approvedDiffHash: approved ? entry.diffHash : null,
        })),
      ),
    ).pipe(Effect.mapError((cause) => failure("The approval could not be saved.", cause)));
    yield* PubSub.publish(changes, projectId);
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

  const save: ChangeReviewService["Service"]["save"] = Effect.fn("ChangeReviewService.save")(
    function* (input) {
      yield* Effect.annotateCurrentSpan({ "change_review.thread_id": input.threadId });
      const shell = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError((cause) => failure("This thread could not be found.", cause)));
      if (shell === null) return yield* failure("This thread could not be found.");
      const root = yield* projectRoot(shell.projectId);
      if (root === null) return yield* failure("This thread's project folder could not be found.");
      const worktreeExists =
        shell.worktreePath !== null &&
        (yield* fileSystem.exists(shell.worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const cwd = worktreeExists && shell.worktreePath !== null ? shell.worktreePath : root;
      const sourceKey = yield* sourceKeyForCheckout(git, root, cwd);

      const resolved: Array<ResolvedAgentChange> = [];
      for (const change of input.review.changes) {
        const parts: Array<SavedAgentPart> = [];
        for (const part of change.parts) {
          const beforeImage =
            part.beforeScreenshot === undefined
              ? undefined
              : yield* copyScreenshot({
                  attachmentsDir: config.attachmentsDir,
                  threadId: input.threadId,
                  cwd,
                  file: part.beforeScreenshot,
                  alt: `Before: ${part.title}`,
                });
          const afterImage =
            part.afterScreenshot === undefined
              ? undefined
              : yield* copyScreenshot({
                  attachmentsDir: config.attachmentsDir,
                  threadId: input.threadId,
                  cwd,
                  file: part.afterScreenshot,
                  alt: `After: ${part.title}`,
                });
          parts.push({
            title: part.title.trim(),
            before: part.before.trim(),
            after: part.after.trim(),
            ...(part.example?.trim() ? { example: part.example.trim() } : {}),
            files: part.files.map((file) => ({
              ...file,
              path: path.isAbsolute(file.path) ? path.relative(cwd, file.path) : file.path,
            })),
            ...(beforeImage === undefined ? {} : { beforeImage }),
            ...(afterImage === undefined ? {} : { afterImage }),
          });
        }
        resolved.push({ ...change, parts });
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const saved = yield* storeLock.withPermits(1)(
        Effect.gen(function* () {
          const stored = yield* readStored(shell.projectId);
          const outcome = applyAgentSave(
            storedSource(stored, sourceKey).agent,
            { title: input.review.title, changes: resolved },
            now,
          );
          if (!outcome.ok) return yield* failure(outcome.message);
          yield* ChangeReviewStore.writeStored(
            storeDir,
            shell.projectId,
            withSource(stored, sourceKey, (source) => ({ ...source, agent: outcome.review })),
          ).pipe(Effect.provideContext(storeContext));
          return { changes: outcome.results, totalChanges: outcome.review.changes.length };
        }),
      );
      if (caches.has(shell.projectId)) yield* invalidate(shell.projectId);
      return saved;
    },
  );

  return ChangeReviewService.of({
    projectState,
    sourceState,
    refresh,
    generate,
    updateProgress,
    approve,
    addPullRequest,
    removePullRequest,
    save,
  });
});

export const layer = Layer.effect(ChangeReviewService, make);
