import type {
  ChangeReviewChange,
  ChangeReviewFile,
  ChangeReviewHunk,
  ChangeReviewModelOutput,
  ThreadTurnRepositoryDiff,
} from "@t3tools/contracts";
import { classifyChangedFile } from "@t3tools/shared/changedFileKind";

// Bounds what one review sends over the socket; the diff panel still shows everything.
const MAX_HUNK_LINES = 400;
const MAX_REVIEW_HUNK_CHARS = 1_500_000;
// Bounds the patch a cheap model reads; hunks past it are listed by header only.
const MAX_PROMPT_PATCH_CHARS = 60_000;
const MAX_PROMPT_HUNK_LINES = 80;
// Part of every review's hash, so a prompt change regenerates reviews instead of reusing old ones.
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

export function buildChangeReviewPrompt(input: {
  readonly files: ReadonlyArray<ChangeReviewFile>;
  readonly threadTitle: string;
  readonly request: string;
}) {
  let budget = MAX_PROMPT_PATCH_CHARS;
  const hunkSections: Array<string> = [];
  for (const file of input.files) {
    const name =
      file.previousPath === undefined ? file.path : `${file.previousPath} → ${file.path}`;
    hunkSections.push(`### ${name} (${file.status}, +${file.additions} −${file.deletions})`);
    if (file.binary) hunkSections.push("(binary file)");
    for (const hunk of file.hunks) {
      const lines = hunk.lines.split("\n");
      const body =
        lines.length > MAX_PROMPT_HUNK_LINES
          ? [
              ...lines.slice(0, MAX_PROMPT_HUNK_LINES),
              `… ${lines.length - MAX_PROMPT_HUNK_LINES} more lines`,
            ].join("\n")
          : hunk.lines;
      if (body.length > budget) {
        hunkSections.push(
          `[${hunk.id}] ${hunk.header} (body omitted: +${hunk.additions} −${hunk.deletions})`,
        );
        continue;
      }
      budget -= body.length;
      hunkSections.push(`[${hunk.id}] ${hunk.header}\n${body}`);
    }
  }
  return [
    "You help a person review code that a coding agent wrote. Split the diff below into the logical changes a reviewer should read, in story order: the change that makes the others possible comes first.",
    "Write for someone who uses the product but did not read the code. Use plain, short sentences. No marketing words.",
    "",
    "Plain language rule: change titles, part titles, before, after and example describe what the app or the user does, in everyday words. Never write function, file, component, variable, type or config key names, and never write code or calls like name(args). The code is shown next to your text, so do not repeat it.",
    'Bad part title: "holdTargets in bottomBar.ts". Good part title: "Holding a tab offers the other screen".',
    'Bad after: "holdTargets returns the other of Month and Owes." Good after: "Holding «Month» offers «Owes», and holding «Owes» offers «Month»."',
    "Bad example: \"holdTargets('month', true) gives ['owes']\". Good example: \"Holding «Month» shows «Owes». With «Owes» turned off, holding «Month» shows nothing.\"",
    "Wrap the exact name of a thing the user sees in «» (guillemets): a button, field, setting, tab, screen or menu label, written as it appears on screen. Only user-facing names, never code names, and never whole phrases.",
    'Bad: "Adds a Between moves field" and "Adds i buttons to the timer". Good: "Adds a «Between moves» field" and "Adds «i» buttons to the timer".',
    "",
    "Return a JSON object with keys: title, changes.",
    "- title: a short name for the whole piece of work (at most 8 words).",
    "- changes: an array. Each change has keys kind, secondaryKind, title, why, details, parts.",
    '  - kind: "logic" (changes how the app behaves: rules, data, results), "visual" (changes what the user sees on screen) or "minor".',
    '  - Use "minor" for anything that does not by itself change behaviour or what the user sees: wiring and plumbing, imports, renames, moving code, types, tests, config, version bumps, formatting, generated files, comments, and glue that only connects a change already described in another change. When a change only hooks up something another change built, it is minor.',
    '  - secondaryKind: "logic" or "visual" when the change is also the other kind, otherwise null.',
    "  - title: what changed for the user or the app, as a short sentence in past tense (at most 10 words).",
    '  - why: one sentence saying why, starting with "So" or "Because". Empty string if the diff does not say.',
    "  - details: 0 to 3 short facts a reviewer should know (edge cases, what stays the same), in the same plain language.",
    "  - parts: 1 to 4 sub-changes. Each has keys title, before, after, example, hunks.",
    "    - title: what this sub-change does, in plain words (at most 8 words).",
    "    - before / after: one or two sentences on what the app or user did before and does after. Empty strings for a new or deleted thing when one side has nothing to say.",
    "    - example: a concrete scenario a person could try, with real values from the diff, or null.",
    '    - hunks: the ids of the hunks (like "h3") that make this sub-change. Every hunk id should appear in exactly one part.',
    "Group hunks from different files together when they serve one purpose. Keep minor changes separate from logic and visual changes, and keep the main changes few.",
    "",
    `Thread: ${input.threadTitle}`,
    ...(input.request.trim().length === 0
      ? []
      : ["What the user asked the agent:", input.request.trim(), ""]),
    "Diff, with hunk ids in brackets:",
    hunkSections.join("\n"),
  ].join("\n");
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

export function fileChange(file: ChangeReviewFile, id: string, why: string): ChangeReviewChange {
  return {
    id,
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

const byMinorLast = (left: ChangeReviewChange, right: ChangeReviewChange) =>
  Number(left.kind === "minor") - Number(right.kind === "minor");

/** One change per file, used when the model gave no usable answer. */
export function fallbackChanges(files: ReadonlyArray<ChangeReviewFile>) {
  return files.map((file, index) => fileChange(file, `c${index + 1}`, "")).toSorted(byMinorLast);
}

/**
 * Keeps the model's grouping but trusts only the diff: unknown hunk ids are dropped, a hunk
 * belongs to its first part only, and hunks the model skipped are shown as extra changes so
 * nothing the agent wrote is hidden from the reviewer.
 */
export function normalizeModelChanges(
  output: ChangeReviewModelOutput,
  files: ReadonlyArray<ChangeReviewFile>,
): Array<ChangeReviewChange> {
  const known = new Set(files.flatMap((file) => file.hunks.map((hunk) => hunk.id)));
  const used = new Set<string>();
  const changes: Array<ChangeReviewChange> = [];
  for (const change of output.changes) {
    const title = change.title.trim();
    if (title.length === 0) continue;
    const parts = change.parts.flatMap((part) => {
      const hunkIds = part.hunks
        .map((id) => id.trim().replace(/^\[|\]$/g, ""))
        .filter((id) => known.has(id) && !used.has(id));
      for (const id of hunkIds) used.add(id);
      const partTitle = part.title.trim();
      const before = part.before.trim();
      const after = part.after.trim();
      const example = part.example?.trim() ?? "";
      if (hunkIds.length === 0 && before.length === 0 && after.length === 0) return [];
      return [
        {
          title: partTitle.length > 0 ? partTitle : title,
          before,
          after,
          ...(example.length > 0 ? { example } : {}),
          hunkIds,
        },
      ];
    });
    if (parts.length === 0) continue;
    changes.push({
      id: `c${changes.length + 1}`,
      kind: change.kind,
      ...(change.secondaryKind === null || change.secondaryKind === change.kind
        ? {}
        : { secondaryKind: change.secondaryKind }),
      title,
      why: change.why.trim(),
      details: change.details.map((detail) => detail.trim()).filter((detail) => detail.length > 0),
      parts,
    });
  }
  if (changes.length === 0) return [];
  for (const file of files) {
    const left = file.hunks.filter((hunk) => !used.has(hunk.id));
    // A file without hunks (binary, rename only) has nothing a part could name, so it shows here.
    if (left.length === 0 && file.hunks.length > 0) continue;
    changes.push(
      fileChange(
        { ...file, hunks: left },
        `c${changes.length + 1}`,
        "These edits were not part of any change above.",
      ),
    );
  }
  return changes.toSorted(byMinorLast);
}
