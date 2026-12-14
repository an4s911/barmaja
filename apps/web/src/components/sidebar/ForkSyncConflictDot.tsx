import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";

const POLL_MS = 30 * 60 * 1000;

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

/**
 * Fork-only, for the fork's maintainer: a yellow dot on the update button while the upstream sync has an open conflict issue.
 * Hidden opt-in: set `forkSyncWarningsEnabled: true` in the desktop client-settings.json.
 */
export function ForkSyncConflictDot() {
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.forkSyncWarningsEnabled);
  const [issueUrl, setIssueUrl] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the fork's GitHub issues
  useEffect(() => {
    if (!isElectron || !enabled) return;
    let cancelled = false;
    const check = () =>
      void fetchConflictIssueUrl().then((url) => {
        if (!cancelled) setIssueUrl(url);
      });
    check();
    const interval = window.setInterval(check, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [enabled]);

  if (!enabled || issueUrl === null) return null;
  return (
    <button
      type="button"
      aria-label={gt`Upstream sync conflict. Open the issue.`}
      className="absolute top-0 right-0 z-10 size-2.5 cursor-pointer rounded-full bg-warning ring-2 ring-sidebar"
      onClick={() => void window.desktopBridge?.openExternal(issueUrl)}
    />
  );
}
