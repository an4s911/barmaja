import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { toastManager } from "../ui/toast";

type Shell = NonNullable<ReturnType<typeof useQuietThreadShell>>;

/**
 * Barmaja: the thread that gets this review's requests. The thread open beside the review wins;
 * without one, the project's chosen thread, then the thread that saved the review. Never a new one.
 */
export function useRequestTarget({
  environmentId,
  projectId,
  threadRef,
  savedBy,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadRef: ScopedThreadRef | null;
  savedBy: ThreadId | undefined;
}) {
  const resolve = useMessages();
  const project = useEnvironmentQuery(
    reviewEnvironment.changeReviewProject({ environmentId, input: { projectId } }),
    resolve,
  );
  const open = useQuietThreadShell(threadRef);
  const shells = useQuietThreadShells();
  const live = (threadId: ThreadId | null | undefined): Shell | null =>
    threadId == null
      ? null
      : (shells.find(
          (shell) =>
            shell.environmentId === environmentId &&
            shell.id === threadId &&
            shell.archivedAt === null,
        ) ?? null);
  const chosen = project.data?.requestThreadId ?? null;
  if (threadRef !== null) return { shell: open, via: "open" as const, chosen };
  const fromSetting = live(chosen);
  if (fromSetting !== null) return { shell: fromSetting, via: "setting" as const, chosen };
  const fromSave = live(savedBy);
  if (fromSave !== null) return { shell: fromSave, via: "saved" as const, chosen };
  return { shell: null, via: "none" as const, chosen };
}

/** Picks the project's request thread: this project's threads first, then other projects'. */
export function RequestThreadPicker({
  environmentId,
  projectId,
  current,
  label,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  current: ThreadId | null;
  label: string;
}) {
  const gt = useGT();
  const m = useStableCallback(useMessages());
  const [open, setOpen] = useState(false);
  const [others, setOthers] = useState(false);
  const shells = useQuietThreadShells();
  const projects = useProjects();
  const setCommand = useAtomCommand(reviewEnvironment.changeReviewSetRequestThread, {
    reportFailure: false,
  });
  const live = shells
    .filter((shell) => shell.environmentId === environmentId && shell.archivedAt === null)
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const own = live.filter((shell) => shell.projectId === projectId);
  const rest = live.filter((shell) => shell.projectId !== projectId);
  const projectTitle = (id: ProjectId) =>
    projects.find((project) => project.environmentId === environmentId && project.id === id)
      ?.title ?? "";
  const choose = async (threadId: ThreadId | null) => {
    setOpen(false);
    const result = await setCommand({ environmentId, input: { projectId, threadId } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("The thread could not be chosen")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Try again in a moment.")),
      });
    }
  };
  const row = (shell: Shell, withProject: boolean) => (
    <button
      key={shell.id}
      type="button"
      // A list row that picks the thread, not a button look.
      className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent aria-pressed:bg-accent"
      aria-pressed={shell.id === current}
      onClick={() => void choose(shell.id)}
    >
      <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{shell.title}</span>
      {withProject ? (
        <span className="max-w-32 shrink-0 truncate text-xs text-muted-foreground">
          {projectTitle(shell.projectId)}
        </span>
      ) : null}
    </button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" className="min-w-0 max-w-full" />}>
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon className="shrink-0" />
      </PopoverTrigger>
      <PopoverPopup className="w-80" side="bottom" align="start">
        {current === null ? null : (
          <div className="mb-1 border-b pb-1">
            <button
              type="button"
              // A list row that clears the choice, not a button look.
              className="flex min-h-10 w-full items-center rounded-md px-2 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent"
              onClick={() => void choose(null)}
            >
              {gt`Use the thread that saved the review`}
            </button>
          </div>
        )}
        <ScrollArea className="max-h-80">
          <div className="flex flex-col gap-0.5">
            {own.length === 0 ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">
                <T>This project has no threads.</T>
              </p>
            ) : (
              own.map((shell) => row(shell, false))
            )}
            {others ? (
              rest.map((shell) => row(shell, true))
            ) : rest.length > 0 ? (
              <button
                type="button"
                // A list row that shows more rows, not a button look.
                className="flex min-h-10 w-full items-center rounded-md px-2 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent"
                onClick={() => setOthers(true)}
              >
                <T>Other projects…</T>
              </button>
            ) : null}
          </div>
        </ScrollArea>
      </PopoverPopup>
    </Popover>
  );
}
