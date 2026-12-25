import type {
  ChangeReviewChange,
  ChangeReviewFile,
  ChangeReviewHunk,
} from "@t3tools/contracts/changeReview";
import type { ThreadTurnRepositoryDiff } from "@t3tools/contracts/checkpointDiff";
import { classifyChangedFile } from "@t3tools/shared/changedFileKind";

// Bounds what one review sends over the socket; the diff panel still shows everything.
const MAX_HUNK_LINES = 400;
const MAX_REVIEW_HUNK_CHARS = 1_500_000;
// Part of every diff's hash; kept so saved approvals and progress keep matching their diffs.
const CHANGE_REVIEW_PROMPT_VERSION = 3;

export interface ParsedReviewDiff {
  readonly files: ReadonlyArray<ChangeReviewFile>;
  readonly truncated: boolean;
}

interface FileDraft {
  path: string;
  previousPath: string | undefined;
  status: ChangeReviewFile["status"];
  binary: boolean;
  hunks: Array<{ header: string; lines: Array<string> }>;
}

function stripPrefix(raw: string): string | null {
  const value = raw.trim().replace(/^"(.*)"$/, "$1");
  if (value === "/dev/null") return null;
  return value.startsWith("a/") || value.startsWith("b/") ? value.slice(2) : value;
}

function joinRepositoryPath(prefix: string, path: string) {
  const clean = prefix.replace(/^\.\/?/, "").replace(/\/$/, "");
  return clean.length === 0 ? path : `${clean}/${path}`;
}

/** Splits one Git patch into files and hunks. Paths are prefixed with `prefix` when given. */
function parsePatch(patch: string, prefix: string): Array<FileDraft> {
  const files: Array<FileDraft> = [];
  let file: FileDraft | undefined;
  let hunk: FileDraft["hunks"][number] | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(line);
      const path = match?.[2] ?? line.slice("diff --git ".length);
      file = {
        path: joinRepositoryPath(prefix, path),
        previousPath: undefined,
        status: "modified",
        binary: false,
        hunks: [],
      };
      hunk = undefined;
      files.push(file);
      continue;
    }
    if (file === undefined) continue;
    if (hunk === undefined || line.startsWith("@@")) {
      if (line.startsWith("@@")) {
        hunk = { header: line, lines: [] };
        file.hunks.push(hunk);
      } else if (line.startsWith("new file mode")) {
        file.status = "added";
      } else if (line.startsWith("deleted file mode")) {
        file.status = "deleted";
      } else if (line.startsWith("rename from ")) {
        file.previousPath = joinRepositoryPath(prefix, line.slice("rename from ".length));
        file.status = "renamed";
      } else if (line.startsWith("rename to ")) {
        file.path = joinRepositoryPath(prefix, line.slice("rename to ".length));
      } else if (line.startsWith("+++ ")) {
        const path = stripPrefix(line.slice(4));
        if (path !== null) file.path = joinRepositoryPath(prefix, path);
      } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
        file.binary = true;
      }
      continue;
    }
    if (
      line.startsWith(" ") ||
      line.startsWith("+") ||
      line.startsWith("-") ||
      line === "\\ No newline at end of file"
    ) {
      hunk.lines.push(line);
    } else if (line.length === 0) {
      // A blank context line loses its leading space in some patch writers.
      hunk.lines.push(" ");
    }
  }
  for (const draft of files) {
    // Trailing blank lines are the patch's own line ending, not content.
    for (const draftHunk of draft.hunks) {
      while (draftHunk.lines.at(-1) === " ") draftHunk.lines.pop();
    }
  }
  return files;
}

export function parseReviewDiff(input: {
  readonly diff: string;
  readonly repositories?: ReadonlyArray<ThreadTurnRepositoryDiff> | undefined;
}): ParsedReviewDiff {
  const drafts = [
    ...parsePatch(input.diff, ""),
    ...(input.repositories ?? []).flatMap((repository) =>
      parsePatch(repository.diff, repository.relativePath),
    ),
  ];
  let budget = MAX_REVIEW_HUNK_CHARS;
  let truncated = false;
  let nextHunk = 1;
  const files = drafts.map((draft): ChangeReviewFile => {
    let additions = 0;
    let deletions = 0;
    const hunks: Array<ChangeReviewHunk> = [];
    for (const raw of draft.hunks) {
      const hunkAdditions = raw.lines.filter((line) => line.startsWith("+")).length;
      const hunkDeletions = raw.lines.filter((line) => line.startsWith("-")).length;
      additions += hunkAdditions;
      deletions += hunkDeletions;
      const id = `h${nextHunk++}`;
      const cut = raw.lines.length > MAX_HUNK_LINES;
      const lines = (cut ? raw.lines.slice(0, MAX_HUNK_LINES) : raw.lines).join("\n");
      if (lines.length > budget) {
        truncated = true;
        continue;
      }
      budget -= lines.length;
      hunks.push({
        id,
        header: raw.header,
        lines,
        additions: hunkAdditions,
        deletions: hunkDeletions,
        ...(cut ? { truncated: true } : {}),
      });
    }
    return {
      path: draft.path,
      ...(draft.previousPath === undefined || draft.previousPath === draft.path
        ? {}
        : { previousPath: draft.previousPath }),
      status: draft.status,
      additions,
      deletions,
      ...(draft.binary ? { binary: true } : {}),
      hunks,
    };
  });
  return { files, truncated };
}

/** What a review's hash covers: every patch it was built from, and the prompt that reads them. */
export function reviewDiffMaterial(input: {
  readonly diff: string;
  readonly repositories?: ReadonlyArray<ThreadTurnRepositoryDiff> | undefined;
}) {
  return [
    `v${CHANGE_REVIEW_PROMPT_VERSION}\0`,
    input.diff,
    ...(input.repositories ?? []).map(
      (repository) => `\0${repository.relativePath}\0${repository.diff}`,
    ),
  ].join("");
}

const VISUAL_FILE = /\.(css|scss|sass|less|html|svg|png|jpe?g|gif|webp|ico)$/i;
const COMPONENT_FILE = /\.(tsx|jsx|vue|svelte|astro)$/i;

function fileKind(path: string): Pick<ChangeReviewChange, "kind" | "secondaryKind"> {
  if (classifyChangedFile(path) !== "code") return { kind: "minor" };
  if (VISUAL_FILE.test(path)) return { kind: "visual" };
  if (COMPONENT_FILE.test(path)) return { kind: "visual", secondaryKind: "logic" };
  return { kind: "logic" };
}

function fileTitle(file: ChangeReviewFile) {
  const name = file.path.split("/").at(-1) ?? file.path;
  switch (file.status) {
    case "added":
      return `Added ${name}`;
    case "deleted":
      return `Deleted ${name}`;
    case "renamed":
      return `Renamed ${file.previousPath?.split("/").at(-1) ?? name} to ${name}`;
    default:
      return `Updated ${name}`;
  }
}

export function fileChange(
  file: ChangeReviewFile,
  id: string,
  why: string,
  undescribed = false,
): ChangeReviewChange {
  return {
    id,
    ...(undescribed ? { undescribed } : {}),
    ...fileKind(file.path),
    title: fileTitle(file),
    why,
    details: [],
    parts: [
      {
        title: file.path,
        before: "",
        after: "",
        hunkIds: file.hunks.map((hunk) => hunk.id),
      },
    ],
  };
}
