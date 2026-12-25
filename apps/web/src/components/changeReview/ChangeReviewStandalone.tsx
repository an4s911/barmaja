import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { FolderIcon, ListChecksIcon } from "lucide-react";
import { useState } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { useProjects, useServerConfigs } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { ChangeReviewPanel } from "./ChangeReviewPanel";

const PROJECT_KEY = "barmaja:change-review-page:project";

/** Barmaja: the standalone page: pick a project, then review its changes; no app shell. */
export function ChangeReviewStandalone() {
  const gt = useGT();
  // Subscribing starts the theme's device-mode listener, so the page follows the device live.
  useRenderedAppearance();
  const environmentId = usePrimaryEnvironmentId();
  const serverConfigs = useServerConfigs();
  const scratchRoot =
    environmentId === null
      ? null
      : (serverConfigs.get(environmentId)?.scratchWorkspaceRoot ?? null);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !isScratchProject(project, scratchRoot),
  );
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(PROJECT_KEY));
  const project = projects.find((candidate) => candidate.id === chosen) ?? null;
  const choose = (projectId: ProjectId) => {
    localStorage.setItem(PROJECT_KEY, projectId);
    setChosen(projectId);
  };

  return (
    <main className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      {project === null ? (
        <header className="flex h-10 shrink-0 items-center gap-2 border-b ps-3 pe-1.5">
          <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-semibold">
            <T>Change review</T>
          </span>
        </header>
      ) : null}
      {environmentId === null ? (
        <div className="grid flex-1 place-items-center">
          <Spinner />
        </div>
      ) : project === null ? (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-1 px-2 py-3">
            <h1 className="px-2 pb-2 text-sm font-medium text-muted-foreground">
              <T>Pick a project to review</T>
            </h1>
            {projects.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                // A list row that opens the project, not a button look.
                className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-2 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => choose(candidate.id)}
              >
                <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">{candidate.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {candidate.workspaceRoot}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </ScrollArea>
      ) : (
        <ChangeReviewPanel
          key={project.id}
          environmentId={environmentId}
          projectId={project.id}
          threadRef={null}
          standalone
          title={
            <Select
              value={project.id}
              onValueChange={(value) => {
                if (typeof value === "string") choose(value as ProjectId);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Project`} className="min-w-0 flex-1">
                <SelectValue>{project.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {projects.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      )}
    </main>
  );
}
