import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";
import { ListChecks } from "lucide-react";
import { createContext, useContext } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import type { useRightPanelActions } from "../chat/useRightPanelActions";

export const ReviewProject = createContext<ProjectId | null>(null);
export const OpenReview = createContext<(() => void) | undefined>(undefined);

export function useReviewActions(
  input: Parameters<typeof useRightPanelActions>[0],
  close: () => void,
) {
  const {
    activeThreadRef,
    activeProject,
    serverSettings,
    isServerThread,
    rightPanelOpen,
    activeRightPanelSurface,
  } = input;
  const enabled = serverSettings?.changeReviewEnabled === true;
  const open = useStableCallback(() => {
    if (activeThreadRef && activeProject && enabled) {
      useRightPanelStore.getState().open(activeThreadRef, "change-review");
    }
  });
  return {
    enabled,
    add: isServerThread && enabled && activeProject !== null ? open : undefined,
    toggle: () => {
      if (rightPanelOpen && activeRightPanelSurface?.kind === "change-review") close();
      else open();
    },
  };
}

export const reviewTab = { label: msg("Change review"), icon: ListChecks };

export function useReviewItems() {
  const onClick = useContext(OpenReview);
  return onClick
    ? ([
        {
          ...reviewTab,
          description: msg("Walk through what changed in this project, step by step."),
          shortcut: "R",
          available: true,
          disabledReason: "",
          onClick,
        },
      ] as const)
    : [];
}
