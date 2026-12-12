import { create } from "zustand";

import type { ChangeReviewSession } from "./changeReview.logic";

/** The source each project's panel shows; absent shows the list. */
export const useChangeReviewPanelStore = create<{
  readonly selected: Readonly<Record<string, string>>;
  readonly select: (panelKey: string, sourceKey: string | null) => void;
}>()((set) => ({
  selected: {},
  select: (panelKey, sourceKey) =>
    set((state) => {
      const { [panelKey]: _previous, ...rest } = state.selected;
      return { selected: sourceKey === null ? rest : { ...rest, [panelKey]: sourceKey } };
    }),
}));

/**
 * Progress changed here but not confirmed by the server yet. It is shown over the server's copy,
 * so typing and stepping never wait for a round trip. A save's response can arrive before the
 * server's copy updates, so a saved entry is dropped only once the server's copy matches it.
 */
export type PendingChangeReviewProgress = {
  readonly session: ChangeReviewSession;
  readonly saved: boolean;
};

export const useChangeReviewPendingStore = create<{
  readonly pending: Readonly<Record<string, PendingChangeReviewProgress>>;
  readonly set: (key: string, session: ChangeReviewSession) => void;
  readonly settle: (key: string, saved: ChangeReviewSession) => void;
  readonly drop: (key: string, entry: PendingChangeReviewProgress) => void;
}>()((set) => ({
  pending: {},
  set: (key, session) =>
    set((state) => ({ pending: { ...state.pending, [key]: { session, saved: false } } })),
  settle: (key, saved) =>
    set((state) => {
      const entry = state.pending[key];
      if (entry === undefined || entry.session !== saved) return state;
      return { pending: { ...state.pending, [key]: { ...entry, saved: true } } };
    }),
  drop: (key, entry) =>
    set((state) => {
      if (state.pending[key] !== entry) return state;
      const { [key]: _dropped, ...rest } = state.pending;
      return { pending: rest };
    }),
}));

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, entry]) => entry !== undefined)
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([key, entry]) => [key, canonical(entry)]),
        )
      : value;

/** Whether two progress copies hold the same data; the server's may order keys differently. */
export function sameChangeReviewProgress(left: ChangeReviewSession, right: ChangeReviewSession) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}
