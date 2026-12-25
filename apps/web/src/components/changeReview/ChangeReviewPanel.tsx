import { reviewQuote } from "@t3tools/shared/changeReviewMessage";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ChangeReviewSource } from "@t3tools/contracts/changeReview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleXIcon,
  EyeIcon,
  FlagIcon,
  FolderGit2Icon,
  GitBranchIcon,
  ListChecksIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn, newMessageId } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ChangeReviewFlow, flushChangeReviewSaves, UncommittedDot } from "./ChangeReviewFlow";
import { ChangeReviewPhoneButton } from "./ChangeReviewPhoneButton";
import { RequestThreadPicker, useRequestTarget } from "./ChangeReviewRequestTarget";
import { useChangeReviewPanelStore } from "./changeReviewStore";
import { useChangeReviewEnabled } from "./useChangeReviewEnabled";

/** The right-panel surface: a project's changes to review, then one of them step by step. */
export function ChangeReviewPanel({
  environmentId,
  projectId,
  threadRef,
  standalone = false,
  title,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  threadRef: ScopedThreadRef | null;
  standalone?: boolean;
  /** Replaces the "Change review" heading of the list of changes. */
  title?: ReactNode;
}) {
  const gt = useGT();
  const enabled = useChangeReviewEnabled(environmentId);
  const panelKey = `${environmentId}:${projectId ?? ""}`;
  const selected = useChangeReviewPanelStore((state) => state.selected[panelKey] ?? null);
  const select = (sourceKey: string | null, listScrollTop?: number) =>
    useChangeReviewPanelStore.getState().select(panelKey, sourceKey, listScrollTop);
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      {!enabled ? (
        <PanelNotice
          title={gt`Change review is off`}
          body={gt`Turn it on in Settings, under Barmaja, to review this project's changes here.`}
        />
      ) : projectId === null ? (
        <PanelNotice title={gt`No project`} body={gt`Change review needs a thread in a project.`} />
      ) : (
        <ProjectReview
          selected={selected}
          key={panelKey}
          environmentId={environmentId}
          projectId={projectId}
          panelKey={panelKey}
          threadRef={threadRef}
          standalone={standalone}
          title={title}
          onSelect={select}
        />
      )}
    </div>
  );
}

function ProjectReview({
  selected,
  environmentId,
  projectId,
  panelKey,
  threadRef,
  standalone,
  title,
  onSelect,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  panelKey: string;
  threadRef: ScopedThreadRef | null;
  standalone: boolean;
  title: ReactNode;
  selected: string | null;
  onSelect: (sourceKey: string | null, listScrollTop?: number) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const m = useStableCallback(resolve);
  const query = useEnvironmentQuery(
    reviewEnvironment.changeReviewProject({ environmentId, input: { projectId } }),
    resolve,
  );
  const canOperate = useAtomValue(
    reviewEnvironment.changeReviewRefresh.permissionAtom(environmentId),
  );
  const refreshCommand = useAtomCommand(reviewEnvironment.changeReviewRefresh, {
    reportFailure: false,
  });
  const removeCommand = useAtomCommand(reviewEnvironment.changeReviewRemovePullRequest, {
    reportFailure: false,
  });
  const prepareCommand = useAtomCommand(reviewEnvironment.changeReviewPrepareFeedback, {
    reportFailure: false,
  });
  const markSentCommand = useAtomCommand(reviewEnvironment.changeReviewMarkFeedbackSent, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [refreshing, setRefreshing] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [sending, setSending] = useState(false);
  const shells = useQuietThreadShells();
  const state = query.data;
  const sources = state?.sources ?? [];
  // Feedback goes to the open thread, or the one chosen under "Requests go to"; never a guess.
  const target = useRequestTarget({ environmentId, projectId, threadRef, savedBy: undefined });
  const unsent = sources.filter((source) => source.unsentFeedback).length;
  const lastOpened = useChangeReviewPanelStore((store) => store.lastOpened[panelKey] ?? null);
  const listRef = useRef<HTMLDivElement>(null);
  const viewport = () => listRef.current?.closest('[data-slot="scroll-area-viewport"]') ?? null;
  const ready = state !== null && selected === null;
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const updateSearch = (value: string) => {
    setSearch(value);
    const element = viewport();
    if (element) element.scrollTop = 0;
  };
  const clearSearch = () => {
    updateSearch("");
    searchRef.current?.focus();
  };

  // Freeze each row's group and place across visits to a source, while its counter stays live:
  // the steps left to view when first seen, or -1 without a saved review (last in To view).
  const [toView, setToView] = useState(() => new Map<string, number>());
  if (sources.some((source) => !toView.has(source.key))) {
    setToView(
      new Map(
        sources.map((source) => [
          source.key,
          toView.get(source.key) ?? (source.review === "none" ? -1 : source.unviewed),
        ]),
      ),
    );
  }
  const leftToView = (source: ChangeReviewSource) => toView.get(source.key) ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the scrolled list back where the reviewer left it once its rows are on screen
  useEffect(() => {
    const top = useChangeReviewPanelStore.getState().scrollTop[panelKey];
    const element = listRef.current?.closest('[data-slot="scroll-area-viewport"]');
    if (ready && top !== undefined && element) element.scrollTop = top;
  }, [ready, panelKey, listRef]);

  const failed = (
    title: string,
    result: Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>,
  ) => {
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again in a moment.")),
    });
  };
  const refresh = async () => {
    setRefreshing(true);
    await flushChangeReviewSaves();
    const result = await refreshCommand({ environmentId, input: { projectId } });
    setRefreshing(false);
    if (result._tag === "Failure") failed(m(msg("The changes could not be refreshed")), result);
    else setToView(new Map());
  };
  const sendFeedback = async ({ withNote }: { withNote: boolean }) => {
    const thread = target.shell;
    if (thread === null || sending) return;
    const note = withNote ? noteRef.current?.value.trim() : undefined;
    setSending(true);
    try {
      // Text typed just before coming back may still wait out its save delay.
      await flushChangeReviewSaves();
      const prepared = await prepareCommand({ environmentId, input: { projectId } });
      if (prepared._tag === "Failure") {
        failed(m(msg("Could not send the feedback")), prepared);
        return;
      }
      if (prepared.value.text.length === 0) {
        toastManager.add({ type: "info", title: m(msg("Nothing new to send")) });
        return;
      }
      const sent = await startTurn({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: note
              ? `${prepared.value.text}\n\n---\n\n${reviewQuote("Additional note", note)}`
              : prepared.value.text,
            attachments: [],
          },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          dispatchMode: "queue",
          createdAt: new Date().toISOString(),
        },
      });
      if (sent._tag === "Failure") {
        failed(m(msg("Could not send the feedback")), sent);
        return;
      }
      setFeedbackOpen(false);
      const marked = await markSentCommand({
        environmentId,
        input: { projectId, sources: prepared.value.sources },
      });
      if (marked._tag === "Failure") {
        failed(m(msg("The feedback was sent, but it may show as unsent")), marked);
        return;
      }
      toastManager.add({ type: "success", title: m(msg("Feedback sent to the agent")) });
    } finally {
      setSending(false);
    }
  };
  const remove = async (source: ChangeReviewSource) => {
    if (!source.pullRequest) return;
    const { title: _title, url: _url, ...pullRequest } = source.pullRequest;
    const result = await removeCommand({ environmentId, input: { projectId, pullRequest } });
    if (result._tag === "Failure") failed(m(msg("The pull request could not be removed")), result);
  };

  if (selected !== null) {
    return (
      <ChangeReviewFlow
        key={selected}
        environmentId={environmentId}
        projectId={projectId}
        sourceKey={selected}
        threadRef={threadRef}
        onBack={() => onSelect(null)}
      />
    );
  }

  const term = search.trim().toLowerCase();
  const matches = term ? sources.filter((source) => matchesSource(source, term)) : sources;
  const open = matches.filter((source) => !source.approved && !source.rejected);
  const groups = [
    {
      id: "to-view",
      title: gt`To view`,
      sources: open
        .filter((source) => leftToView(source) !== 0)
        .toSorted((a, b) => leftToView(b) - leftToView(a)),
    },
    {
      id: "viewed",
      title: gt`Viewed`,
      sources: open.filter((source) => leftToView(source) === 0),
    },
    {
      id: "approved",
      title: gt`Approved`,
      sources: matches.filter((source) => source.approved),
    },
    {
      id: "rejected",
      title: gt`Rejected`,
      sources: matches.filter((source) => source.rejected),
    },
  ];

  const requestThreadTitle =
    state === null
      ? undefined
      : shells.find(
          (shell) => shell.environmentId === environmentId && shell.id === state.requestThreadId,
        )?.title;

  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-2 border-b ps-3 pe-1.5">
        <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" />
        {title ?? (
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            <T>Change review</T>
          </span>
        )}
        {canOperate && sources.length > 0 ? (
          <Popover open={feedbackOpen} onOpenChange={setFeedbackOpen}>
            <Tooltip>
              <TooltipTrigger render={<span />}>
                <PopoverTrigger
                  render={
                    <Button
                      size="sm"
                      variant={unsent > 0 && target.shell !== null ? "default" : "outline"}
                      aria-label={gt`Send feedback (${{ count: unsent }})`}
                      onDoubleClick={() => {
                        setFeedbackOpen(false);
                        void sendFeedback({ withNote: false });
                      }}
                    />
                  }
                  disabled={unsent === 0 || target.shell === null || sending}
                >
                  {sending ? <Spinner /> : <SendIcon />}
                  <span className="hidden @lg:inline">{gt`Send feedback (${{ count: unsent }})`}</span>
                  <span className="tabular-nums @lg:hidden">{unsent}</span>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {target.shell === null
                  ? gt`Choose a thread under Requests go to, to send feedback to its agent.`
                  : unsent === 0
                    ? gt`Nothing new to send. Approvals, rejections, requests, comments and notes show up here.`
                    : gt`Sends everything not sent yet to ${{ thread: target.shell.title }} in one message. Double-click to send without a note.`}
              </TooltipPopup>
            </Tooltip>
            <PopoverPopup align="end" width="md" initialFocus={noteRef}>
              <div className="flex flex-col gap-3">
                <PopoverTitle>
                  <T>Send feedback</T>
                </PopoverTitle>
                <Textarea
                  ref={noteRef}
                  aria-label={gt`Add a note (optional)`}
                  placeholder={gt`Add a note (optional)`}
                  disabled={sending}
                />
                <div className="flex justify-end gap-2">
                  <PopoverClose render={<Button size="sm" variant="ghost" />} disabled={sending}>
                    <T>Cancel</T>
                  </PopoverClose>
                  <Button
                    size="sm"
                    disabled={unsent === 0 || target.shell === null || sending}
                    onClick={() => void sendFeedback({ withNote: true })}
                  >
                    {sending ? <Spinner /> : <SendIcon />}
                    <T>Send</T>
                  </Button>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        ) : null}
        {standalone ? null : <ChangeReviewPhoneButton environmentId={environmentId} />}
        {canOperate ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Refresh`}
                  disabled={refreshing}
                  onClick={() => void refresh()}
                />
              }
            >
              {refreshing ? <Spinner /> : <RefreshCwIcon />}
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt`Look for new changes`}</TooltipPopup>
          </Tooltip>
        ) : null}
      </header>
      {standalone && canOperate && state !== null ? (
        <div className="flex shrink-0 items-center gap-1 border-b px-3 py-1 text-xs text-muted-foreground">
          <span className="shrink-0">
            <T>Requests go to</T>
          </span>
          <RequestThreadPicker
            environmentId={environmentId}
            projectId={projectId}
            current={state.requestThreadId}
            label={requestThreadTitle ?? gt`The thread that saved the review`}
          />
          {requestThreadTitle === undefined ? null : (
            <span className="shrink-0">
              <T>thread</T>
            </span>
          )}
        </div>
      ) : null}
      {sources.length > 0 ? (
        <div className="shrink-0 px-3 pt-2.5">
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon className="size-4 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchRef}
              type="text"
              role="searchbox"
              aria-label={gt`Search sources`}
              placeholder={gt`Search sources`}
              spellCheck={false}
              value={search}
              onChange={(event) => updateSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && search && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSearch();
                }
              }}
            />
            {search ? (
              <InputGroupAddon align="inline-end">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Clear search`}
                  onClick={clearSearch}
                >
                  <XIcon />
                </Button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
      ) : null}
      <ScrollArea className="min-h-0 flex-1">
        <div ref={listRef} className="flex flex-col gap-5 px-2 py-3">
          {state?.error !== undefined ? (
            <p className="px-2 text-sm text-muted-foreground">{state.error}</p>
          ) : null}
          {query.error !== null && state === null ? (
            <PanelNotice
              title={gt`The changes could not be loaded`}
              body={query.error}
              action={
                <Button variant="outline" onClick={query.refresh}>
                  <T>Try again</T>
                </Button>
              }
            />
          ) : state === null ? (
            <div className="flex flex-col gap-2 px-2" aria-busy>
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : sources.length === 0 && state.error === undefined ? (
            <PanelNotice
              title={gt`Nothing to review`}
              body={gt`Changes not pushed yet, worktrees and branches not merged into main, and pull requests you add show up here.`}
            />
          ) : sources.length > 0 && matches.length === 0 ? (
            <PanelNotice
              title={gt`No results`}
              body={gt`Try a branch or worktree name, a pull request number or a title.`}
              action={
                <Button size="sm" variant="outline" onClick={clearSearch}>
                  <T>Clear</T>
                </Button>
              }
            />
          ) : (
            groups
              .filter((group) => group.sources.length > 0)
              .map((group) => (
                <section key={group.id} className="flex flex-col gap-0.5">
                  <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                    {group.title}
                  </h2>
                  {group.sources.map((source) => (
                    <SourceRow
                      key={source.key}
                      source={source}
                      lastOpened={source.key === lastOpened}
                      onOpen={() => onSelect(source.key, viewport()?.scrollTop ?? 0)}
                      onRemove={
                        source.kind === "pull-request" && canOperate
                          ? () => void remove(source)
                          : undefined
                      }
                    />
                  ))}
                </section>
              ))
          )}
        </div>
      </ScrollArea>
    </>
  );
}

function matchesSource(source: ChangeReviewSource, term: string) {
  const pr = source.pullRequest;
  const folder = source.worktreePath?.split(/[\\/]/).at(-1);
  return [source.name, source.branch, folder, pr && `#${pr.number} ${pr.title}`].some((value) =>
    value?.toLowerCase().includes(term),
  );
}

function SourceIcon({ source }: { source: ChangeReviewSource }) {
  const className = "size-4 shrink-0 text-muted-foreground";
  if (source.approved) return <CheckIcon className={cn(className, "text-success-foreground")} />;
  if (source.rejected) {
    return <CircleXIcon className={cn(className, "text-destructive-foreground")} />;
  }
  switch (source.kind) {
    case "main":
      return <UploadIcon className={className} />;
    case "pull-request":
      return <PullRequestGlyph.pullRequest className={className} />;
    default:
      return source.worktreePath ? (
        <FolderGit2Icon className={className} />
      ) : (
        <GitBranchIcon className={className} />
      );
  }
}

function SourceRow({
  source,
  lastOpened,
  onOpen,
  onRemove,
}: {
  source: ChangeReviewSource;
  lastOpened: boolean;
  onOpen: () => void;
  onRemove: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div
      className={cn(
        "group relative flex items-center rounded-lg",
        // The source opened last keeps a faint tint, in a different hue from hover.
        lastOpened ? "bg-primary/10 hover:bg-primary/15" : "hover:bg-accent",
      )}
    >
      <button
        type="button"
        // A list row that opens the review, not a button look.
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2 py-2 text-start focus-visible:outline-2 focus-visible:outline-ring"
        onClick={onOpen}
      >
        <span className="pt-0.5">
          <SourceIcon source={source} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-1">
            <span className="min-w-0 truncate text-sm font-medium">
              {source.pullRequest
                ? `#${source.pullRequest.number} ${source.pullRequest.title}`
                : source.name}
            </span>
            {source.uncommitted ? <UncommittedDot /> : null}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {gt`${plural(
                { count: source.files },
                {
                  one: part`${{ count: source.files }} file`,
                  other: part`${{ count: source.files }} files`,
                },
              )}`}{" "}
              <span className="text-success-foreground">+{source.additions}</span>{" "}
              <span className="text-destructive-foreground">−{source.deletions}</span>
            </span>
            <ReviewBadge source={source} />
            {source.comments ? <CommentCount count={source.comments} /> : null}
            {source.requests || source.changesRequested ? (
              <ChangeRequestFlag count={source.requests ?? 0} />
            ) : null}
          </span>
        </span>
        {!source.approved && !source.rejected && source.review !== "none" ? (
          <ViewCount count={source.unviewed} />
        ) : null}
      </button>
      {onRemove ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="me-1 shrink-0"
                aria-label={gt`Remove from change review`}
                onClick={onRemove}
              />
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup side="left">{gt`Remove from change review`}</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}

function ReviewBadge({ source }: { source: ChangeReviewSource }) {
  const gt = useGT();
  if (source.review === "none") return <Badge variant="outline">{gt`No review yet`}</Badge>;
  return (
    <>
      <Badge variant="secondary">
        {source.review === "agent" ? gt`Saved by agent` : gt`Generated`}
      </Badge>
      {source.outdated ? <Badge variant="warning">{gt`Outdated`}</Badge> : null}
      {source.undescribed ? (
        <Badge variant="warning">{gt`${{ count: source.undescribed }} not described`}</Badge>
      ) : null}
    </>
  );
}

function ViewCount({ count }: { count: number }) {
  const gt = useGT();
  const label =
    count === 0
      ? gt`All changes viewed`
      : gt`${plural(
          { count },
          { one: part`${{ count }} change to view`, other: part`${{ count }} changes to view` },
        )}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex min-w-10 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums",
              count === 0
                ? "text-muted-foreground"
                : "bg-primary/10 text-primary dark:text-info-foreground",
            )}
          />
        }
      >
        {count === 0 ? (
          <EyeIcon aria-hidden className="size-4" />
        ) : (
          <>
            <EyeIcon aria-hidden className="size-4" />
            <span aria-hidden>{count}</span>
          </>
        )}
        <span className="sr-only">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function CommentCount({ count }: { count: number }) {
  const gt = useGT();
  const label = gt`${plural(
    { count },
    {
      one: part`${{ count }} comment`,
      other: part`${{ count }} comments`,
    },
  )}`;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex items-center gap-1 tabular-nums" />}>
        <MessageSquareIcon aria-hidden className="size-3" />
        <span aria-hidden>{count}</span>
        <span className="sr-only">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function ChangeRequestFlag({ count }: { count: number }) {
  const gt = useGT();
  const label =
    count > 0
      ? gt`${plural(
          { count },
          {
            one: part`${{ count }} change requested`,
            other: part`${{ count }} changes requested`,
          },
        )}`
      : gt`Changes requested`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex items-center rounded-sm border border-warning/48 bg-warning/8 px-1 py-0.5 text-warning-foreground dark:bg-warning/16" />
        }
      >
        <FlagIcon aria-hidden className="size-3" />
        <span className="sr-only">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function PanelNotice({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-6">
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}
