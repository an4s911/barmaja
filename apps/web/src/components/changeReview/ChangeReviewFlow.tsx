import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ChangeReview,
  ChangeReviewChange,
  ChangeReviewFile,
  ChangeReviewImage,
  ChangeReviewLink,
  ChangeReviewSource,
  ChangeReviewTerm,
} from "@t3tools/contracts/changeReview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
  changeReviewFeedbackRows,
  changeReviewPartKey,
} from "@t3tools/contracts/changeReview";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CodeIcon,
  EllipsisIcon,
  FilesIcon,
  FlagIcon,
  FoldVerticalIcon,
  ImageIcon,
  InfoIcon,
  MessageSquareIcon,
  MoonIcon,
  PauseIcon,
  PlayIcon,
  SunIcon,
  TextWrapIcon,
  TriangleAlertIcon,
  UnfoldVerticalIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn, newMessageId } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { readProject, readThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { RequestThreadPicker, useRequestTarget } from "./ChangeReviewRequestTarget";
import { StartTruncatedPath } from "../StartTruncatedPath";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import {
  buildReviewRequestMessage,
  type ChangeReviewSession,
  currentPosition,
  EMPTY_CHANGE_REVIEW_SESSION,
  FINISH_POSITION,
  hasFeedback,
  hunkRows,
  linesSkippedBefore,
  partCodeBlocks,
  plainText,
  reviewTotals,
  type ReviewStep,
  reviewSteps,
  splitMarkedText,
  splitTerms,
  stepHasUncommitted,
  viewKey,
  visit,
} from "./changeReview.logic";
import { sameChangeReviewProgress, useChangeReviewPendingStore } from "./changeReviewStore";

// Screenshots are minted per environment; the review itself carries only attachment ids.
const ReviewEnvironment = createContext<EnvironmentId | null>(null);
/** Barmaja: opens a file of the source's checkout in Files; null without a thread to open it in. */
const ReviewFileOpener = createContext<{
  readonly checkedOut: boolean;
  readonly open: (path: string) => void;
} | null>(null);

// Steps and keystrokes land together, so one save carries a burst of them.
const SAVE_DELAY_MS = 600;
const pendingSaves = new Map<
  string,
  { readonly timer: ReturnType<typeof setTimeout>; readonly run: () => Promise<void> }
>();
const runningSaves = new Set<Promise<void>>();

const runSave = (key: string) => {
  const save = pendingSaves.get(key);
  if (save === undefined) return Promise.resolve();
  clearTimeout(save.timer);
  pendingSaves.delete(key);
  const running = save.run().finally(() => runningSaves.delete(running));
  runningSaves.add(running);
  return running;
};

/** Saves progress still waiting out its delay, so Send feedback reads what was just typed. */
export async function flushChangeReviewSaves() {
  await Promise.all([...pendingSaves.keys()].map(runSave));
  await Promise.all(runningSaves);
}

/** One source's review, walked step by step inside the change review panel. */
export function ChangeReviewFlow({
  environmentId,
  projectId,
  sourceKey,
  threadRef,
  onBack,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  sourceKey: string;
  /** The thread the panel is open beside; change requests go to its agent. */
  threadRef: ScopedThreadRef | null;
  onBack: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const m = useStableCallback(resolve);
  const query = useEnvironmentQuery(
    reviewEnvironment.changeReviewSource({ environmentId, input: { projectId, sourceKey } }),
    resolve,
  );
  const state = query.data;
  const saveProgress = useAtomCommand(reviewEnvironment.changeReviewUpdateProgress, {
    reportFailure: false,
  });
  const approveCommand = useAtomCommand(reviewEnvironment.changeReviewApprove, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const review = state?.review ?? null;
  const source = state?.source ?? null;
  const target = useRequestTarget({
    environmentId,
    projectId,
    threadRef,
    savedBy: source?.savedBy,
  });
  const thread = target.shell;
  const fileRoot = source?.worktreePath ?? null;
  // Like a chat file link: relative inside the thread's own folder, otherwise by absolute path.
  const fileOpener =
    threadRef === null
      ? null
      : {
          checkedOut: fileRoot !== null,
          open: (path: string) => {
            if (fileRoot === null) return;
            const shell = readThreadShell(threadRef);
            const panelRoot =
              shell?.worktreePath ??
              (shell === null
                ? undefined
                : readProject({
                    environmentId: threadRef.environmentId,
                    projectId: shell.projectId,
                  })?.workspaceRoot);
            useRightPanelStore
              .getState()
              .openFile(
                threadRef,
                fileRoot === panelRoot ? path : resolveWorkspaceFilePath(path, fileRoot),
              );
          },
        };
  const targetRef: ScopedThreadRef | null =
    thread === null ? null : { environmentId: thread.environmentId, threadId: thread.id };
  const progressKey =
    review === null ? null : `${environmentId}:${projectId}:${sourceKey}:${review.diffHash}`;
  const pending = useChangeReviewPendingStore((store) =>
    progressKey === null ? undefined : store.pending[progressKey],
  );
  const serverSession = state?.progress ?? EMPTY_CHANGE_REVIEW_SESSION;
  const session = pending?.session ?? serverSession;
  const confirmed =
    pending !== undefined &&
    pending.saved &&
    sameChangeReviewProgress(pending.session, serverSession);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the local copy once the server's copy has caught up with it
  useEffect(() => {
    if (confirmed && progressKey !== null && pending !== undefined)
      useChangeReviewPendingStore.getState().drop(progressKey, pending);
  }, [confirmed, progressKey, pending]);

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

  const update = (change: (session: ChangeReviewSession) => Partial<ChangeReviewSession>) => {
    if (review === null || progressKey === null) return;
    const next = { ...session, ...change(session) };
    useChangeReviewPendingStore.getState().set(progressKey, next);
    clearTimeout(pendingSaves.get(progressKey)?.timer);
    pendingSaves.set(progressKey, {
      timer: setTimeout(() => void runSave(progressKey), SAVE_DELAY_MS),
      run: () =>
        saveProgress({
          environmentId,
          input: { projectId, sourceKey, diffHash: review.diffHash, progress: next },
        }).then((result) => {
          if (result._tag === "Failure") {
            failed(m(msg("Your progress could not be saved")), result);
            return;
          }
          useChangeReviewPendingStore.getState().settle(progressKey, next);
        }),
    });
  };

  // Reviews are written by the open thread's agent, never by a model on its own.
  const askAgent = async (kind: "write" | "update") => {
    if (source === null || thread === null || targetRef === null || busy) return;
    setBusy(true);
    const result = await startTurn({
      environmentId: targetRef.environmentId,
      input: {
        threadId: targetRef.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildReviewRequestMessage(source, kind),
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "queue",
        createdAt: new Date().toISOString(),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      failed(m(msg("Could not ask the agent")), result);
      return;
    }
    toastManager.add({
      type: "success",
      title:
        kind === "write"
          ? m(msg("Asked the agent to write the review"))
          : m(msg("Asked the agent to update the review")),
    });
  };
  const canAsk = thread !== null && source !== null;

  const position = review === null ? null : currentPosition(review, session);
  const steps = review === null ? [] : reviewSteps(review);
  const index = steps.findIndex((step) => step.id === position);
  const change = index === -1 ? null : steps[index];
  const order = [...steps.map((step) => step.id), FINISH_POSITION];
  const at = position === null ? -1 : order.indexOf(position);

  const goTo = (target: string) => {
    if (review !== null) update((previous) => visit(review, previous, target));
  };
  const stepBy = (delta: 1 | -1) => {
    const target = at === -1 ? undefined : order[at + delta];
    if (target !== undefined) goTo(target);
  };

  const markOpened = useEffectEvent(() => {
    if (review === null || position === null || position === FINISH_POSITION) return;
    const step = steps[index];
    if (step !== undefined && !session.viewed.includes(viewKey(step))) goTo(position);
  });
  const openedKey = review === null ? null : `${review.diffHash}:${review.changes.length}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the step a review opens on counts as viewed on the server
  useEffect(() => {
    if (openedKey !== null) markOpened();
  }, [openedKey]);

  const onArrowKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const target = event.target;
    // The panel shares the window with the chat, so only keys aimed at the review move it.
    if (target !== document.body && !(target instanceof Node && rootRef.current?.contains(target)))
      return;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("input, textarea, select") !== null)
    ) {
      return;
    }
    // An open popover (comment, request, details) owns the keys until it closes.
    if (document.querySelector('[data-slot="popover-popup"]') !== null) return;
    event.preventDefault();
    stepBy(event.key === "ArrowRight" ? 1 : -1);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the review's arrow keys while it is open
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onArrowKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // Marks the review only; Send feedback in the list sends it with everything else.
  const requestChanges = (requested: boolean) => {
    update(() => ({ requestedAt: requested ? new Date().toISOString() : null }));
    if (requested) onBack();
  };

  const decide = async (verdict: "approved" | "rejected" | null) => {
    setBusy(true);
    if (verdict !== null && session.requestedAt !== null) update(() => ({ requestedAt: null }));
    const result = await approveCommand({
      environmentId,
      input: {
        projectId,
        sourceKey,
        approved: verdict === "approved",
        rejected: verdict === "rejected",
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      failed(m(msg("The approval could not be saved")), result);
      return;
    }
    if (verdict === null) return;
    toastManager.add({
      type: "success",
      title: verdict === "approved" ? m(msg("Changes approved")) : m(msg("Changes rejected")),
    });
    onBack();
  };

  const empty = review !== null && review.files.length === 0 && review.changes.length === 0;

  return (
    <div ref={rootRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <FlowHeader
        source={source}
        review={review}
        session={session}
        position={position}
        onBack={onBack}
        onGoTo={goTo}
      />
      {threadRef === null ? (
        <div className="flex shrink-0 items-center gap-1 border-b px-3 py-1 text-xs text-muted-foreground @xl:px-5">
          <span className="shrink-0">
            <T>Requests go to</T>
          </span>
          <RequestThreadPicker
            environmentId={environmentId}
            projectId={projectId}
            current={target.chosen}
            label={thread?.title ?? gt`Choose a thread`}
          />
          {thread ? (
            <span className="shrink-0">
              <T>thread</T>
            </span>
          ) : null}
        </div>
      ) : null}
      <ReviewEnvironment value={environmentId}>
        <ReviewFileOpener value={fileOpener}>
          <ScrollArea className="min-h-0 flex-1" observeContent>
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-9 px-4 py-6 @xl:px-8 @xl:py-8">
              {state?.error !== undefined && review !== null ? (
                <ReviewBanner>{state.error}</ReviewBanner>
              ) : null}
              {query.error !== null && state === null ? (
                <ReviewNotice
                  title={gt`The review could not be loaded`}
                  body={query.error}
                  action={
                    <Button variant="outline" onClick={query.refresh}>
                      <T>Try again</T>
                    </Button>
                  }
                />
              ) : state === null ? (
                <ReviewLoading />
              ) : source === null ? (
                <ReviewNotice
                  title={gt`These changes are gone`}
                  body={gt`They were merged, pushed or removed from the change review.`}
                  action={
                    <Button variant="outline" onClick={onBack}>
                      <ChevronLeftIcon />
                      <T>All changes</T>
                    </Button>
                  }
                />
              ) : review === null ? (
                <ReviewNotice
                  title={gt`The changes could not be read`}
                  body={state.error ?? gt`Try again in a moment.`}
                />
              ) : empty ? (
                <ReviewNotice
                  title={gt`Nothing to review`}
                  body={gt`There are no changes here right now.`}
                />
              ) : review.changes.length === 0 ? (
                <ReviewNotice
                  title={gt`No review saved yet`}
                  body={gt`No agent saved a review of these changes. Ask an agent to write one.`}
                  action={
                    <AskAgentButton
                      label={<T>Generate review</T>}
                      disabled={!canAsk || busy}
                      onClick={() => void askAgent("write")}
                    />
                  }
                />
              ) : change ? (
                <ChangeView
                  review={review}
                  change={change}
                  index={index}
                  total={steps.length}
                  session={session}
                  onComment={(text) =>
                    update((previous) => ({
                      comments: { ...previous.comments, [change.id]: text },
                    }))
                  }
                  onPartFeedback={(kind, key, text) =>
                    update((previous) => ({ [kind]: { ...previous[kind], [key]: text } }))
                  }
                  startLost={source?.startLost ?? false}
                  canAsk={canAsk && !busy}
                  onUpdate={() => void askAgent("update")}
                />
              ) : (
                <FinishView
                  review={review}
                  session={session}
                  verdict={source.approved ? "approved" : source.rejected ? "rejected" : null}
                  busy={busy}
                  onGoTo={goTo}
                  onNote={(note) => update(() => ({ note }))}
                  onRequestChanges={requestChanges}
                  onDecide={(verdict) => void decide(verdict)}
                />
              )}
            </div>
          </ScrollArea>
        </ReviewFileOpener>
      </ReviewEnvironment>
      {review !== null && at !== -1 && steps.length > 0 ? (
        <ReviewFooter
          request={change ? (session.requests[change.id] ?? "") : null}
          hasPrevious={at > 0}
          next={change ? (steps[index + 1] ?? null) : null}
          onRequest={(text) => {
            if (change)
              update((previous) => ({ requests: { ...previous.requests, [change.id]: text } }));
          }}
          onPrevious={() => stepBy(-1)}
          onNext={() => stepBy(1)}
        />
      ) : null}
    </div>
  );
}

function FlowHeader({
  source,
  review,
  session,
  position,
  onBack,
  onGoTo,
}: {
  source: ChangeReviewSource | null;
  review: ChangeReview | null;
  session: ChangeReviewSession;
  position: string | null;
  onBack: () => void;
  onGoTo: (position: string) => void;
}) {
  const gt = useGT();
  const steps = review === null || review.changes.length === 0 ? [] : reviewSteps(review);
  const index = steps.findIndex((step) => step.id === position);
  const totals = review === null ? null : reviewTotals(review.files);
  const title = review?.title ?? source?.name ?? gt`Change review`;
  return (
    <header className="flex shrink-0 flex-col gap-1 border-b px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <Button size="icon-sm" variant="ghost" aria-label={gt`All changes`} onClick={onBack}>
          <ChevronLeftIcon />
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={<span className="flex min-w-0 flex-1 items-baseline gap-2" tabIndex={0} />}
          >
            <span className="min-w-0 truncate text-sm font-semibold">
              <Marked text={title} />
            </span>
            {source && source.name !== title ? (
              <span className="min-w-0 max-w-[40%] shrink-0 truncate font-mono text-xs text-muted-foreground">
                {source.name}
              </span>
            ) : null}
          </TooltipTrigger>
          <TooltipPopup side="bottom" align="start">
            <span className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {source ? (
                <>
                  <span className="text-muted-foreground">
                    <T>Changes in</T>
                  </span>
                  <span className="font-mono">{source.name}</span>
                </>
              ) : null}
              {source?.start && !source.startLost ? (
                <>
                  <span className="text-muted-foreground">
                    <T>Starts after</T>
                  </span>
                  <span>
                    <span className="font-mono">{source.start.commit.slice(0, 10)}</span>{" "}
                    {source.start.subject}
                  </span>
                </>
              ) : source?.baseRef ? (
                <>
                  <span className="text-muted-foreground">
                    <T>Compared with</T>
                  </span>
                  <span className="font-mono">{source.baseRef}</span>
                </>
              ) : null}
              {totals ? (
                <>
                  <span className="text-muted-foreground">
                    <T>Size</T>
                  </span>
                  <span>
                    {gt`${plural(
                      { count: totals.files },
                      {
                        one: part`${{ count: totals.files }} file`,
                        other: part`${{ count: totals.files }} files`,
                      },
                    )} · +${{ additions: totals.additions }} −${{ deletions: totals.deletions }}`}
                  </span>
                </>
              ) : null}
            </span>
          </TooltipPopup>
        </Tooltip>
        {source?.uncommitted ? <UncommittedDot /> : null}
        {steps.length > 0 && position !== FINISH_POSITION ? (
          <Button size="xs" variant="outline" onClick={() => onGoTo(FINISH_POSITION)}>
            <T>Finish</T>
          </Button>
        ) : null}
      </div>
      {steps.length > 0 ? (
        <div className="flex min-w-0 items-center gap-3 ps-2 pe-1">
          <span className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
            {/* Toolbar-style: after one step's tooltip shows, the next open at once, even after a brief slip off the strip. */}
            <TooltipProvider timeout={STEP_TOOLTIP_GRACE_MS}>
              {steps.map((step, stepIndex) => (
                <ProgressSegment
                  key={step.id}
                  change={step}
                  number={stepIndex + 1}
                  current={step.id === position}
                  viewed={session.viewed.includes(viewKey(step))}
                  onSelect={() => onGoTo(step.id)}
                />
              ))}
            </TooltipProvider>
          </span>
          <span className="shrink-0 text-xs font-semibold tabular-nums">
            {position === FINISH_POSITION ? <T>Done</T> : `${index + 1} / ${steps.length}`}
          </span>
        </div>
      ) : null}
    </header>
  );
}

/** Marks changes that are not committed yet; no mark means committed. */
export function UncommittedDot() {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className="grid size-4 shrink-0 place-items-center"
            role="img"
            aria-label={gt`Not committed yet`}
            tabIndex={0}
          />
        }
      >
        <span className="size-1.5 rounded-full bg-warning" />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{gt`Some of these changes are not committed yet`}</TooltipPopup>
    </Tooltip>
  );
}

function UncommittedBadge() {
  return (
    <Badge variant="outline">
      <span className="size-1.5 rounded-full bg-warning" aria-hidden />
      <T>Not committed</T>
    </Badge>
  );
}

function ReviewBanner({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-warning/32 bg-warning/8 px-4 py-3 text-sm">
      <InfoIcon className="size-4 shrink-0 text-warning-foreground" />
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

function kindLabel(kind: ChangeReviewChange["kind"], gt: ReturnType<typeof useGT>) {
  switch (kind) {
    case "logic":
      return gt({ context: "kind of code change" })`Logic`;
    case "visual":
      return gt({ context: "kind of code change" })`Visual`;
    default:
      return gt({ context: "kind of code change" })`Minor`;
  }
}

function kindTextClass(kind: ChangeReviewChange["kind"]) {
  return kind === "logic"
    ? "text-info-foreground"
    : kind === "visual"
      ? "text-warning-foreground"
      : "text-muted-foreground";
}

// Matches the hover delay: a pause shorter than it still counts as moving along the strip.
const STEP_TOOLTIP_GRACE_MS = 600;

function ProgressSegment({
  change,
  number,
  current,
  viewed,
  onSelect,
}: {
  change: ReviewStep;
  number: number;
  current: boolean;
  viewed: boolean;
  onSelect: () => void;
}) {
  const gt = useGT();
  const kinds = [change.kind, ...(change.secondaryKind ? [change.secondaryKind] : [])];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          // A bar segment, not a button look: it is a position in the review.
          <button
            type="button"
            aria-label={plainText(stepTitle(change, gt))}
            aria-current={current ? "step" : undefined}
            className="flex shrink-0 items-center px-0.5 py-3"
            onClick={onSelect}
          />
        }
      >
        <span
          className={cn(
            "block h-1.5 rounded-full",
            current
              ? "w-6 bg-foreground @xl:w-10"
              : change.kind === "minor"
                ? "w-2 @xl:w-3"
                : "w-3 @xl:w-6",
            // Not viewed stays visible on dark themes, where the border color nearly disappears.
            !current && (viewed ? "bg-foreground/60" : "bg-foreground/20"),
          )}
        />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <span className="flex w-56 flex-col gap-1 p-1.5">
          <span className="text-muted-foreground">
            {gt`Change ${{ number }}`}
            {" · "}
            {kinds.map((kind, kindIndex) => (
              <span key={kind}>
                {kindIndex > 0 ? " + " : null}
                <span className={cn("font-semibold", kindTextClass(kind))}>
                  {kindLabel(kind, gt)}
                </span>
              </span>
            ))}
          </span>
          <span className="text-sm font-semibold">
            <Marked text={stepTitle(change, gt)} />
          </span>
          <span className="text-muted-foreground">
            {current ? gt`You're here` : viewed ? gt`Viewed` : gt`Not viewed yet`}
          </span>
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

/** How often the agent updated a step, and when it last did, in the reviewer's clock. */
function stepUpdates(step: ReviewStep) {
  const updated = (step.members ?? [step]).flatMap((change) =>
    change.updates === undefined ? [] : [change.updates],
  );
  if (updated.length === 0) return null;
  const last =
    updated
      .map((value) => value.lastAt)
      .toSorted()
      .at(-1) ?? "";
  const date = new Date(last);
  return {
    count: updated.reduce((sum, value) => sum + value.count, 0),
    time: Number.isNaN(date.getTime())
      ? last
      : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  };
}

function stepTitle(step: ReviewStep, gt: ReturnType<typeof useGT>) {
  if (!step.members) return step.title;
  return step.id === UNDESCRIBED_CHANGE_REVIEW_STEP_ID
    ? gt`${plural(
        { count: step.members.length },
        {
          one: part`Not described: ${{ count: step.members.length }} file`,
          other: part`Not described: ${{ count: step.members.length }} files`,
        },
      )}`
    : gt`Minor changes`;
}

/** Model text with its «marked» on-screen names set apart; rendered as text, never as HTML. */
function Marked({
  text,
  terms = [],
}: {
  text: string;
  terms?: ReadonlyArray<ChangeReviewTerm> | undefined;
}) {
  // One inline box, so a flex-column parent lays the runs out as text rather than as rows.
  return (
    <span>
      {splitMarkedText(text).map((run, runIndex) => {
        const content = <WithTerms text={run.text} terms={terms} />;
        return run.marked ? (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- runs come from one fixed string
            key={runIndex}
            className="inline rounded-sm bg-foreground/6 px-1 box-decoration-clone"
          >
            {content}
          </span>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- runs come from one fixed string
          <Fragment key={runIndex}>{content}</Fragment>
        );
      })}
    </span>
  );
}

/** Project terms get a dotted underline and say what they are on hover. */
function WithTerms({ text, terms }: { text: string; terms: ReadonlyArray<ChangeReviewTerm> }) {
  const pieces = splitTerms(text, terms);
  if (pieces.length === 1 && pieces[0]?.term === undefined) return text;
  return pieces.map((piece, index) =>
    piece.term === undefined ? (
      // oxlint-disable-next-line react/no-array-index-key -- pieces come from one fixed string
      <Fragment key={index}>{piece.text}</Fragment>
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- pieces come from one fixed string
      <Popover key={index}>
        <PopoverTrigger
          openOnHover
          render={
            <button
              type="button"
              // Inline text that explains itself on hover or tap, not a button look.
              className="cursor-help text-start underline decoration-muted-foreground decoration-dotted underline-offset-4"
            />
          }
        >
          {piece.text}
        </PopoverTrigger>
        <PopoverPopup side="top" className="max-w-72">
          {piece.term.meaning}
        </PopoverPopup>
      </Popover>
    ),
  );
}

function KindBadge({ kind }: { kind: ChangeReviewChange["kind"] }) {
  const gt = useGT();
  return (
    <Badge variant={kind === "logic" ? "info" : kind === "visual" ? "warning" : "secondary"}>
      {kindLabel(kind, gt)}
    </Badge>
  );
}

function ChangeView({
  review,
  change,
  index,
  total,
  session,
  onComment,
  onPartFeedback,
  startLost,
  canAsk,
  onUpdate,
}: {
  review: ChangeReview;
  change: ReviewStep;
  index: number;
  total: number;
  session: ChangeReviewSession;
  onComment: (text: string) => void;
  onPartFeedback: PartFeedbackTarget["onSave"];
  startLost: boolean;
  canAsk: boolean;
  onUpdate: () => void;
}) {
  const gt = useGT();
  const comment = session.comments[change.id] ?? "";
  const request = session.requests[change.id] ?? "";
  const feedback: PartFeedbackTarget = {
    stepId: change.id,
    rows: changeReviewFeedbackRows(review.changes).get(change.id) ?? [],
    session,
    onSave: onPartFeedback,
  };
  const requested =
    request.trim().length > 0 ||
    feedback.rows.some(
      (title) => (session.requests[changeReviewPartKey(change.id, title)] ?? "").trim().length > 0,
    );
  const updates = stepUpdates(change);
  // The artifact leads a change with its screenshots; the parts without them follow as numbered rows.
  const visualParts = change.members ? [] : change.parts.filter(partHasShots);
  const otherParts = change.members ? [] : change.parts.filter((value) => !partHasShots(value));
  const visualOnly = change.kind === "visual" && change.secondaryKind === undefined;
  const banner = review.outdated || startLost;
  return (
    <>
      {banner ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/32 bg-warning/8 px-4 py-3 text-sm">
          <InfoIcon className="size-4 shrink-0 text-warning-foreground" />
          <span className="min-w-0 flex-1">
            {startLost ? (
              <T>This review's starting commit is no longer in the branch, maybe after a rebase.</T>
            ) : (
              <T>The code changed since this review was saved.</T>
            )}
          </span>
          <AskAgentButton
            label={<T>Update review</T>}
            size="compact"
            variant="outline"
            disabled={!canAsk}
            onClick={onUpdate}
          />
        </div>
      ) : null}
      <section className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-sm text-muted-foreground">
            {gt`Change ${{ number: index + 1 }} of ${{ total }}`}
          </span>
          <KindBadge kind={change.kind} />
          {change.secondaryKind ? <KindBadge kind={change.secondaryKind} /> : null}
          {updates !== null ? (
            <Badge variant="outline">
              <T>Updated</T>
            </Badge>
          ) : null}
          {stepHasUncommitted(review, change) ? <UncommittedBadge /> : null}
          {requested ? (
            <Badge variant="error">
              <FlagIcon />
              <T>Change requested</T>
            </Badge>
          ) : null}
          <span className="ms-auto flex gap-2">
            {change.details.length > 0 || updates !== null ? (
              <Popover>
                <PopoverTrigger
                  openOnHover
                  render={<Button size="icon" variant="outline" aria-label={gt`Details`} />}
                >
                  <InfoIcon />
                </PopoverTrigger>
                <PopoverPopup side="bottom" align="end" className="max-w-80">
                  <PopoverTitle>
                    <T>Details</T>
                  </PopoverTitle>
                  {change.details.length > 0 ? (
                    <ul className="mt-2 list-disc space-y-1.5 ps-4 text-sm">
                      {change.details.map((detail) => (
                        <li key={detail}>
                          <Marked text={detail} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {updates !== null ? (
                    <p className="mt-2 text-sm text-muted-foreground">
                      {gt`${plural(
                        { count: updates.count },
                        {
                          one: part`Updated once, last at ${{ time: updates.time }}`,
                          other: part`Updated ${{ count: updates.count }} times, last at ${{ time: updates.time }}`,
                        },
                      )}`}
                    </p>
                  ) : null}
                </PopoverPopup>
              </Popover>
            ) : null}
            <NotePopover
              key={`comment:${change.id}`}
              value={comment}
              title={gt`Comment on this change`}
              placeholder={gt`What do you think of this change?`}
              saveLabel={gt`Save comment`}
              onSave={onComment}
              trigger={
                <Button
                  size="icon"
                  variant={comment.trim().length > 0 ? "secondary" : "outline"}
                  aria-label={comment.trim().length > 0 ? gt`Edit comment` : gt`Comment`}
                />
              }
            >
              <MessageSquareIcon />
            </NotePopover>
          </span>
        </div>
        <h1 className="text-balance text-xl font-semibold tracking-tight @xl:text-3xl">
          <Marked text={stepTitle(change, gt)} terms={change.terms} />
        </h1>
        {change.why.length > 0 && visualOnly ? (
          <p className="max-w-2xl text-base text-muted-foreground @xl:text-lg">
            <Marked text={change.why.replace(/^why:\s*/i, "")} terms={change.terms} />
          </p>
        ) : change.why.length > 0 ? (
          <p className="max-w-2xl text-base text-muted-foreground @xl:text-lg">
            <T>
              Why:{" "}
              <Var>
                <Marked text={change.why.replace(/^why:\s*/i, "")} terms={change.terms} />
              </Var>
            </T>
          </p>
        ) : null}
        {change.id === UNDESCRIBED_CHANGE_REVIEW_STEP_ID ? (
          <div className="flex flex-col items-start gap-3">
            <p className="max-w-2xl text-base text-muted-foreground @xl:text-lg">
              <T>The saved review doesn't describe these files' edits. Open one to see its code.</T>
            </p>
            {banner ? null : (
              <AskAgentButton
                label={<T>Update review</T>}
                size="compact"
                variant="outline"
                disabled={!canAsk}
                onClick={onUpdate}
              />
            )}
          </div>
        ) : null}
        {comment.trim().length > 0 ? (
          <p className="max-w-2xl rounded-lg bg-muted px-4 py-3 text-sm">
            <T>
              Your comment: <Var>{comment}</Var>
            </T>
          </p>
        ) : null}
      </section>
      {visualParts.map((changePart, partIndex) => (
        <section
          key={`${change.id}:${changePart.title}:${changePart.hunkIds.join(",")}`}
          className="flex flex-col gap-3.5"
        >
          {visualOnly &&
          visualParts.length === 1 &&
          !feedback.rows.includes(changePart.title) ? null : (
            <div className="flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <h2 className="min-w-0 flex-1 text-lg font-semibold">
                  {visualParts.length === 1 ? (
                    <T>What it looks like</T>
                  ) : (
                    <Marked text={changePart.title} />
                  )}
                </h2>
                <PartFeedbackButtons target={feedback} title={changePart.title} />
              </div>
              <PartFeedbackQuotes target={feedback} title={changePart.title} />
            </div>
          )}
          {singlePage(changePart) === "added" && changePart.page !== undefined ? (
            <code className="w-fit rounded-md border bg-foreground/5 px-2 py-1 font-mono text-sm">
              {changePart.page}
            </code>
          ) : null}
          <ScreenshotStage part={changePart} />
          <div className="flex flex-col">
            <PartCode review={review} part={changePart} />
            {partIndex === visualParts.length - 1 && otherParts.length > 0 ? (
              // The screenshots lead; how it works is there for whoever wants it.
              <Collapsible key={change.id}>
                <CollapsibleTrigger className="group flex h-9 w-full items-center gap-2 text-sm text-muted-foreground">
                  <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
                  <span className="font-medium text-foreground">
                    <T>How it works</T>
                  </span>
                  {gt`${plural(
                    { count: otherParts.length },
                    {
                      one: part`· ${{ count: otherParts.length }} part`,
                      other: part`· ${{ count: otherParts.length }} parts`,
                    },
                  )}`}
                </CollapsibleTrigger>
                {/* Clip, not hidden: a hidden panel would trap the code's sticky headers. */}
                <CollapsiblePanel className="overflow-clip">
                  <PartList
                    review={review}
                    change={change}
                    parts={otherParts}
                    feedback={feedback}
                  />
                </CollapsiblePanel>
              </Collapsible>
            ) : null}
          </div>
        </section>
      ))}
      {change.members ? (
        <div className="flex flex-col">
          {change.members.map((member, memberIndex) => (
            <MinorMemberView
              key={member.id}
              review={review}
              member={member}
              number={memberIndex + 1}
              feedback={feedback}
            />
          ))}
        </div>
      ) : otherParts.length === 0 || visualParts.length > 0 ? null : (
        <PartList review={review} change={change} parts={otherParts} feedback={feedback} />
      )}
    </>
  );
}

type ChangeReviewPart = ChangeReviewChange["parts"][number];

/** A small grey number on the title's line; the content sits under the title with a small indent. */
function PartNumber({ number }: { number: number }) {
  return <span className="w-4 shrink-0 text-sm text-muted-foreground tabular-nums">{number}</span>;
}

/**
 * One closed line (number, title, chevron) that opens to its content. Its feedback buttons sit
 * beside the trigger, not in it, so pressing one never toggles the row.
 */
function FoldRow({
  number,
  title,
  feedback,
  feedbackTitle,
  children,
}: {
  number: number;
  title: ReactNode;
  feedback?: PartFeedbackTarget;
  /** The row's title as feedback keys it, when it differs from what `title` shows. */
  feedbackTitle?: string;
  children: ReactNode;
}) {
  return (
    <Collapsible>
      <div className="group/row flex items-start gap-2">
        <CollapsibleTrigger className="group peer flex min-h-10 min-w-0 flex-1 items-baseline gap-2 py-2.5 text-start font-medium">
          <PartNumber number={number} />
          <span className="min-w-0">{title}</span>
          <ChevronRightIcon className="size-3.5 shrink-0 self-center text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
        </CollapsibleTrigger>
        {feedback && feedbackTitle !== undefined ? (
          <PartFeedbackButtons target={feedback} title={feedbackTitle} quiet />
        ) : null}
      </div>
      {feedback && feedbackTitle !== undefined ? (
        <PartFeedbackQuotes target={feedback} title={feedbackTitle} className="ps-6 pb-2.5" />
      ) : null}
      {/* Clip, not hidden: a hidden panel would trap the code's sticky headers. */}
      <CollapsiblePanel className="overflow-clip">
        <div className="flex min-w-0 max-w-3xl flex-col gap-3.5 ps-6 pb-4">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** A change's parts as a short list of titles; each opens to its before, after, example and code. */
function PartList({
  review,
  change,
  parts,
  feedback,
}: {
  review: ChangeReview;
  change: ChangeReviewChange;
  parts: ReadonlyArray<ChangeReviewPart>;
  feedback: PartFeedbackTarget;
}) {
  return (
    <div className="flex flex-col">
      {parts.map((changePart, partIndex) => (
        <FoldRow
          key={`${change.id}:${changePart.title}:${changePart.hunkIds.join(",")}`}
          number={partIndex + 1}
          title={<Marked text={changePart.title} />}
          feedback={feedback}
          feedbackTitle={changePart.title}
        >
          <PartBody review={review} part={changePart} />
        </FoldRow>
      ))}
    </div>
  );
}

/** One minor change inside the "Minor changes" step, with the model's text as written. */
function MinorMemberView({
  review,
  member,
  number,
  feedback,
}: {
  review: ChangeReview;
  member: ChangeReviewChange;
  number: number;
  feedback: PartFeedbackTarget;
}) {
  if (member.undescribed === true) {
    return (
      <FoldRow
        number={number}
        title={<span className="font-mono text-sm break-all">{member.parts[0]?.title}</span>}
        feedback={feedback}
        feedbackTitle={member.parts[0]?.title ?? member.title}
      >
        {member.parts.map((memberPart) => (
          <PartBody
            key={`${memberPart.title}:${memberPart.hunkIds.join(",")}`}
            review={review}
            part={memberPart}
          />
        ))}
      </FoldRow>
    );
  }
  return (
    <FoldRow
      number={number}
      title={<Marked text={member.title} />}
      feedback={feedback}
      feedbackTitle={member.title}
    >
      {member.why.length > 0 ? (
        <p className="text-muted-foreground">
          <T>
            Why:{" "}
            <Var>
              <Marked text={member.why.replace(/^why:\s*/i, "")} />
            </Var>
          </T>
        </p>
      ) : null}
      {member.details.length > 0 ? (
        <ul className="list-disc space-y-1 ps-4 text-sm text-muted-foreground">
          {member.details.map((detail) => (
            <li key={detail}>
              <Marked text={detail} />
            </li>
          ))}
        </ul>
      ) : null}
      {member.parts.map((memberPart) => (
        <div
          key={`${memberPart.title}:${memberPart.hunkIds.join(",")}`}
          className="flex flex-col gap-3.5"
        >
          {member.parts.length > 1 ? (
            <span className="font-medium">
              <Marked text={memberPart.title} />
            </span>
          ) : null}
          <PartBody review={review} part={memberPart} />
        </div>
      ))}
    </FoldRow>
  );
}

/** Where a step's rows keep their own comments and requests; `rows` are the titles that take them. */
type PartFeedbackTarget = {
  readonly stepId: string;
  readonly rows: ReadonlyArray<string>;
  readonly session: ChangeReviewSession;
  readonly onSave: (kind: "comments" | "requests", key: string, text: string) => void;
};

function partFeedback(target: PartFeedbackTarget, title: string) {
  if (!target.rows.includes(title)) return null;
  const key = changeReviewPartKey(target.stepId, title);
  return {
    key,
    comment: target.session.comments[key]?.trim() ?? "",
    request: target.session.requests[key]?.trim() ?? "",
  };
}

/** A part's Comment and Request change buttons; `quiet` ones stay faint until wanted. */
function PartFeedbackButtons({
  target,
  title,
  quiet = false,
}: {
  target: PartFeedbackTarget;
  title: string;
  quiet?: boolean;
}) {
  const gt = useGT();
  const feedback = partFeedback(target, title);
  if (feedback === null) return null;
  const { key, comment, request } = feedback;
  const name = plainText(title);
  return (
    <span
      className={cn(
        "flex shrink-0 gap-0.5 pt-1.5",
        // Touch has no hover, so the buttons stay at full strength there.
        quiet &&
          comment.length === 0 &&
          request.length === 0 &&
          "opacity-40 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100 has-data-[popup-open]:opacity-100 peer-data-[panel-open]:opacity-100 pointer-coarse:opacity-100",
      )}
    >
      <NotePopover
        key={`comment:${key}`}
        value={comment}
        title={gt`Comment on this part`}
        placeholder={gt`What do you think of this part?`}
        saveLabel={gt`Save comment`}
        onSave={(text) => target.onSave("comments", key, text)}
        trigger={
          <Button
            size="icon-xs"
            variant={comment.length > 0 ? "secondary" : "ghost-muted"}
            aria-label={
              comment.length > 0
                ? gt`Edit comment on ${{ part: name }}`
                : gt`Comment on ${{ part: name }}`
            }
          />
        }
      >
        <MessageSquareIcon />
      </NotePopover>
      <NotePopover
        key={`request:${key}`}
        value={request}
        title={gt`Request a change to this part`}
        placeholder={gt`Say what should be different. It's sent with your review at the end.`}
        saveLabel={gt`Save request`}
        onSave={(text) => target.onSave("requests", key, text)}
        trigger={
          <Button
            size="icon-xs"
            variant={request.length > 0 ? "warning-outline" : "ghost-muted"}
            aria-label={
              request.length > 0
                ? gt`Edit change request on ${{ part: name }}`
                : gt`Request change on ${{ part: name }}`
            }
          />
        }
      >
        <FlagIcon />
      </NotePopover>
    </span>
  );
}

/** A part's saved request and comment, quoted under its title. */
function PartFeedbackQuotes({
  target,
  title,
  className,
}: {
  target: PartFeedbackTarget;
  title: string;
  className?: string;
}) {
  const feedback = partFeedback(target, title);
  if (feedback === null || (feedback.request.length === 0 && feedback.comment.length === 0)) {
    return null;
  }
  return (
    <div className={cn("flex max-w-2xl flex-col gap-2 text-sm", className)}>
      {feedback.request.length > 0 ? (
        <div className="flex flex-col gap-0.5 border-s-2 border-warning ps-3">
          <span className="flex items-center gap-1 text-xs font-medium text-warning-foreground">
            <FlagIcon className="size-3" />
            <T>Change requested</T>
          </span>
          <p className="line-clamp-2 whitespace-pre-wrap">{feedback.request}</p>
        </div>
      ) : null}
      {feedback.comment.length > 0 ? (
        <div className="flex flex-col gap-0.5 border-s-2 border-border ps-3">
          <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <MessageSquareIcon className="size-3" />
            <T>Comment</T>
          </span>
          <p className="line-clamp-2 whitespace-pre-wrap">{feedback.comment}</p>
        </div>
      ) : null}
    </div>
  );
}

function partHasShots(changePart: ChangeReviewPart) {
  return changePart.beforeImage !== undefined || changePart.afterImage !== undefined;
}

function PartBody({ review, part: changePart }: { review: ChangeReview; part: ChangeReviewPart }) {
  const hasShots = partHasShots(changePart);
  const hasStory = !hasShots && (changePart.before.length > 0 || changePart.after.length > 0);
  return (
    <>
      {hasStory ? (
        <div className="grid grid-cols-1 items-stretch gap-1 text-sm @xl:grid-cols-[minmax(0,1fr)_1.75rem_minmax(0,1fr)] @xl:text-base">
          <div className="flex flex-col gap-1 rounded-lg border px-4 py-3 text-muted-foreground">
            <span className="text-xs font-semibold">
              <T>Before</T>
            </span>
            {changePart.before.length > 0 ? <Marked text={changePart.before} /> : <T>Nothing</T>}
          </div>
          <span className="grid place-items-center text-muted-foreground">
            <ArrowRightIcon className="size-4 @max-xl:rotate-90" />
          </span>
          <div className="flex flex-col gap-1 rounded-lg bg-foreground/5 px-4 py-3">
            <span className="text-xs font-semibold text-muted-foreground">
              <T>After</T>
            </span>
            {changePart.after.length > 0 ? <Marked text={changePart.after} /> : <T>Removed</T>}
          </div>
        </div>
      ) : null}
      {hasShots ? <ScreenshotStage part={changePart} /> : null}
      {changePart.example ? (
        <div className="flex items-baseline gap-3 text-sm @xl:text-base">
          <span className="shrink-0 text-xs font-semibold text-muted-foreground">
            <T>Example</T>
          </span>
          <span>
            <Marked text={changePart.example} />
          </span>
        </div>
      ) : null}
      <PartCode review={review} part={changePart} />
    </>
  );
}

type StageView = "whole" | "close";
type ImageSize = { width: number; height: number };
type ChangeReviewBox = NonNullable<ChangeReviewImage["box"]>;

function percent(value: number) {
  return `${value * 100}%`;
}

const FRAME_HEIGHT_VH = 33;
const TALL_HEIGHT_VH = 60;
// Taller than this (height over width) is a long page: shrunk to fit, its text would be unreadable.
const LONG_PAGE_RATIO = 2.5;

/** Keeps a capture within a share of the window's height. */
function fitHeight(size: ImageSize | undefined, viewportHeight = FRAME_HEIGHT_VH) {
  return size === undefined
    ? undefined
    : { maxWidth: `calc(${viewportHeight}vh * ${size.width / size.height})` };
}

function scrollsVertically(shot: Shot) {
  return (
    shot.image?.clip !== true &&
    shot.size !== undefined &&
    shot.size.height > shot.size.width * LONG_PAGE_RATIO
  );
}

/** Shows a capture whole, a tall one (like a phone's) up to 60% of the window; a long page scrolls. */
function frameWidth(shot: Shot, viewportHeight?: number) {
  const tall = shot.size !== undefined && shot.size.height > shot.size.width;
  const fit = fitHeight(shot.size, viewportHeight ?? (tall ? TALL_HEIGHT_VH : FRAME_HEIGHT_VH));
  if (!shot.size || !fit || shot.image?.clip) return fit;
  // Allow for the frame's two one-pixel borders.
  const naturalWidth = shot.size.width + 2;
  return {
    maxWidth: scrollsVertically(shot) ? naturalWidth : `min(${naturalWidth}px, ${fit.maxWidth})`,
  };
}

/** The area shown in the close-up: the marked box with room around it, kept inside the capture. */
function closeUpArea(box: ChangeReviewBox, size: ImageSize): ChangeReviewBox {
  const pad = Math.max(24, Math.max(box.width, box.height) * 0.35);
  let left = box.x - pad;
  let right = box.x + box.width + pad;
  let top = box.y - pad;
  let bottom = box.y + box.height + pad;
  const width = right - left;
  const height = bottom - top;
  if (width < height * 1.4) {
    left -= (height * 1.4 - width) / 2;
    right += (height * 1.4 - width) / 2;
  } else if (width > height * 3) {
    top -= (width / 3 - height) / 2;
    bottom += (width / 3 - height) / 2;
  }
  left = Math.max(0, left);
  top = Math.max(0, top);
  right = Math.min(size.width, right);
  bottom = Math.min(size.height, bottom);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function PartCode({ review, part: changePart }: { review: ChangeReview; part: ChangeReviewPart }) {
  const gt = useGT();
  const settingsWrap = useClientSettings((settings) => settings.wordWrap);
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  const wrap = wrapOverride ?? settingsWrap;
  const [open, setOpen] = useState(false);
  const blocks = partCodeBlocks(review.files, changePart);
  if (blocks.length === 0) return null;
  const additions = blocks.reduce((sum, block) => sum + block.additions, 0);
  const deletions = blocks.reduce((sum, block) => sum + block.deletions, 0);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      {/* Sticks while its code scrolls past, so the code can be closed from anywhere. */}
      <div className="sticky top-0 z-20 flex h-9 items-center gap-2 bg-background">
        <CollapsibleTrigger className="group flex h-full min-w-0 flex-1 items-center gap-2 text-sm text-muted-foreground">
          <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
          <CodeIcon className="size-4 shrink-0" />
          <span className="font-medium text-foreground">
            <T>Code</T>
          </span>
          <span className="min-w-0 truncate font-mono text-xs">
            {blocks.length === 1 ? (
              blocks[0]?.file.path.split("/").at(-1)
            ) : (
              <T>
                <Var>{blocks.length}</Var> files
              </T>
            )}{" "}
            <span className="text-success-foreground">+{additions}</span>{" "}
            <span className="text-destructive-foreground">−{deletions}</span>
          </span>
        </CollapsibleTrigger>
        {open ? (
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={wrap ? gt`Disable line wrapping` : gt`Enable line wrapping`}
                variant="ghost"
                size="sm"
                pressed={wrap}
                onPressedChange={(pressed) => setWrapOverride(Boolean(pressed))}
              />
            }
            label={wrap ? gt`Disable line wrapping` : gt`Enable line wrapping`}
          >
            <TextWrapIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {/* Visible overflow keeps the file headers inside sticky. */}
      <CollapsiblePanel animate={false} className="overflow-visible">
        <div className="mt-1 flex flex-col gap-3">
          {blocks.map((block) => (
            <CodeBlockView key={block.file.path} block={block} wrap={wrap} />
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** A new page has only an After capture; a deleted page only a Before one. */
function singlePage(changePart: ChangeReviewPart): "added" | "removed" | null {
  if (changePart.change === "added" && changePart.beforeImage === undefined) return "added";
  if (changePart.change === "removed" && changePart.afterImage === undefined) return "removed";
  return null;
}

/** A side without its own box marks the same area as the other side: both show one page. */
function sideBox(image: ChangeReviewImage | undefined, otherBox: ChangeReviewBox | undefined) {
  return image?.box ?? (otherBox !== undefined && otherBox.height > 0 ? otherBox : undefined);
}

interface ViewerEntry {
  readonly side: "before" | "after";
  readonly shot: Shot;
  readonly other?: Shot;
  readonly name: string;
  readonly theme: string | undefined;
}

/**
 * Opens a group of captures in T3's image viewer, like a message's images: 1/2, 2/2 and the
 * arrow keys. Each capture keeps its red marker there.
 */
function useViewerGroup(entries: ReadonlyArray<ViewerEntry>, onOpen?: () => void) {
  const [openId, setOpenId] = useState<string | null>(null);
  const seen = new Set<string>();
  const shown = entries.flatMap((entry) => {
    const { image, url, size } = entry.shot;
    if (image === undefined || url._tag !== "Success" || seen.has(image.attachmentId)) return [];
    seen.add(image.attachmentId);
    const box = sideBox(image, entry.other?.image?.box);
    return [
      {
        id: image.attachmentId,
        item: {
          src: url.url,
          name: entry.theme === undefined ? entry.name : `${entry.name} · ${entry.theme}`,
          ...(image.clip === true ? { type: "video" as const } : {}),
          ...(box !== undefined && size !== undefined && image.clip !== true
            ? { decoration: <Marker side={entry.side} box={box} size={size} /> }
            : {}),
        },
      },
    ];
  });
  const index = shown.findIndex((entry) => entry.id === openId);
  return {
    open: (image: ChangeReviewImage) => {
      onOpen?.();
      setOpenId(image.attachmentId);
    },
    dialog:
      index === -1 ? null : (
        <ExpandedImageDialog
          preview={{ images: shown.map((entry) => entry.item), index }}
          onClose={() => setOpenId(null)}
        />
      ),
  };
}

function ScreenshotStage({ part: changePart }: { part: ChangeReviewPart }) {
  const gt = useGT();
  const appearance = useRenderedAppearance();
  const [view, setView] = useState<StageView>("whole");
  const [siteTheme, setSiteTheme] = useState<"light" | "dark" | null>(null);
  const fullHeight = useFullHeight();
  const hasDark =
    changePart.beforeImageDark !== undefined ||
    changePart.afterImageDark !== undefined ||
    (changePart.linkedFrom ?? []).some((link) => link.imageDark !== undefined);
  const dark = hasDark && (siteTheme ?? appearance) === "dark";
  const before = useScreenshot(
    dark ? (changePart.beforeImageDark ?? changePart.beforeImage) : changePart.beforeImage,
  );
  const after = useScreenshot(
    dark ? (changePart.afterImageDark ?? changePart.afterImage) : changePart.afterImage,
  );
  const otherBefore = useScreenshot(
    hasDark ? (dark ? changePart.beforeImage : changePart.beforeImageDark) : undefined,
  );
  const otherAfter = useScreenshot(
    hasDark ? (dark ? changePart.afterImage : changePart.afterImageDark) : undefined,
  );
  const themeName = (inDark: boolean) => (hasDark ? (inDark ? gt`dark` : gt`light`) : undefined);
  const viewer = useViewerGroup([
    { side: "before", shot: before, other: after, name: gt`Before`, theme: themeName(dark) },
    { side: "after", shot: after, other: before, name: gt`After`, theme: themeName(dark) },
    {
      side: "before",
      shot: otherBefore,
      other: otherAfter,
      name: gt`Before`,
      theme: themeName(!dark),
    },
    {
      side: "after",
      shot: otherAfter,
      other: otherBefore,
      name: gt`After`,
      theme: themeName(!dark),
    },
  ]);
  const themeButton = hasDark ? (
    <ThemeButton dark={dark} onToggle={() => setSiteTheme(dark ? "light" : "dark")} />
  ) : null;
  const single = singlePage(changePart);
  if (single !== null) {
    return (
      <figure className="flex flex-col gap-4 rounded-xl bg-foreground/5 p-3.5 @xl:rounded-2xl @xl:px-6 @xl:pt-5 @xl:pb-6">
        {themeButton === null && !fullHeight.available ? null : (
          <div className="flex justify-end gap-2">
            {fullHeight.available ? (
              <FullHeightButton fullHeight={fullHeight} pair={false} />
            ) : null}
            {themeButton}
          </div>
        )}
        <SingleShot
          side={single === "added" ? "after" : "before"}
          shot={single === "added" ? after : before}
          page={changePart.page}
          deleted={single === "removed"}
          fullHeight={fullHeight.on}
          onOverflow={fullHeight.report(single === "added" ? "after" : "before")}
          onOpen={viewer.open}
        />
        {fullHeight.available ? <FullHeightBar fullHeight={fullHeight} /> : null}
        <PageLinks part={changePart} kind={single} dark={dark} />
        {viewer.dialog}
      </figure>
    );
  }
  const hasBoxes = before.image?.box !== undefined || after.image?.box !== undefined;
  const closeUp = hasBoxes && view === "close";
  const canExpand = !closeUp && fullHeight.available;
  const changeWord =
    changePart.change === "added"
      ? gt`Added`
      : changePart.change === "removed"
        ? gt`Removed`
        : changePart.change === "changed"
          ? gt`Changed`
          : undefined;
  const caption = [changeWord, changePart.label ?? changePart.page]
    .filter((value) => value !== undefined && value.length > 0)
    .join(" · ");
  return (
    <figure className="flex flex-col gap-5 rounded-xl bg-foreground/5 p-3.5 @xl:rounded-2xl @xl:px-6 @xl:pt-5 @xl:pb-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {hasBoxes ? (
          <ToggleGroup
            aria-label={gt`Screenshot view`}
            value={[view]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "whole" || value === "close") setView(value);
            }}
          >
            <Toggle value="whole">
              <T>Whole page</T>
            </Toggle>
            <Toggle value="close">
              <T>Close-up</T>
            </Toggle>
          </ToggleGroup>
        ) : (
          <span />
        )}
        <span className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          {caption.length > 0 ? <span>{caption}</span> : null}
          {canExpand || themeButton !== null ? (
            <span className="flex items-center gap-2">
              {canExpand ? <FullHeightButton fullHeight={fullHeight} pair /> : null}
              {themeButton}
            </span>
          ) : null}
        </span>
      </div>
      <div
        className={cn(
          "grid items-start",
          closeUp ? "grid-cols-2 gap-4 @xl:gap-6" : "grid-cols-1 gap-6 @xl:grid-cols-2",
        )}
      >
        <StageColumn
          side="before"
          shot={before}
          otherBox={after.image?.box}
          closeUp={closeUp}
          page={changePart.page}
          fullHeight={fullHeight.on}
          onOverflow={fullHeight.report("before")}
          onOpen={viewer.open}
        />
        <StageColumn
          side="after"
          shot={after}
          otherBox={before.image?.box}
          closeUp={closeUp}
          page={changePart.page}
          fullHeight={fullHeight.on}
          onOverflow={fullHeight.report("after")}
          onOpen={viewer.open}
        />
      </div>
      {canExpand ? <FullHeightBar fullHeight={fullHeight} /> : null}
      {viewer.dialog}
    </figure>
  );
}

/** One full-height switch for every tall capture on a stage; shown only while one overflows its frame. */
function useFullHeight() {
  const [on, setOn] = useState(false);
  const [overflowing, setOverflowing] = useState({ before: false, after: false });
  return {
    on,
    available: overflowing.before || overflowing.after,
    toggle: () => setOn(!on),
    report: (side: "before" | "after") => (overflows: boolean) =>
      setOverflowing((current) =>
        current[side] === overflows ? current : { ...current, [side]: overflows },
      ),
  };
}

type FullHeight = ReturnType<typeof useFullHeight>;

function FullHeightButton({ fullHeight, pair }: { fullHeight: FullHeight; pair: boolean }) {
  const gt = useGT();
  const label = fullHeight.on
    ? pair
      ? gt`Collapse screenshots`
      : gt`Collapse screenshot`
    : gt`Show full height`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant={fullHeight.on ? "default" : "outline"}
            aria-label={label}
            aria-pressed={fullHeight.on}
            onClick={fullHeight.toggle}
          />
        }
      >
        {fullHeight.on ? <FoldVerticalIcon /> : <UnfoldVerticalIcon />}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function FullHeightBar({ fullHeight }: { fullHeight: FullHeight }) {
  return (
    <div className="flex justify-center">
      <Button size="sm-pill" variant="outline" onClick={fullHeight.toggle}>
        {fullHeight.on ? <ChevronUpIcon /> : <ChevronDownIcon />}
        {fullHeight.on ? <T>Collapse</T> : <T>Show full height</T>}
      </Button>
    </div>
  );
}

function ThemeButton({ dark, onToggle }: { dark: boolean; onToggle: () => void }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={dark ? gt`Screenshots: dark` : gt`Screenshots: light`}
            onClick={onToggle}
          />
        }
      >
        {dark ? <MoonIcon /> : <SunIcon />}
      </TooltipTrigger>
      <TooltipPopup>{dark ? <T>Dark</T> : <T>Light</T>}</TooltipPopup>
    </Tooltip>
  );
}

function useScreenshot(image: ChangeReviewImage | undefined) {
  const environmentId = use(ReviewEnvironment);
  const resource =
    image === undefined
      ? null
      : ({ _tag: "attachment", attachmentId: image.attachmentId, disposition: "inline" } as const);
  const url = useAssetUrlState(environmentId, resource);
  const refresh = useAssetUrlRefresh(environmentId, resource);
  // Recordings carry no size until the browser reads them.
  const [measured, setMeasured] = useState<{ id: string; size: ImageSize } | null>(null);
  const stored =
    image?.width !== undefined && image.height !== undefined
      ? { width: image.width, height: image.height }
      : undefined;
  return {
    image,
    url,
    refresh,
    size:
      stored ??
      (url._tag === "Success" ? url.imageDimensions : undefined) ??
      (measured !== null && measured.id === image?.attachmentId ? measured.size : undefined),
    measure: (size: ImageSize) => {
      if (image !== undefined) setMeasured({ id: image.attachmentId, size });
    },
  };
}

type Shot = ReturnType<typeof useScreenshot>;

function useClip() {
  const ref = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(false);
  const [time, setTime] = useState({ current: 0, duration: 0 });
  const read = (video: HTMLVideoElement) =>
    setTime({
      current: video.currentTime,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
    });
  return {
    ref,
    paused,
    time,
    events: {
      onPlay: () => setPaused(false),
      onPause: () => setPaused(true),
      onTimeUpdate: (event: SyntheticEvent<HTMLVideoElement>) => read(event.currentTarget),
      onDurationChange: (event: SyntheticEvent<HTMLVideoElement>) => read(event.currentTarget),
    },
    toggle: () => {
      const video = ref.current;
      if (video === null) return;
      if (video.paused) void video.play().catch(() => undefined);
      else video.pause();
    },
  };
}

type Clip = ReturnType<typeof useClip>;

/** Play or pause, how far the recording is, and how long it runs. */
function ClipControls({ clip }: { clip: Clip }) {
  const gt = useGT();
  const { current, duration } = clip.time;
  return (
    <div className="flex items-center gap-3">
      <Button
        size="icon-sm-pill"
        variant="outline"
        aria-label={clip.paused ? gt`Play` : gt`Pause`}
        onClick={clip.toggle}
      >
        {clip.paused ? <PlayIcon /> : <PauseIcon />}
      </Button>
      <span className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/15">
        <span
          className="block h-full rounded-full bg-foreground/70"
          style={{ width: percent(duration > 0 ? current / duration : 0) }}
        />
      </span>
      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {duration > 0 ? `${duration.toFixed(2)} s` : ""}
      </span>
    </div>
  );
}

function StageLine({ dashed = false }: { dashed?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("w-4 border-t-2 border-destructive", dashed ? "border-dashed" : "border-solid")}
    />
  );
}

function StageColumn({
  side,
  shot,
  otherBox,
  closeUp,
  page,
  fullHeight,
  onOverflow,
  onOpen,
}: {
  side: "before" | "after";
  shot: Shot;
  otherBox: ChangeReviewBox | undefined;
  closeUp: boolean;
  page: string | undefined;
  fullHeight: boolean;
  onOverflow: (overflows: boolean) => void;
  onOpen: (image: ChangeReviewImage) => void;
}) {
  const clip = useClip();
  const box = sideBox(shot.image, otherBox);
  const area =
    closeUp && box !== undefined && box.height > 0 && shot.size !== undefined
      ? closeUpArea(box, shot.size)
      : undefined;
  return (
    <div
      className="mx-auto flex w-full min-w-0 flex-col gap-2.5"
      style={closeUp ? fitHeight(area) : frameWidth(shot)}
    >
      <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <StageLine dashed={side === "before"} />
        {side === "before" ? <T>Before</T> : <T>After</T>}
      </span>
      <ShotFrame
        side={side}
        shot={shot}
        box={box}
        area={area}
        closeUp={closeUp}
        page={page}
        clip={clip}
        fullHeight={fullHeight}
        onOverflow={onOverflow}
        onOpen={onOpen}
      />
      {shot.image?.clip === true && !(closeUp && area === undefined) ? (
        <ClipControls clip={clip} />
      ) : null}
    </div>
  );
}

/** A capture framed like a browser window; a close-up drops the frame and shows only the area. */
function ShotFrame({
  side,
  shot,
  box,
  area,
  closeUp = false,
  page,
  clip,
  tag,
  fullHeight = false,
  onOverflow,
  onOpen,
}: {
  side: "before" | "after";
  shot: Shot;
  box: ChangeReviewBox | undefined;
  area?: ChangeReviewBox | undefined;
  closeUp?: boolean;
  page: string | undefined;
  clip?: Clip;
  tag?: ReactNode;
  fullHeight?: boolean;
  onOverflow?: (overflows: boolean) => void;
  onOpen: (image: ChangeReviewImage) => void;
}) {
  const scrollable = !closeUp && scrollsVertically(shot);
  const capped = scrollable && !fullHeight;
  const observeHeight = (content: HTMLDivElement | null) => {
    if (!content || onOverflow === undefined) return;
    const viewport = content.ownerDocument.documentElement;
    // Measure the uncapped content so the collapse controls stay available at full height.
    return observeResize([content, viewport], () => {
      onOverflow(
        shot.url._tag === "Success" &&
          content.clientHeight > Math.round((viewport.clientHeight * FRAME_HEIGHT_VH) / 100),
      );
    });
  };
  const empty = side === "before" ? <T>Nothing here before</T> : <T>Removed</T>;
  return (
    <div className="relative rounded-lg shadow-md">
      {tag === undefined ? null : (
        <span className="absolute -top-2 end-3 z-10 rounded-md bg-destructive px-2 py-0.5 text-xs font-semibold text-white">
          {tag}
        </span>
      )}
      <div className="overflow-hidden rounded-lg border bg-background">
        {closeUp ? null : (
          <div aria-hidden className="flex h-6 items-center gap-1 border-b bg-muted px-2">
            <span className="size-1.5 rounded-full bg-foreground/20" />
            <span className="size-1.5 rounded-full bg-foreground/20" />
            <span className="size-1.5 rounded-full bg-foreground/20" />
            {page !== undefined && page.length > 0 ? (
              <span className="ms-2 min-w-0 flex-1 truncate rounded-sm bg-background px-1.5 font-mono text-xs leading-4 text-muted-foreground">
                {page}
              </span>
            ) : null}
          </div>
        )}
        {shot.image === undefined || (closeUp && area === undefined) ? (
          <div className={cn("grid place-items-center p-6", closeUp ? "h-40" : "min-h-40")}>
            <span className="grid min-h-14 w-full max-w-72 place-items-center rounded-xl border-2 border-dashed border-destructive px-4 text-center text-sm text-muted-foreground">
              {empty}
            </span>
          </div>
        ) : area !== undefined && box !== undefined && shot.size !== undefined ? (
          <div
            className="relative overflow-hidden"
            style={{ aspectRatio: `${area.width} / ${area.height}` }}
          >
            <Screenshot
              shot={shot}
              image={shot.image}
              clip={clip}
              onOpen={onOpen}
              className="absolute max-w-none"
              style={{
                width: percent(shot.size.width / area.width),
                left: percent(-area.x / area.width),
                top: percent(-area.y / area.height),
              }}
            />
            <Marker
              side={side}
              box={{ ...box, x: box.x - area.x, y: box.y - area.y }}
              size={area}
            />
          </div>
        ) : (
          <div
            className={capped ? "overflow-y-auto" : undefined}
            style={capped ? { maxHeight: `${FRAME_HEIGHT_VH}vh` } : undefined}
          >
            <div ref={scrollable ? observeHeight : undefined} className="relative">
              <Screenshot
                shot={shot}
                image={shot.image}
                clip={clip}
                onOpen={onOpen}
                className="block h-auto w-full"
              />
              {box !== undefined && shot.size !== undefined ? (
                <Marker side={side} box={box} size={shot.size} />
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A new or deleted page: one capture, with the deleted one tagged. */
function SingleShot({
  side,
  shot,
  page,
  deleted,
  fullHeight,
  onOverflow,
  onOpen,
}: {
  side: "before" | "after";
  shot: Shot;
  page: string | undefined;
  deleted: boolean;
  fullHeight: boolean;
  onOverflow: (overflows: boolean) => void;
  onOpen: (image: ChangeReviewImage) => void;
}) {
  const clip = useClip();
  return (
    <div className="mx-auto flex w-full max-w-xl min-w-0 flex-col gap-2.5" style={frameWidth(shot)}>
      <ShotFrame
        side={side}
        shot={shot}
        box={shot.image?.box}
        page={page}
        clip={clip}
        fullHeight={fullHeight}
        onOverflow={onOverflow}
        onOpen={onOpen}
        {...(deleted ? { tag: <T>Deleted</T> } : {})}
      />
      {shot.image?.clip === true ? <ClipControls clip={clip} /> : null}
    </div>
  );
}

/** Where a new page is linked from, or what is left of a deleted page's links and where they go. */
function PageLinks({
  part: changePart,
  kind,
  dark,
}: {
  part: ChangeReviewPart;
  kind: "added" | "removed";
  dark: boolean;
}) {
  const links = changePart.linkedFrom;
  const chips =
    links === undefined || links.length === 0 ? null : (
      <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {links.map((link) => (
          <LinkChip key={`${link.page}:${link.where}`} link={link} dark={dark} />
        ))}
      </span>
    );
  if (kind === "added") {
    if (chips === null) return null;
    return (
      <div className="flex flex-wrap items-center justify-center gap-3 text-sm">
        <span className="font-medium">
          <T>Linked from</T>
        </span>
        {chips}
      </div>
    );
  }
  if (links === undefined && changePart.redirectsTo === undefined) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-3 text-sm">
      {links === undefined ? null : chips === null ? (
        <span className="inline-flex items-center gap-1.5">
          <CheckIcon className="size-4 text-success-foreground" />
          <T>No links left pointing here</T>
        </span>
      ) : (
        <span className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium text-warning-foreground">
            <TriangleAlertIcon className="size-4" />
            <T>Still linked from</T>
          </span>
          {chips}
        </span>
      )}
      {changePart.redirectsTo === undefined ? null : (
        <span className="text-muted-foreground">
          <T>
            Redirects to{" "}
            <Var>
              <code className="font-mono text-foreground">{changePart.redirectsTo}</code>
            </Var>
          </T>
        </span>
      )}
    </div>
  );
}

/** "/settings · list row": a chip with a hover preview, or plain muted text when there is none. */
function LinkChip({ link, dark }: { link: ChangeReviewLink; dark: boolean }) {
  const gt = useGT();
  const [previewOpen, setPreviewOpen] = useState(false);
  const light = useScreenshot(link.image);
  const darkShot = useScreenshot(link.imageDark);
  const hasDark = link.imageDark !== undefined;
  const shown = dark && hasDark ? darkShot : light;
  const other = dark && hasDark ? light : darkShot;
  const name = `${link.page} · ${link.where}`;
  // The viewer lives outside the preview, which closes as it opens so it never covers it.
  const viewer = useViewerGroup(
    [
      {
        side: "after",
        shot: shown,
        name,
        theme: hasDark ? (dark ? gt`dark` : gt`light`) : undefined,
      },
      {
        side: "after",
        shot: other,
        name,
        theme: hasDark ? (dark ? gt`light` : gt`dark`) : undefined,
      },
    ],
    () => setPreviewOpen(false),
  );
  const phrase = (
    <span>
      <code className="font-mono text-xs">{link.page}</code>
      {" · "}
      {link.where}
    </span>
  );
  if (link.image === undefined && link.linkText === undefined) {
    return <span className="text-muted-foreground">{phrase}</span>;
  }
  return (
    <>
      <Popover open={previewOpen} onOpenChange={setPreviewOpen}>
        <PopoverTrigger
          openOnHover
          render={
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm hover:bg-accent"
            />
          }
        >
          {link.image === undefined ? null : (
            <ImageIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          {phrase}
        </PopoverTrigger>
        <PopoverPopup side="top" className="w-96">
          <LinkPreview link={link} shot={shown} onOpen={viewer.open} />
        </PopoverPopup>
      </Popover>
      {viewer.dialog}
    </>
  );
}

function LinkPreview({
  link,
  shot,
  onOpen,
}: {
  link: ChangeReviewLink;
  shot: Shot;
  onOpen: (image: ChangeReviewImage) => void;
}) {
  return (
    <div className="flex flex-col gap-2.5">
      {link.linkText === undefined ? null : (
        <p className="text-sm">
          <T>
            Link text: “<Var>{link.linkText}</Var>”
          </T>
        </p>
      )}
      {shot.image === undefined ? null : (
        <div className="mx-auto w-full" style={frameWidth(shot, 40)}>
          <ShotFrame
            side="after"
            shot={shot}
            box={shot.image.box}
            page={link.page}
            onOpen={onOpen}
          />
        </div>
      )}
    </div>
  );
}

/** The red marker: dashed on Before, solid on After; a box with no height marks where something was or will be. */
function Marker({
  side,
  box,
  size,
}: {
  side: "before" | "after";
  box: ChangeReviewBox;
  size: ImageSize;
}) {
  const dashed = side === "before";
  const position = {
    left: percent(box.x / size.width),
    top: percent(box.y / size.height),
    width: percent(box.width / size.width),
  };
  if (box.height === 0) {
    return (
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute border-t-2 border-destructive",
          dashed ? "border-dashed" : "border-solid",
        )}
        style={position}
      >
        <span
          className={cn(
            "absolute whitespace-nowrap rounded-sm bg-destructive px-1 text-2xs leading-3.5 font-medium text-white",
            // Grow toward the middle of the image, so the label stays inside it at every edge.
            (box.x + box.width) / size.width < 0.5 ? "left-0" : "right-0",
            box.y / size.height < 0.12 ? "top-full mt-0.5" : "bottom-full mb-0.5",
          )}
        >
          {side === "before" ? <T>added here</T> : <T>removed here</T>}
        </span>
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        // Padding plus border sit outside the box; the shift keeps the marked area centred.
        "pointer-events-none absolute box-content -translate-x-1 -translate-y-1 rounded-md border-2 border-destructive p-0.5",
        dashed ? "border-dashed" : "border-solid",
      )}
      style={{ ...position, height: percent(box.height / size.height) }}
    />
  );
}

function Screenshot({
  shot,
  image,
  clip,
  onOpen,
  className,
  style,
}: {
  shot: Shot;
  image: ChangeReviewImage;
  clip?: Clip | undefined;
  onOpen: (image: ChangeReviewImage) => void;
  className: string;
  style?: CSSProperties;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retried, setRetried] = useState(false);
  const gt = useGT();
  const { url, size } = shot;
  const ratio = size === undefined ? undefined : { aspectRatio: `${size.width} / ${size.height}` };
  if (url._tag === "Loading") return <Skeleton className="aspect-video w-full" style={ratio} />;
  if (url._tag === "Failure" || (failedUrl === url.url && retried)) {
    return (
      <div
        className="grid aspect-video place-items-center p-4 text-center text-sm text-muted-foreground"
        style={ratio}
      >
        <T>The screenshot could not be loaded.</T>
      </div>
    );
  }
  const onError = () => {
    setFailedUrl(url.url);
    // A signed URL expires; mint a fresh one once before giving up.
    if (retried) return;
    setRetried(true);
    void shot.refresh().catch(() => undefined);
  };
  const opener = (children: ReactNode) => (
    <button
      type="button"
      aria-label={gt`Open ${image.alt}`}
      className="block w-full cursor-zoom-in"
      onClick={() => onOpen(image)}
    >
      {children}
    </button>
  );
  if (image.clip === true) {
    return opener(
      <video
        ref={clip?.ref}
        src={url.url}
        aria-label={image.alt}
        autoPlay
        muted
        loop
        playsInline
        className={className}
        style={style}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          if (video.videoWidth > 0) {
            shot.measure({ width: video.videoWidth, height: video.videoHeight });
          }
        }}
        onError={onError}
        {...clip?.events}
      />,
    );
  }
  return opener(
    <img
      src={url.url}
      alt={image.alt}
      width={size?.width}
      height={size?.height}
      loading="lazy"
      className={className}
      style={style}
      onError={onError}
    />,
  );
}

/** Barmaja: opens the file as it is now in the source's checkout, view-only outside the thread's folder. */
function OpenInFilesButton({ file }: { file: ChangeReviewFile }) {
  const gt = useGT();
  const opener = use(ReviewFileOpener);
  if (opener === null) return null;
  const reason =
    file.status === "deleted"
      ? gt`Deleted in this change`
      : opener.checkedOut
        ? null
        : gt`Not checked out on this machine`;
  return (
    <Tooltip>
      <TooltipTrigger render={<span />}>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={reason !== null}
          aria-label={reason ?? gt`Open ${{ path: file.path }} in Files`}
          onClick={() => opener.open(file.path)}
        >
          <FilesIcon />
        </Button>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{reason ?? gt`Open in Files`}</TooltipPopup>
    </Tooltip>
  );
}

function CodeBlockView({
  block,
  wrap,
}: {
  block: ReturnType<typeof partCodeBlocks>[number];
  wrap: boolean;
}) {
  const gt = useGT();
  const name = (
    <>
      <StartTruncatedPath
        path={`${block.file.previousPath ? `${block.file.previousPath} → ` : ""}${block.file.path}`}
      />
      {block.file.binary ? (
        <span className="shrink-0">
          {" · "}
          <T>binary file</T>
        </span>
      ) : null}
    </>
  );
  if (block.hunks.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-lg border bg-card py-1.5 ps-3.5 pe-1.5 font-mono text-xs text-muted-foreground">
        {name}
        <span className="ms-auto shrink-0">
          <OpenInFilesButton file={block.file} />
        </span>
      </div>
    );
  }
  return (
    <Collapsible defaultOpen>
      <div className="sticky top-9 z-10">
        <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-t-lg border bg-card py-1.5 ps-3.5 pe-10 text-start font-mono text-xs text-muted-foreground not-data-[panel-open]:rounded-b-lg">
          <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
          {name}
          <span className="ms-auto shrink-0">
            <span className="text-success-foreground">+{block.additions}</span>{" "}
            <span className="text-destructive-foreground">−{block.deletions}</span>
          </span>
        </CollapsibleTrigger>
        <span className="absolute inset-y-0 end-1.5 flex items-center">
          <OpenInFilesButton file={block.file} />
        </span>
      </div>
      <CollapsiblePanel>
        <div className="overflow-x-auto rounded-b-lg border border-t-0 bg-card pb-1.5 font-mono text-xs leading-5.5">
          {block.hunks.map((hunk, hunkIndex) => {
            const skipped = linesSkippedBefore(
              hunkIndex > 0 ? block.hunks[hunkIndex - 1] : undefined,
              hunk,
            );
            return (
              <div key={hunk.id} className={wrap ? undefined : "min-w-max"}>
                {skipped > 0 ? (
                  <div
                    className={cn(
                      "flex items-center gap-2 border-y border-dashed bg-muted/40 px-3.5 py-0.5 font-sans text-muted-foreground",
                      hunkIndex === 0 && "border-t-0",
                    )}
                  >
                    <EllipsisIcon className="size-3.5" />
                    {gt`${plural(
                      { count: skipped },
                      {
                        one: part`${{ count: skipped }} line skipped`,
                        other: part`${{ count: skipped }} lines skipped`,
                      },
                    )}`}
                  </div>
                ) : (
                  <div className={cn("h-1.5", hunkIndex > 0 && "border-t border-dashed")} />
                )}
                {hunkRows(hunk).map((row, rowIndex) => (
                  <div
                    // oxlint-disable-next-line react/no-array-index-key -- diff lines repeat and never reorder
                    key={rowIndex}
                    className={cn(
                      "flex",
                      wrap ? "whitespace-pre-wrap wrap-break-word" : "whitespace-pre",
                      row.kind === "add" && "bg-success/12",
                      row.kind === "delete" && "bg-destructive/12",
                    )}
                  >
                    <span className="w-10 shrink-0 select-none pe-2 text-end text-muted-foreground/70 tabular-nums">
                      {row.oldLine ?? ""}
                    </span>
                    <span className="w-10 shrink-0 select-none pe-2 text-end text-muted-foreground/70 tabular-nums">
                      {row.newLine ?? ""}
                    </span>
                    <span className="w-5 shrink-0 select-none text-center text-muted-foreground">
                      {row.kind === "add" ? "+" : row.kind === "delete" ? "−" : " "}
                    </span>
                    <span
                      className={cn(
                        "pe-3.5",
                        wrap && "min-w-0",
                        row.kind === "note" && "text-muted-foreground",
                      )}
                    >
                      {row.text}
                    </span>
                  </div>
                ))}
                {hunk.truncated ? (
                  <div className="px-3.5 py-1 text-muted-foreground">
                    <T>More lines in the diff panel</T>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function NotePopover({
  value,
  title,
  placeholder,
  saveLabel,
  onSave,
  trigger,
  children,
  side = "bottom",
  align = "end",
}: {
  value: string;
  title: string;
  placeholder: string;
  saveLabel: string;
  onSave: (text: string) => void;
  trigger: ReactElement;
  children: ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(value);
        setOpen(next);
      }}
    >
      <PopoverTrigger render={trigger}>{children}</PopoverTrigger>
      <PopoverPopup side={side} align={align} className="w-80 max-w-[calc(100vw-2rem)]">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(draft.trim());
            setOpen(false);
          }}
        >
          <PopoverTitle>{title}</PopoverTitle>
          <Textarea
            autoFocus
            rows={4}
            value={draft}
            placeholder={placeholder}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="flex justify-end gap-2">
            {value.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  onSave("");
                  setOpen(false);
                }}
              >
                <T>Remove</T>
              </Button>
            ) : null}
            <Button type="submit" disabled={draft.trim().length === 0}>
              {saveLabel}
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

function ReviewFooter({
  request,
  hasPrevious,
  next,
  onRequest,
  onPrevious,
  onNext,
}: {
  /** Null on the finish page, which has no change to request and nothing after it. */
  request: string | null;
  hasPrevious: boolean;
  next: ReviewStep | null;
  onRequest: (text: string) => void;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const gt = useGT();
  const requested = request !== null && request.trim().length > 0;
  return (
    <footer className="flex min-h-16 shrink-0 items-start justify-between gap-3 border-t px-4 py-3 @xl:px-8">
      {request === null ? (
        <span />
      ) : (
        <NotePopover
          value={request}
          title={gt`Request a change`}
          placeholder={gt`Say what should be different. It's sent with your review at the end.`}
          saveLabel={gt`Save request`}
          onSave={onRequest}
          side="top"
          align="start"
          trigger={
            <Button
              variant={requested ? "warning-outline" : "outline"}
              aria-label={requested ? gt`Change requested` : gt`Request change`}
            />
          }
        >
          <FlagIcon />
          <span className="@max-xl:hidden">
            {requested ? <T>Change requested</T> : <T>Request change</T>}
          </span>
        </NotePopover>
      )}
      {/* Fixed sizes keep Next under the pointer from one change to the next. */}
      <div className="flex min-w-0 flex-col items-end gap-1">
        <div className="flex gap-2">
          <Button
            variant="outline"
            className={cn("w-28 @max-xl:w-9", !hasPrevious && "invisible")}
            aria-label={gt`Previous change`}
            aria-hidden={!hasPrevious}
            disabled={!hasPrevious}
            onClick={onPrevious}
          >
            <ChevronLeftIcon />
            <span className="@max-xl:hidden">
              <T>Previous</T>
            </span>
          </Button>
          <Button
            className={cn("w-36", request === null && "invisible")}
            aria-hidden={request === null}
            disabled={request === null}
            onClick={onNext}
          >
            {next ? <T>Next</T> : <T>Finish review</T>}
            <ChevronRightIcon />
          </Button>
        </div>
        <span className="h-4 w-full max-w-full truncate text-end text-xs text-muted-foreground @max-xl:max-w-46 @xl:max-w-66">
          {next ? plainText(stepTitle(next, gt)) : null}
        </span>
      </div>
    </footer>
  );
}

function FinishView({
  review,
  session,
  verdict,
  busy,
  onGoTo,
  onNote,
  onRequestChanges,
  onDecide,
}: {
  review: ChangeReview;
  session: ChangeReviewSession;
  verdict: "approved" | "rejected" | null;
  busy: boolean;
  onGoTo: (position: string) => void;
  onNote: (note: string) => void;
  onRequestChanges: (requested: boolean) => void;
  onDecide: (verdict: "approved" | "rejected" | null) => void;
}) {
  const gt = useGT();
  const main = reviewSteps(review);
  const viewedMain = main.filter((change) => session.viewed.includes(viewKey(change))).length;
  const rows = changeReviewFeedbackRows(review.changes);
  const textsAt = (key: string) => ({
    request: session.requests[key]?.trim() ?? "",
    comment: session.comments[key]?.trim() ?? "",
  });
  const feedback = main.flatMap((change, changeIndex) => {
    const parts = (rows.get(change.id) ?? []).flatMap((title) => {
      const texts = textsAt(changeReviewPartKey(change.id, title));
      return texts.request.length === 0 && texts.comment.length === 0 ? [] : [{ title, ...texts }];
    });
    const own = textsAt(change.id);
    return own.request.length === 0 && own.comment.length === 0 && parts.length === 0
      ? []
      : [{ change, number: changeIndex + 1, ...own, parts }];
  });
  const items = feedback.flatMap((item) => [item, ...item.parts]);
  const requestCount = items.filter((item) => item.request.length > 0).length;
  const commentCount = items.filter((item) => item.comment.length > 0).length;
  const requested = verdict === null && session.requestedAt !== null;
  const canRequest = hasFeedback(session) && !busy;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 @xl:mt-10">
      <section className="flex flex-col gap-3.5">
        <span className="text-sm text-muted-foreground">
          {viewedMain === main.length
            ? gt`All ${{ count: main.length }} changes viewed`
            : gt`${{ viewed: viewedMain }} of ${{ count: main.length }} changes viewed`}
        </span>
        <h1 className="text-xl font-semibold tracking-tight @xl:text-3xl">
          {verdict === "approved" ? (
            <T>Approved</T>
          ) : verdict === "rejected" ? (
            <T>Rejected</T>
          ) : requested ? (
            <T>Changes requested</T>
          ) : (
            <T>Ready to submit</T>
          )}
        </h1>
        <p className="text-base text-muted-foreground @xl:text-lg">
          {gt`${plural(
            { count: commentCount },
            {
              one: part`You left ${{ count: commentCount }} comment`,
              other: part`You left ${{ count: commentCount }} comments`,
            },
          )}`}{" "}
          {gt`${plural(
            { count: requestCount },
            {
              one: part`and ${{ count: requestCount }} change request.`,
              other: part`and ${{ count: requestCount }} change requests.`,
            },
          )}`}
        </p>
      </section>
      <div className="flex flex-col gap-4">
        {feedback.map((item) => (
          <button
            key={item.change.id}
            type="button"
            // A summary row that returns to its change, styled as a card rather than a control.
            className="flex gap-3 rounded-xl bg-muted p-4 text-start hover:bg-accent"
            onClick={() => onGoTo(item.change.id)}
          >
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold",
                item.request.length > 0 || item.parts.some((value) => value.request.length > 0)
                  ? "bg-destructive text-white"
                  : "bg-secondary text-secondary-foreground",
              )}
            >
              {item.number}
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                {gt`Change ${{ number: item.number }} · ${{ title: plainText(stepTitle(item.change, gt)) }}`}
              </span>
              {item.request.length > 0 ? (
                <span className="text-sm">
                  <T>
                    Requested: <Var>{item.request}</Var>
                  </T>
                </span>
              ) : null}
              {item.comment.length > 0 ? (
                <span className="text-sm text-muted-foreground">
                  <T>
                    Comment: <Var>{item.comment}</Var>
                  </T>
                </span>
              ) : null}
              {item.parts.map((value) => (
                <span key={value.title} className="mt-1 flex flex-col gap-0.5 border-s-2 ps-3">
                  <span className="text-xs text-muted-foreground">
                    {gt`Part · ${{ title: plainText(value.title) }}`}
                  </span>
                  {value.request.length > 0 ? (
                    <span className="text-sm">
                      <T>
                        Requested: <Var>{value.request}</Var>
                      </T>
                    </span>
                  ) : null}
                  {value.comment.length > 0 ? (
                    <span className="text-sm text-muted-foreground">
                      <T>
                        Comment: <Var>{value.comment}</Var>
                      </T>
                    </span>
                  ) : null}
                </span>
              ))}
            </span>
          </button>
        ))}
        <label className="flex flex-col gap-2 text-sm text-muted-foreground">
          <T>Overall note (optional)</T>
          <Textarea
            rows={3}
            value={session.note}
            placeholder={
              verdict === "rejected"
                ? gt`Why these changes are rejected…`
                : gt`Anything the agent should know…`
            }
            onChange={(event) => onNote(event.target.value)}
          />
        </label>
        <div className="mt-1 flex flex-wrap justify-end gap-2.5">
          {verdict === "approved" ? (
            <Button variant="outline" onClick={() => onDecide(null)} disabled={busy}>
              <T>Remove approval</T>
            </Button>
          ) : verdict === "rejected" ? (
            <Button variant="outline" onClick={() => onDecide(null)} disabled={busy}>
              <T>Remove rejection</T>
            </Button>
          ) : (
            <>
              {requested ? (
                <Button variant="outline" onClick={() => onRequestChanges(false)} disabled={busy}>
                  <T>Undo request changes</T>
                </Button>
              ) : (
                <Tooltip>
                  <TooltipTrigger render={<span />}>
                    <Button
                      variant="outline"
                      disabled={!canRequest}
                      onClick={() => onRequestChanges(true)}
                    >
                      <T>Request changes</T>
                    </Button>
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    {hasFeedback(session)
                      ? gt`Marks these changes as needing work. Send feedback in the list sends your requests to the agent.`
                      : gt`Add a change request, a comment or a note first.`}
                  </TooltipPopup>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger render={<span />}>
                  <Button
                    variant="destructive-outline"
                    onClick={() => onDecide("rejected")}
                    disabled={busy}
                  >
                    <T>Reject</T>
                  </Button>
                </TooltipTrigger>
                <TooltipPopup side="top">
                  {gt`Marks these changes as bad until they change again. Send feedback in the list asks the agent to undo them.`}
                </TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger render={<span />}>
                  <Button onClick={() => onDecide("approved")} disabled={busy}>
                    {busy ? <Spinner /> : null}
                    <T>Approve</T>
                  </Button>
                </TooltipTrigger>
                <TooltipPopup side="top">
                  {gt`Marks these changes done until they change again. Send feedback in the list tells the agent to go ahead.`}
                </TooltipPopup>
              </Tooltip>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Asks the open thread's agent; without a thread beside the panel there is no one to ask. */
function AskAgentButton({
  label,
  disabled,
  onClick,
  size,
  variant,
}: {
  label: ReactNode;
  disabled: boolean;
  onClick: () => void;
  size?: "compact";
  variant?: "outline";
}) {
  const gt = useGT();
  const button = (
    <Button
      {...(size === undefined ? {} : { size })}
      {...(variant === undefined ? {} : { variant })}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  if (!disabled) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} />}>{button}</TooltipTrigger>
      <TooltipPopup side="bottom">{gt`Choose a thread under Requests go to, to ask its agent`}</TooltipPopup>
    </Tooltip>
  );
}

function ReviewLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <span className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        <T>Loading the review.</T>
      </span>
      <Skeleton className="h-10 w-3/4" />
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-28 w-full" />
    </div>
  );
}

function ReviewNotice({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-start gap-3 @xl:mt-10">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}
