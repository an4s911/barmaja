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
 * so typing and stepping never wait for a round trip, and dropped once the save lands.
 */
export const useChangeReviewPendingStore = create<{
  readonly pending: Readonly<Record<string, ChangeReviewSession>>;
  readonly set: (key: string, session: ChangeReviewSession) => void;
  readonly settle: (key: string, saved: ChangeReviewSession) => void;
}>()((set) => ({
  pending: {},
  set: (key, session) => set((state) => ({ pending: { ...state.pending, [key]: session } })),
  settle: (key, saved) =>
    set((state) => {
      if (state.pending[key] !== saved) return state;
      const { [key]: _saved, ...rest } = state.pending;
      return { pending: rest };
    }),
}));
