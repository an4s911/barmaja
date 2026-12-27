import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

const POLL_MS = 30 * 60 * 1000;
const STALE_CHECK_MS = 60 * 1000;

function conflictIssuesUrl(): string {
  const repository = import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY?.trim() || "an4s911/barmaja";
  return `https://api.github.com/repos/${repository}/issues?labels=sync-conflict&state=open&per_page=1`;
}

async function fetchConflictIssueUrl(): Promise<string | null> {
  try {
    const response = await fetch(conflictIssuesUrl(), {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) return null;
    const issues: unknown = await response.json();
    if (!Array.isArray(issues)) return null;
    const url: unknown = issues[0]?.html_url;
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

// One shared poll: the dot moves between the update button and its own button as update states change,
// and remounting must not refetch from GitHub's rate-limited API.
let issueUrl: string | null = null;
let lastCheckedAt = 0;
const listeners = new Set<() => void>();
let staleTimer: number | undefined;

function checkIfStale() {
  if (Date.now() - lastCheckedAt < POLL_MS) return;
  lastCheckedAt = Date.now();
  void fetchConflictIssueUrl().then((url) => {
    if (url === issueUrl) return;
    issueUrl = url;
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    checkIfStale();
    staleTimer = window.setInterval(checkIfStale, STALE_CHECK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.clearInterval(staleTimer);
  };
}

const subscribeNever = () => () => {};

function useConflictIssueUrl(): string | null {
  const enabled = useClientSettings((settings) => settings.forkSyncWarningsEnabled);
  const active = isElectron && enabled;
  return useSyncExternalStore(active ? subscribe : subscribeNever, () =>
    active ? issueUrl : null,
  );
}

/**
 * Fork-only, for the fork's maintainer: a yellow dot while the upstream sync has an open conflict issue.
 * Sits on the update button when it shows, else (`standalone`) takes its place as its own button.
 * Opt in under Settings → Barmaja in the desktop app.
 */
export function ForkSyncConflictDot({ standalone = false }: { standalone?: boolean }) {
  const gt = useGT();
  const url = useConflictIssueUrl();
  if (url === null) return null;
  const label = gt`Upstream sync conflict`;
  const open = () => void window.desktopBridge?.openExternal(url);

  if (standalone) {
    return (
      <SidebarMenuItem data-sidebar-update="" className="ms-auto shrink-0">
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton aria-label={label} onClick={open} size="icon">
              <span aria-hidden className="size-2.5 rounded-full bg-warning" />
            </SidebarMenuButton>
          }
          label={label}
        />
      </SidebarMenuItem>
    );
  }
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          className="absolute top-0 right-0 z-10 size-2.5 cursor-pointer rounded-full bg-warning ring-2 ring-sidebar"
          onClick={open}
        />
      }
      label={label}
    />
  );
}
