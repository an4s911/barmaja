import type { ChangeReviewFile, ChangeReviewHunk } from "@t3tools/contracts/changeReview";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { MainBoundary, SavedAgentReview } from "./agentReview.ts";
import { parseReviewDiff } from "./changeReviewDiff.ts";

/** Barmaja: where a project's changes live, read from Git for the change review's source list. */

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_DIFF_BYTES = 4_000_000;
const MAX_UNTRACKED_FILES = 50;
const MAX_BRANCHES = 40;

export const MAIN_SOURCE_KEY = "main";
export const branchSourceKey = (branch: string) => `branch:${branch}`;
export const worktreeSourceKey = (path: string) => `worktree:${path}`;

/** A Git source as read now: its diff, and the part of it not committed yet. */
export interface GitSourceDiff {
  readonly main?: MainBoundary;
  readonly key: string;
  readonly kind: "main" | "branch";
  readonly name: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  /** The ref its changes are compared with; unset for the main branch, which shows unpushed work. */
  readonly baseRef?: string;
  /** Barmaja: the commit its diff starts from: its review's start, or else where it left its base. */
  readonly baseCommit?: string;
  /** Barmaja: the review's saved start is applied. */
  readonly startApplied?: boolean;
  /** Barmaja: the review's saved start is no longer in the branch's history. */
  readonly startLost?: boolean;
  /** Where its agents work and where its commands run. */
  readonly cwd: string;
  readonly diff: string;
  readonly files: ReadonlyArray<ChangeReviewFile>;
  readonly truncated: boolean;
  readonly uncommitted: boolean;
}

interface Worktree {
  readonly path: string;
  readonly branch: string | null;
}

type Git = GitVcsDriver.GitVcsDriver["Service"];

const run = (git: Git, cwd: string, args: ReadonlyArray<string>, allowNonZeroExit = false) =>
  git
    .execute({
      operation: "ChangeReview.sources",
      cwd,
      args,
      allowNonZeroExit,
      maxOutputBytes: MAX_DIFF_BYTES,
      timeoutMs: 30_000,
    })
    .pipe(
      Effect.map((result) => (result.exitCode === 0 || allowNonZeroExit ? result.stdout : null)),
      Effect.orElseSucceed(() => null),
    );

/** The repository's remote names, for telling `origin/anas` from a local `team/anas`. */
export const remoteNames = (git: Git, cwd: string) =>
  run(git, cwd, ["remote"]).pipe(
    Effect.map((output) =>
      (output ?? "")
        .split("\n")
        .map((name) => name.trim())
        .filter((name) => name.length > 0),
    ),
  );

/** A diff that stops at the cap: cut at the last whole file, with `cut` set, instead of failing. */
const runDiff = (git: Git, cwd: string, args: ReadonlyArray<string>) =>
  git
    .execute({
      operation: "ChangeReview.sources",
      cwd,
      args,
      maxOutputBytes: MAX_DIFF_BYTES,
      appendTruncationMarker: true,
      stopAtOutputLimit: true,
      timeoutMs: 30_000,
    })
    .pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) return { diff: "", cut: false };
        if (!result.stdoutTruncated) return { diff: result.stdout, cut: false };
        const lastFile = result.stdout.lastIndexOf("\ndiff --git ");
        return { diff: lastFile < 0 ? "" : result.stdout.slice(0, lastFile + 1), cut: true };
      }),
      Effect.orElseSucceed(() => ({ diff: "", cut: false })),
    );

const NAME_STATUS: Record<string, ChangeReviewFile["status"]> = {
  A: "added",
  D: "deleted",
  R: "renamed",
};

/** The files a cut diff left out, listed with their line counts and no hunks. */
const filesLeftOut = Effect.fn("ChangeReview.filesLeftOut")(function* (
  git: Git,
  cwd: string,
  range: ReadonlyArray<string>,
  shown: ReadonlyArray<ChangeReviewFile>,
) {
  const listArgs = ["diff", "--no-ext-diff", "--find-renames", "-z"];
  const statuses = (yield* run(git, cwd, [...listArgs, "--name-status", ...range]))?.split("\0");
  const counts = (yield* run(git, cwd, [...listArgs, "--numstat", ...range]))?.split("\0");
  if (statuses === undefined || counts === undefined) return [];
  const lineCounts = new Map<string, { additions: number; deletions: number }>();
  for (let index = 0; index < counts.length; index++) {
    const [added = "-", deleted = "-", path = ""] = counts[index]!.split("\t");
    const entry = { additions: Number(added) || 0, deletions: Number(deleted) || 0 };
    // A rename lists its counts with an empty path, then the old and new paths.
    lineCounts.set(path === "" ? (counts[(index += 2)] ?? "") : path, entry);
  }
  const shownPaths = new Set(shown.map((file) => file.path));
  const files: Array<ChangeReviewFile> = [];
  for (let index = 0; index < statuses.length - 1;) {
    const code = statuses[index++]!.charAt(0);
    const previousPath = code === "R" || code === "C" ? statuses[index++] : undefined;
    const path = statuses[index++] ?? "";
    if (path === "" || shownPaths.has(path)) continue;
    files.push({
      path,
      ...(code === "R" && previousPath !== undefined ? { previousPath } : {}),
      status: NAME_STATUS[code] ?? (code === "C" ? "added" : "modified"),
      ...(lineCounts.get(path) ?? { additions: 0, deletions: 0 }),
      hunks: [],
    });
  }
  return files;
});

export function parseWorktrees(porcelain: string): Array<Worktree> {
  const worktrees: Array<Worktree> = [];
  for (const block of porcelain.split("\n\n")) {
    const lines = block.split("\n");
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (!path || lines.includes("bare") || lines.some((line) => line.startsWith("prunable")))
      continue;
    const ref = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length);
    worktrees.push({ path, branch: ref?.replace(/^refs\/heads\//, "") ?? null });
  }
  return worktrees;
}

const HUNK_RANGE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function newSideRange(hunk: ChangeReviewHunk) {
  const match = HUNK_RANGE.exec(hunk.header);
  if (!match) return null;
  const start = Number(match[1]);
  const count = match[2] === undefined ? 1 : Number(match[2]);
  return { start, end: start + Math.max(count, 1) - 1 };
}

/**
 * Marks the hunks of a source's diff that hold uncommitted edits. Both diffs end at the working
 * tree, so their new-side line numbers agree and overlapping ranges are the same edits.
 */
export function markUncommitted(
  files: ReadonlyArray<ChangeReviewFile>,
  uncommitted: ReadonlyArray<ChangeReviewFile>,
): Array<ChangeReviewFile> {
  const byPath = new Map(uncommitted.map((file) => [file.path, file]));
  return files.map((file) => {
    const edits = byPath.get(file.path);
    if (edits === undefined) return file;
    const ranges = edits.hunks.flatMap((hunk) => {
      const range = newSideRange(hunk);
      return range === null ? [] : [range];
    });
    return {
      ...file,
      hunks: file.hunks.map((hunk) => {
        const range = newSideRange(hunk);
        const overlaps =
          range === null ||
          ranges.length === 0 ||
          ranges.some((edit) => edit.start <= range.end && edit.end >= range.start);
        return overlaps ? { ...hunk, uncommitted: true } : hunk;
      }),
    };
  });
}

const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--find-renames"];

/** New files Git does not track yet, as diffs against nothing. */
const untrackedDiff = Effect.fn("ChangeReview.untrackedDiff")(function* (git: Git, cwd: string) {
  const listed = yield* run(git, cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const paths = (listed ?? "").split("\0").filter((path) => path.length > 0);
  const diffs = yield* Effect.forEach(
    paths.slice(0, MAX_UNTRACKED_FILES),
    (path) => run(git, cwd, ["diff", "--no-color", "--no-index", "--", "/dev/null", path], true),
    { concurrency: 4 },
  );
  return diffs.filter((diff) => diff !== null).join("");
});

/** The commit before the oldest one on `ref` that no remote has; `ref` itself when all are pushed. */
const unpushedBase = Effect.fn("ChangeReview.unpushedBase")(function* (
  git: Git,
  cwd: string,
  ref: string,
) {
  const local = yield* run(git, cwd, ["rev-list", "--reverse", ref, "--not", "--remotes"]);
  const oldest = local?.split("\n").find((line) => line.length > 0);
  if (oldest === undefined) return ref;
  const parent = yield* run(git, cwd, ["rev-parse", "--verify", "--quiet", `${oldest}^`]);
  return parent?.trim() || EMPTY_TREE;
});

/** Barmaja: whether `commit` is in `head`'s history. */
export const isAncestor = (git: Git, cwd: string, commit: string, head: string) =>
  git
    .execute({
      operation: "ChangeReview.sources",
      cwd,
      args: ["merge-base", "--is-ancestor", commit, head],
      allowNonZeroExit: true,
      timeoutMs: 30_000,
    })
    .pipe(
      Effect.map((result) => result.exitCode === 0),
      Effect.orElseSucceed(() => false),
    );

/** Barmaja: a branch's saved review start when it is still in its history, else its default base. */
const startingPoint = Effect.fn("ChangeReview.startingPoint")(function* (
  git: Git,
  cwd: string,
  head: string,
  base: string,
  start: string | undefined,
) {
  if (start === undefined) return { baseCommit: base };
  if (yield* isAncestor(git, cwd, start, head)) return { baseCommit: start, startApplied: true };
  return { baseCommit: base, startLost: true };
});

/**
 * Barmaja: the commit a review asked to start at `base` starts from: that commit when it is in
 * `head`'s history, else, for a branch that moved on, where `head` left it.
 */
export const resolveStart = Effect.fn("ChangeReview.resolveStart")(function* (
  git: Git,
  cwd: string,
  head: string,
  base: string,
) {
  const commit = base.startsWith("-")
    ? undefined
    : (yield* run(git, cwd, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]))?.trim();
  const failed = (error: string) => ({ ok: false as const, error });
  if (!commit) return failed(`\`base\` "${base}" is not a branch or commit here.`);
  if (yield* isAncestor(git, cwd, commit, head)) return { ok: true as const, commit };
  if (commit.startsWith(base.toLowerCase())) {
    return failed(`Commit ${base} is not in this branch's history.`);
  }
  const fork = (yield* run(git, cwd, ["merge-base", head, commit]))?.trim();
  return fork
    ? { ok: true as const, commit: fork }
    : failed(`This branch shares no history with "${base}".`);
});

export const commitSubject = (git: Git, cwd: string, commit: string) =>
  run(git, cwd, ["log", "-1", "--format=%s", commit]).pipe(
    Effect.map((output) => output?.trim() ?? ""),
  );

const readSource = Effect.fn("ChangeReview.readSource")(function* (
  git: Git,
  input: {
    readonly cwd: string;
    readonly base: string;
    /** A branch not checked out anywhere: only its commits, no working tree. */
    readonly ref?: string;
  },
) {
  const range = input.ref === undefined ? [input.base] : [input.base, input.ref];
  const committed = yield* runDiff(git, input.cwd, [...diffArgs, ...range]);
  const withLeftOut = (files: ReadonlyArray<ChangeReviewFile>) =>
    committed.cut
      ? filesLeftOut(git, input.cwd, range, files).pipe(Effect.map((rest) => [...files, ...rest]))
      : Effect.succeed([...files]);
  if (input.ref !== undefined) {
    const parsed = parseReviewDiff({ diff: committed.diff });
    return {
      diff: committed.diff,
      files: yield* withLeftOut(parsed.files),
      truncated: parsed.truncated || committed.cut,
      pending: new Set<string>(),
      uncommitted: false,
    };
  }
  const untracked = yield* untrackedDiff(git, input.cwd);
  const working = (yield* runDiff(git, input.cwd, [...diffArgs, "HEAD"])).diff;
  const diff = committed.diff + untracked;
  const parsed = parseReviewDiff({ diff });
  const pending = parseReviewDiff({ diff: working + untracked });
  return {
    diff,
    files: yield* withLeftOut(markUncommitted(parsed.files, pending.files)),
    truncated: parsed.truncated || committed.cut,
    pending: new Set(pending.files.map((file) => file.path)),
    uncommitted: pending.files.length > 0,
  };
});

/** The project's default branch, and the ref branches are compared and merged against. */
const defaultBranch = Effect.fn("ChangeReview.defaultBranch")(function* (git: Git, root: string) {
  const remote = yield* git.resolvePrimaryRemoteName(root).pipe(Effect.orElseSucceed(() => null));
  const named =
    remote === null
      ? null
      : yield* git.resolveDefaultBranchName(root, remote).pipe(Effect.orElseSucceed(() => null));
  let name = named;
  if (name === null) {
    for (const candidate of ["main", "master"]) {
      if (
        (yield* run(git, root, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`])) !==
        null
      ) {
        name = candidate;
        break;
      }
    }
  }
  if (name === null) return null;
  const remoteRef = remote === null ? null : `refs/remotes/${remote}/${name}`;
  const hasRemoteRef =
    remoteRef !== null &&
    (yield* run(git, root, ["rev-parse", "--verify", "--quiet", remoteRef])) !== null;
  return { name, remote, compareRef: hasRemoteRef ? `${remote}/${name}` : name };
});

/**
 * Barmaja syncs upstream with a local merge, which puts all of upstream in the main branch's
 * unpushed work. When an unpushed merge brought in a commit another remote has, compare with a
 * clean merge of the base and the newest such commit: only conflict fixes and the fork's own
 * commits remain.
 */
const leaveOutMergedUpstream = Effect.fn("ChangeReview.leaveOutMergedUpstream")(function* (
  git: Git,
  cwd: string,
  ref: string,
  base: string,
  primaryRemote: string | null,
) {
  if (base === ref || base === EMPTY_TREE || primaryRemote === null) return base;
  const others = (yield* run(git, cwd, ["remote"]))
    ?.split("\n")
    .filter((remote) => remote.length > 0 && remote !== primaryRemote)
    .map((remote) => `refs/remotes/${remote}/`);
  if (others === undefined || others.length === 0) return base;
  const merges =
    (yield* run(git, cwd, ["rev-list", "--merges", "--parents", ref, "--not", "--remotes"])) ?? "";
  for (const line of merges.split("\n")) {
    for (const parent of line.split(" ").slice(2)) {
      const elsewhere = yield* run(git, cwd, [
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        "--contains",
        parent,
        ...others,
      ]);
      if (!elsewhere?.trim()) continue;
      // Exits 1 when the merge conflicts; the tree then keeps the conflict markers.
      const tree = (yield* run(
        git,
        cwd,
        ["merge-tree", "--write-tree", "--no-messages", base, parent],
        true,
      ))
        ?.split("\n", 1)[0]
        ?.trim();
      return tree && /^[0-9a-f]{40,64}$/.test(tree) ? tree : base;
    }
  }
  return base;
});

/**
 * The ref a branch is compared with: the base T3 recorded for it, then its upstream, then the
 * default branch, as the branch status and pull request flows pick it.
 */
const branchBase = Effect.fn("ChangeReview.branchBase")(function* (
  git: Git,
  cwd: string,
  branch: string | null,
  main: { readonly name: string; readonly compareRef: string } | null,
) {
  const resolved =
    branch === null
      ? null
      : yield* git.resolveComparisonBase(cwd, branch).pipe(Effect.orElseSucceed(() => null));
  const compared =
    branch !== null && resolved !== null
      ? {
          refs: yield* withLocalCopy(git, cwd, branch, resolved.comparisonRef),
          name: resolved.baseRef.replace(/^refs\/(?:heads|remotes)\//, ""),
        }
      : main === null
        ? null
        : { refs: [main.compareRef], name: main.compareRef };
  if (compared === null || main === null || main.compareRef === main.name) return compared;
  // Barmaja: a branch made from unpushed work on the default branch is compared with that work.
  const onRemoteMain = compared.refs.every(
    (ref) => ref === main.compareRef || ref === `refs/remotes/${main.compareRef}`,
  );
  const localMain = `refs/heads/${main.name}`;
  if (
    !onRemoteMain ||
    (yield* run(git, cwd, ["rev-parse", "--verify", "--quiet", localMain])) === null
  ) {
    return compared;
  }
  return { refs: [...compared.refs, localMain], name: main.name };
});

/**
 * A recorded base name compared on a remote also counts its local copy, so unpushed base commits
 * stay out of the review while a stale local copy changes nothing: `git merge-base` with both picks
 * the nearer one.
 */
const withLocalCopy = Effect.fn("ChangeReview.withLocalCopy")(function* (
  git: Git,
  cwd: string,
  branch: string,
  comparisonRef: string,
) {
  const remoteOnly = [comparisonRef];
  const exactRef = yield* git
    .readConfigValue(cwd, `branch.${branch}.t3-merge-base-ref`)
    .pipe(Effect.orElseSucceed(() => null));
  if (exactRef) return remoteOnly;
  const name = yield* git.readBranchBase(cwd, branch).pipe(Effect.orElseSucceed(() => null));
  if (!name || name.startsWith("refs/") || !comparisonRef.startsWith("refs/remotes/")) {
    return remoteOnly;
  }
  if (!comparisonRef.endsWith(`/${name}`) || comparisonRef === `refs/remotes/${name}`) {
    return remoteOnly;
  }
  const localRef = `refs/heads/${name}`;
  const hasLocal = (yield* run(git, cwd, ["rev-parse", "--verify", "--quiet", localRef])) !== null;
  return hasLocal ? [comparisonRef, localRef] : remoteOnly;
});

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Where `cwd`'s changes belong: the main branch, its branch, or its detached worktree. */
export const sourceKeyForCheckout = Effect.fn("ChangeReview.sourceKeyForCheckout")(function* (
  git: Git,
  root: string,
  cwd: string,
) {
  const branch = (yield* run(git, cwd, ["rev-parse", "--abbrev-ref", "HEAD"]))?.trim() ?? null;
  const main = yield* defaultBranch(git, root);
  if (branch === null || branch === "HEAD") return worktreeSourceKey(cwd);
  return branch === main?.name ? MAIN_SOURCE_KEY : branchSourceKey(branch);
});

/**
 * The project's Git sources with changes: the main branch's unpushed work, every worktree with
 * changes against its base, and local branches not merged into the main branch.
 */
export const readGitSources = Effect.fn("ChangeReview.readGitSources")(function* (
  git: Git,
  root: string,
  /** Barmaja: source key → the commit its saved review starts from. */
  starts: ReadonlyMap<string, string> = new Map(),
  savedMain: SavedAgentReview | null = null,
) {
  const main = yield* defaultBranch(git, root);
  const worktrees = parseWorktrees(
    (yield* run(git, root, ["worktree", "list", "--porcelain"])) ?? "",
  );
  if (worktrees.length === 0) worktrees.push({ path: root, branch: null });
  const sources: Array<GitSourceDiff> = [];
  const checkedOut = new Set<string>();

  const mainCheckout =
    main === null ? undefined : worktrees.find((worktree) => worktree.branch === main.name);
  if (main !== null) {
    const cwd = mainCheckout?.path ?? root;
    const ref = mainCheckout === undefined ? main.name : "HEAD";
    const head = (yield* run(git, cwd, ["rev-parse", "--verify", ref]))?.trim();
    const remoteRef =
      main.remote && main.compareRef !== main.name ? `refs/remotes/${main.compareRef}` : null;
    const boundary =
      (head && remoteRef
        ? (yield* run(git, cwd, ["merge-base", head, remoteRef]))?.trim()
        : null) || (yield* unpushedBase(git, cwd, head || ref));
    const base = yield* leaveOutMergedUpstream(git, cwd, head || ref, boundary, main.remote);
    const read = yield* readSource(git, {
      cwd,
      base,
      ...(mainCheckout === undefined ? { ref: main.name } : {}),
    });
    if (read.files.length > 0) {
      sources.push({
        ...(head
          ? { main: yield* mainBoundary(git, cwd, head, boundary, remoteRef, read, savedMain) }
          : {}),
        key: MAIN_SOURCE_KEY,
        kind: "main",
        name: main.name,
        branch: main.name,
        ...(mainCheckout === undefined ? {} : { worktreePath: mainCheckout.path }),
        cwd,
        ...read,
      });
    }
  }

  for (const worktree of worktrees) {
    if (worktree.branch !== null) checkedOut.add(worktree.branch);
    if (main !== null && worktree.branch === main.name) continue;
    const key =
      worktree.branch === null
        ? worktreeSourceKey(worktree.path)
        : branchSourceKey(worktree.branch);
    const compared = yield* branchBase(git, worktree.path, worktree.branch, main);
    const point = yield* startingPoint(
      git,
      worktree.path,
      "HEAD",
      (yield* run(git, worktree.path, [
        "merge-base",
        "HEAD",
        ...(compared?.refs ?? ["HEAD"]),
      ]))?.trim() || "HEAD",
      starts.get(key),
    );
    const read = yield* readSource(git, { cwd: worktree.path, base: point.baseCommit });
    if (read.files.length === 0) continue;
    sources.push({
      key,
      ...point,
      kind: "branch",
      name: worktree.branch ?? baseName(worktree.path),
      ...(worktree.branch === null ? {} : { branch: worktree.branch }),
      ...(compared === null ? {} : { baseRef: compared.name }),
      worktreePath: worktree.path,
      cwd: worktree.path,
      ...read,
    });
  }

  if (main !== null) {
    const unmerged = (yield* run(git, root, [
      "for-each-ref",
      "--format=%(refname:short)",
      "--no-merged",
      main.compareRef,
      "refs/heads",
    ]))
      ?.split("\n")
      .filter((branch) => branch.length > 0 && !checkedOut.has(branch) && branch !== main.name)
      .slice(0, MAX_BRANCHES);
    for (const branch of unmerged ?? []) {
      const compared = yield* branchBase(git, root, branch, main);
      const mergeBase = (yield* run(git, root, [
        "merge-base",
        branch,
        ...(compared?.refs ?? [main.compareRef]),
      ]))?.trim();
      if (!mergeBase) continue;
      const key = branchSourceKey(branch);
      const point = yield* startingPoint(git, root, branch, mergeBase, starts.get(key));
      const read = yield* readSource(git, { cwd: root, base: point.baseCommit, ref: branch });
      if (read.files.length === 0) continue;
      sources.push({
        key,
        ...point,
        kind: "branch",
        name: branch,
        branch,
        ...(compared === null ? {} : { baseRef: compared.name }),
        cwd: root,
        ...read,
      });
    }
  }
  return sources;
});

// The comparison tree can be synthetic after an upstream merge. Only the real
// common commit with the default remote branch establishes what was pushed.
const mainBoundary = Effect.fn("ChangeReview.mainBoundary")(function* (
  git: Git,
  cwd: string,
  head: string,
  base: string,
  remoteRef: string | null,
  read: Pick<MainBoundary, "files" | "pending">,
  saved: SavedAgentReview | null,
) {
  const changes = saved?.changes ?? [];
  let pushedAt: number | undefined;
  if (remoteRef && changes.some((change) => !change.head)) {
    const log = yield* run(git, cwd, [
      "reflog",
      "show",
      "--date=unix",
      "--format=%H %gD %gs",
      "-100",
      remoteRef,
    ]);
    const push = log?.split("\n").find((line) => line.endsWith("} update by push"));
    const match = push?.match(/^([0-9a-f]+) .*@\{(\d+)\} update by push$/);
    if (match && (match[1] === base || (yield* isAncestor(git, cwd, match[1]!, base)))) {
      pushedAt = Number(match[2]) * 1000;
    }
  }
  const remaining = new Map<string, (path: string, pending: boolean) => boolean>();
  const tips = saved?.mainBase === base ? [] : changes.map((change) => change.head);
  for (const tip of new Set(tips)) {
    if (!tip || base === EMPTY_TREE || !/^[a-f0-9]{40,64}$/.test(tip)) continue;
    if (tip === base) {
      remaining.set(tip, (_, pending) => pending);
      continue;
    }
    const common = (yield* run(git, cwd, ["merge-base", tip, base]))?.trim();
    if (common !== tip && common !== base) continue;
    const diff = yield* run(git, cwd, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      base,
      tip,
      "--",
    ]);
    if (diff === null) continue;
    const paths = new Set(diff.split("\0"));
    // Pending work survives a push of HEAD and later pushes of unrelated files.
    remaining.set(tip, (path, pending) =>
      common === tip ? pending && !paths.has(path) : pending || paths.has(path),
    );
  }
  return {
    head,
    base,
    files: read.files,
    pending: read.pending,
    remaining,
    ...(pushedAt === undefined ? {} : { pushedAt }),
  };
});
