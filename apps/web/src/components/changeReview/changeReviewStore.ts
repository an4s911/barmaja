import type { ChangeReview } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { type ChangeReviewSession, EMPTY_CHANGE_REVIEW_SESSION } from "./changeReview.logic";

// Sessions are keyed by environment, thread and diff hash, so a new diff starts a new review.
const MAX_SESSIONS = 20;

interface ChangeReviewStore {
  readonly sessions: Readonly<Record<string, ChangeReviewSession & { readonly touchedAt: number }>>;
  readonly update: (
    key: string,
    change: (session: ChangeReviewSession) => Partial<ChangeReviewSession>,
  ) => void;
}

export function changeReviewSessionKey(environmentId: string, threadId: string, diffHash: string) {
  return `${environmentId}:${threadId}:${diffHash}`;
}

export const useChangeReviewStore = create<ChangeReviewStore>()(
  persist(
    (set) => ({
      sessions: {},
      update: (key, change) =>
        set((state) => {
          const previous = state.sessions[key] ?? EMPTY_CHANGE_REVIEW_SESSION;
          const next = { ...previous, ...change(previous), touchedAt: Date.now() };
          const entries = Object.entries({ ...state.sessions, [key]: next })
            .toSorted(([, left], [, right]) => right.touchedAt - left.touchedAt)
            .slice(0, MAX_SESSIONS);
          return { sessions: Object.fromEntries(entries) };
        }),
    }),
    {
      name: "barmaja:change-review:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
      partialize: (state) => ({ sessions: state.sessions }),
    },
  ),
);

export type ChangeReviewLoad =
  | { readonly status: "loading"; readonly generating?: boolean }
  | { readonly status: "ready"; readonly review: ChangeReview }
  | { readonly status: "error"; readonly message: string };

// Loaded reviews hold their diff hunks, so only the last few stay in memory.
const MAX_LOADED_REVIEWS = 4;

/** The last review loaded per thread, so reopening one shows it while it is checked again. */
export const useChangeReviewLoadStore = create<{
  readonly loads: ReadonlyArray<readonly [string, ChangeReviewLoad]>;
  readonly setLoad: (threadKey: string, load: ChangeReviewLoad) => void;
}>()((set) => ({
  loads: [],
  setLoad: (threadKey, load) =>
    set((state) => ({
      loads: [
        [threadKey, load] as const,
        ...state.loads.filter(([key]) => key !== threadKey),
      ].slice(0, MAX_LOADED_REVIEWS),
    })),
}));
