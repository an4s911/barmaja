import type { ChangeReviewFile, ChangeReviewHunk } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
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
  readonly key: string;
  readonly kind: "main" | "branch";
  readonly name: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  /** The ref its changes are compared with; unset for the main branch, which shows unpushed work. */
  readonly baseRef?: string;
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

const readSource = Effect.fn("ChangeReview.readSource")(function* (
  git: Git,
  input: {
    readonly cwd: string;
    readonly base: string;
    /** A branch not checked out anywhere: only its commits, no working tree. */
    readonly ref?: string;
  },
) {
  const committed =
    input.ref === undefined
      ? ((yield* run(git, input.cwd, [...diffArgs, input.base])) ?? "")
      : ((yield* run(git, input.cwd, [...diffArgs, input.base, input.ref])) ?? "");
  if (input.ref !== undefined) {
    const parsed = parseReviewDiff({ diff: committed });
    return { diff: committed, ...parsed, uncommitted: false };
  }
  const untracked = yield* untrackedDiff(git, input.cwd);
  const working = (yield* run(git, input.cwd, [...diffArgs, "HEAD"])) ?? "";
  const diff = committed + untracked;
  const parsed = parseReviewDiff({ diff });
  const pending = parseReviewDiff({ diff: working + untracked });
  return {
    diff,
    files: markUncommitted(parsed.files, pending.files),
    truncated: parsed.truncated,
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
  return { name, compareRef: hasRemoteRef ? `${remote}/${name}` : name };
});

/**
 * The ref a branch is compared with: the base T3 recorded for it, then its upstream, then the
 * default branch, as the branch status and pull request flows pick it.
 */
const branchBase = Effect.fn("ChangeReview.branchBase")(function* (
  git: Git,
  cwd: string,
  branch: string | null,
  main: { readonly compareRef: string } | null,
) {
  const resolved =
    branch === null
      ? null
      : yield* git.resolveComparisonBase(cwd, branch).pipe(Effect.orElseSucceed(() => null));
  if (branch !== null && resolved !== null) {
    return {
      refs: yield* withLocalCopy(git, cwd, branch, resolved.comparisonRef),
      name: resolved.baseRef.replace(/^refs\/(?:heads|remotes)\//, ""),
    };
  }
  return main === null ? null : { refs: [main.compareRef], name: main.compareRef };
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
    const base = yield* unpushedBase(git, cwd, ref);
    const read = yield* readSource(git, {
      cwd,
      base,
      ...(mainCheckout === undefined ? { ref: main.name } : {}),
    });
    if (read.files.length > 0) {
      sources.push({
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
    const compared = yield* branchBase(git, worktree.path, worktree.branch, main);
    const base =
      (yield* run(git, worktree.path, [
        "merge-base",
        "HEAD",
        ...(compared?.refs ?? ["HEAD"]),
      ]))?.trim() || "HEAD";
    const read = yield* readSource(git, { cwd: worktree.path, base });
    if (read.files.length === 0) continue;
    sources.push({
      key:
        worktree.branch === null
          ? worktreeSourceKey(worktree.path)
          : branchSourceKey(worktree.branch),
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
      const base = (yield* run(git, root, [
        "merge-base",
        branch,
        ...(compared?.refs ?? [main.compareRef]),
      ]))?.trim();
      if (!base) continue;
      const read = yield* readSource(git, { cwd: root, base, ref: branch });
      if (read.files.length === 0) continue;
      sources.push({
        key: branchSourceKey(branch),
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
