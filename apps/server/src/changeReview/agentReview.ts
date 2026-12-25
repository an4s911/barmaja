import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  ChangeReviewAgentFile,
  type ChangeReviewAgentChange,
  type ChangeReviewChange,
  type ChangeReviewFile,
  type ChangeReviewHunk,
  ChangeReviewImage,
  ChangeReviewKind,
  CHANGE_REVIEW_TEXT_LIMITS,
  type ChangeReviewSaveInput,
  ChangeReviewLink,
  ChangeReviewScreenChange,
  ChangeReviewTerm,
} from "@t3tools/contracts/changeReview";
import * as Schema from "effect/Schema";

import { fileChange } from "./changeReviewDiff.ts";

/** Barmaja: the review a thread's agent saves turn by turn, as stored with the thread. */
export const SavedAgentPart = Schema.Struct({
  title: TrimmedNonEmptyString,
  before: Schema.String,
  after: Schema.String,
  example: Schema.optionalKey(Schema.String),
  files: Schema.Array(
    Schema.Struct({
      ...ChangeReviewAgentFile.fields,
      pending: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  beforeImage: Schema.optionalKey(ChangeReviewImage),
  afterImage: Schema.optionalKey(ChangeReviewImage),
  beforeImageDark: Schema.optionalKey(ChangeReviewImage),
  afterImageDark: Schema.optionalKey(ChangeReviewImage),
  page: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  change: Schema.optionalKey(ChangeReviewScreenChange),
  linkedFrom: Schema.optionalKey(Schema.Array(ChangeReviewLink)),
  redirectsTo: Schema.optionalKey(Schema.String),
});
export type SavedAgentPart = typeof SavedAgentPart.Type;

export const SavedAgentChange = Schema.Struct({
  head: Schema.optionalKey(Schema.String),
  id: TrimmedNonEmptyString,
  kind: ChangeReviewKind,
  secondaryKind: Schema.optionalKey(Schema.Literals(["logic", "visual"])),
  title: TrimmedNonEmptyString,
  why: Schema.String,
  details: Schema.Array(Schema.String),
  terms: Schema.optionalKey(Schema.Array(ChangeReviewTerm)),
  parts: Schema.Array(SavedAgentPart),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  updateCount: NonNegativeInt,
});
export type SavedAgentChange = typeof SavedAgentChange.Type;

export const SavedAgentReview = Schema.Struct({
  mainBase: Schema.optionalKey(Schema.String),
  progressKey: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** The thread whose agent saved it last. */
  savedBy: Schema.optionalKey(ThreadId),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  nextId: NonNegativeInt,
  changes: Schema.Array(SavedAgentChange),
});
export type SavedAgentReview = typeof SavedAgentReview.Type;

/** A change as the agent sent it, with its screenshots already copied into attachments. */
export type ResolvedAgentChange = Omit<ChangeReviewAgentChange, "parts"> & {
  readonly parts: ReadonlyArray<SavedAgentPart>;
};

export type AgentSaveOutcome =
  | {
      readonly ok: true;
      readonly review: SavedAgentReview;
      readonly results: ReadonlyArray<{
        readonly id: string;
        readonly title: string;
        readonly status: "added" | "updated";
      }>;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Adds the agent's new changes at the end of the story and replaces updated ones in place. An
 * update counts once per call and sends the change back to unviewed through its update count.
 */
export function applyAgentSave(
  saved: SavedAgentReview | null,
  input: {
    readonly main?: MainBoundary | undefined;
    readonly title?: string | undefined;
    readonly changes: ReadonlyArray<ResolvedAgentChange>;
    readonly savedBy?: ThreadId | undefined;
  },
  now: string,
): AgentSaveOutcome {
  const known = new Set(saved?.changes.map((change) => change.id) ?? []);
  const unknown = input.changes.find((change) => change.id !== undefined && !known.has(change.id));
  if (unknown?.id !== undefined) {
    return {
      ok: false,
      message: `No saved change has id "${unknown.id}". Leave id out to add a new change.`,
    };
  }
  let nextId = saved?.nextId ?? 1;
  const changes = (saved?.changes ?? []).map((change) =>
    input.main && !change.head
      ? { ...change, head: input.main.head, parts: anchorParts(change.parts, input.main) }
      : change,
  );
  const results: Array<{ id: string; title: string; status: "added" | "updated" }> = [];
  for (const change of input.changes) {
    const content = {
      kind: change.kind,
      ...(change.secondaryKind === undefined || change.secondaryKind === change.kind
        ? {}
        : { secondaryKind: change.secondaryKind }),
      title: change.title.trim(),
      why: change.why.trim(),
      details: (change.details ?? []).map((detail) => detail.trim()).filter((detail) => detail),
      ...(change.terms === undefined || change.terms.length === 0
        ? {}
        : {
            terms: change.terms.map((term) => ({
              term: term.term.trim(),
              meaning: term.meaning.trim(),
            })),
          }),
      ...(input.main ? { head: input.main.head } : {}),
      parts: input.main ? anchorParts(change.parts, input.main) : change.parts,
    };
    const index = change.id === undefined ? -1 : changes.findIndex((item) => item.id === change.id);
    const existing = changes[index];
    if (existing !== undefined) {
      changes[index] = {
        ...content,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: now,
        updateCount: existing.updateCount + 1,
      };
      results.push({ id: existing.id, title: content.title, status: "updated" });
      continue;
    }
    const id = `a${nextId++}`;
    changes.push({ ...content, id, createdAt: now, updatedAt: now, updateCount: 0 });
    results.push({ id, title: content.title, status: "added" });
  }
  const title = input.title?.trim() || saved?.title;
  return {
    ok: true,
    review: {
      createdAt: saved?.createdAt ?? now,
      ...(input.main ? { mainBase: input.main.base } : {}),
      ...(saved?.progressKey ? { progressKey: saved.progressKey } : {}),
      updatedAt: now,
      ...(input.savedBy === undefined ? {} : { savedBy: input.savedBy }),
      ...(title ? { title } : {}),
      nextId,
      changes,
    },
    results,
  };
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function newSideRange(hunk: ChangeReviewHunk) {
  const match = HUNK_HEADER.exec(hunk.header);
  if (!match) return null;
  const start = Number(match[1]);
  const count = match[2] === undefined ? 1 : Number(match[2]);
  return { start, end: start + Math.max(count, 1) - 1 };
}

const normalizePath = (path: string) => path.replace(/\\/g, "/").replace(/^\.\//, "");

function matchFile(files: ReadonlyArray<ChangeReviewFile>, path: string) {
  const wanted = normalizePath(path);
  return (
    files.find((file) => file.path === wanted || file.previousPath === wanted) ??
    // The agent may name a path from a folder below the repository root.
    files.find((file) => file.path.endsWith(`/${wanted}`))
  );
}

/** The hunks of the current diff a saved part's files and lines point at. */
function partHunks(files: ReadonlyArray<ChangeReviewFile>, part: SavedAgentPart) {
  const ids: Array<string> = [];
  const paths: Array<string> = [];
  for (const ref of part.files) {
    const file = matchFile(files, ref.path);
    if (file === undefined) continue;
    paths.push(file.path);
    const lines = ref.lines ?? [];
    const overlapping =
      lines.length === 0
        ? file.hunks
        : file.hunks.filter((hunk) => {
            const range = newSideRange(hunk);
            return (
              range !== null &&
              lines.some((line) => line.start <= range.end && line.end >= range.start)
            );
          });
    // Lines that miss every hunk are a stale guess; show the whole file rather than nothing.
    for (const hunk of overlapping.length > 0 ? overlapping : file.hunks) ids.push(hunk.id);
  }
  return { ids, paths };
}

/**
 * The saved review against the source's current diff. Changes whose code is no longer in the
 * diff (pushed, merged or reverted) are hidden; edits no change describes show as extra changes
 * at the end. Null when no saved change is left to show.
 */
export function materializeAgentReview(
  saved: SavedAgentReview,
  files: ReadonlyArray<ChangeReviewFile>,
): {
  readonly changes: Array<ChangeReviewChange>;
  /** The diff's edits no saved change describes. */
  readonly uncovered: Array<ChangeReviewFile>;
} | null {
  const coveredHunks = new Set<string>();
  const coveredPaths = new Set<string>();
  const changes: Array<ChangeReviewChange> = [];
  for (const change of saved.changes) {
    const parts = change.parts.flatMap((part) => {
      const { ids, paths } = partHunks(files, part);
      if (ids.length === 0 && paths.length === 0) return [];
      for (const id of ids) coveredHunks.add(id);
      for (const path of paths) coveredPaths.add(path);
      return [
        {
          title: part.title,
          before: part.before,
          after: part.after,
          ...(part.example === undefined ? {} : { example: part.example }),
          hunkIds: [...new Set(ids)],
          ...(part.beforeImage === undefined ? {} : { beforeImage: part.beforeImage }),
          ...(part.afterImage === undefined ? {} : { afterImage: part.afterImage }),
          ...(part.beforeImageDark === undefined ? {} : { beforeImageDark: part.beforeImageDark }),
          ...(part.afterImageDark === undefined ? {} : { afterImageDark: part.afterImageDark }),
          ...(part.page === undefined ? {} : { page: part.page }),
          ...(part.label === undefined ? {} : { label: part.label }),
          ...(part.change === undefined ? {} : { change: part.change }),
          ...(part.linkedFrom === undefined ? {} : { linkedFrom: part.linkedFrom }),
          ...(part.redirectsTo === undefined ? {} : { redirectsTo: part.redirectsTo }),
        },
      ];
    });
    if (parts.length === 0) continue;
    changes.push({
      id: change.id,
      kind: change.kind,
      ...(change.secondaryKind === undefined ? {} : { secondaryKind: change.secondaryKind }),
      title: change.title,
      why: change.why,
      details: change.details,
      ...(change.terms === undefined ? {} : { terms: change.terms }),
      ...(change.updateCount > 0
        ? { updates: { count: change.updateCount, lastAt: change.updatedAt } }
        : {}),
      parts,
    });
  }
  if (changes.length === 0) return null;
  const uncoveredFiles: Array<ChangeReviewFile> = [];
  let extra = 0;
  for (const file of files) {
    const left = file.hunks.filter((hunk) => !coveredHunks.has(hunk.id));
    // Hunkless files (binary, rename only) count as covered when a part names their path.
    const uncovered = file.hunks.length > 0 ? left.length > 0 : !coveredPaths.has(file.path);
    if (!uncovered) continue;
    uncoveredFiles.push({ ...file, hunks: left });
    extra += 1;
    changes.push(
      fileChange(
        { ...file, hunks: left },
        `c${extra}`,
        "These edits are not described by the saved review.",
        true,
      ),
    );
  }
  return { changes, uncovered: uncoveredFiles };
}

/** Fields over the reviewer's limits, named so the agent can shorten exactly those. */
export function overLimitFields(input: ChangeReviewSaveInput): Array<string> {
  const limits = CHANGE_REVIEW_TEXT_LIMITS;
  const over: Array<string> = [];
  const check = (field: string, value: string | undefined, max: number) => {
    const length = value?.trim().length ?? 0;
    if (length > max) over.push(`${field} (${length} characters, limit ${max})`);
  };
  check("title", input.title, limits.title);
  input.changes.forEach((change, changeIndex) => {
    const at = `changes[${changeIndex}]`;
    check(`${at}.title`, change.title, limits.title);
    check(`${at}.why`, change.why, limits.why);
    change.details?.forEach((detail, index) =>
      check(`${at}.details[${index}]`, detail, limits.detail),
    );
    change.terms?.forEach((term, index) => {
      check(`${at}.terms[${index}].term`, term.term, limits.term);
      check(`${at}.terms[${index}].meaning`, term.meaning, limits.meaning);
    });
    change.parts.forEach((part, partIndex) => {
      const partAt = `${at}.parts[${partIndex}]`;
      check(`${partAt}.title`, part.title, limits.title);
      check(`${partAt}.before`, part.before, limits.before);
      check(`${partAt}.after`, part.after, limits.after);
      check(`${partAt}.example`, part.example, limits.example);
      check(`${partAt}.label`, part.label, limits.label);
      part.linkedFrom?.forEach((link, linkIndex) => {
        check(`${partAt}.linkedFrom[${linkIndex}].where`, link.where, limits.where);
        check(`${partAt}.linkedFrom[${linkIndex}].linkText`, link.linkText, limits.linkText);
      });
    });
  });
  return over;
}

/** Pages must be paths like /pricing: the review shows them as routes, and a domain says nothing. */
export function notPathPages(input: ChangeReviewSaveInput): Array<string> {
  return input.changes.flatMap((change, changeIndex) =>
    change.parts.flatMap((part, partIndex) => {
      const at = `changes[${changeIndex}].parts[${partIndex}]`;
      const pages: Array<[string, string | undefined]> = [
        [`${at}.page`, part.page],
        [`${at}.redirectsTo`, part.redirectsTo],
        ...(part.linkedFrom ?? []).map((link, index): [string, string] => [
          `${at}.linkedFrom[${index}].page`,
          link.page,
        ]),
      ];
      return pages.flatMap(([field, value]) =>
        value === undefined || value.trim().startsWith("/") ? [] : [`${field} ("${value}")`],
      );
    }),
  );
}

export interface MainBoundary {
  readonly head: string;
  readonly base: string;
  readonly files: ReadonlyArray<ChangeReviewFile>;
  readonly pending: ReadonlySet<string>;
  readonly pushedAt?: number;
  readonly remaining: ReadonlyMap<string, (path: string, pending: boolean) => boolean>;
}

function anchorParts(parts: SavedAgentChange["parts"], main: MainBoundary) {
  return parts.map((part) => ({
    ...part,
    files: part.files.map((ref) => {
      const path = matchFile(main.files, ref.path)?.path ?? ref.path;
      return { ...ref, path, ...(main.pending.has(path) ? { pending: true } : {}) };
    }),
  }));
}

export function currentMainReview(saved: SavedAgentReview | null, main: MainBoundary) {
  if (!saved || saved.mainBase === main.base) return saved;
  let trimmed = main.pushedAt !== undefined && Date.parse(saved.createdAt) < main.pushedAt;
  const changes = saved.changes.flatMap((change) => {
    if (change.head === undefined) {
      if (main.pushedAt !== undefined && Date.parse(change.updatedAt) < main.pushedAt) {
        trimmed = true;
        return [];
      }
      return [change];
    }
    const keep = main.remaining.get(change.head);
    if (!keep) return [change];
    const parts = change.parts.flatMap((part) => {
      const files = part.files.filter((ref) => keep(ref.path, ref.pending === true));
      if (files.length !== part.files.length) trimmed = true;
      return files.length ? [{ ...part, files }] : [];
    });
    return parts.length ? [{ ...change, parts }] : [];
  });
  if (!trimmed) return saved;
  if (!changes.length) return null;
  // A partial push also changes the grouped steps, so start a fresh progress key.
  const { title: _title, ...rest } = saved;
  return { ...rest, changes, progressKey: `${saved.createdAt}-${main.base}` };
}
