import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  ChangeReview,
  ChangeReviewChange,
  ChangeReviewImage,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, Var } from "gt-react";
import {
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CodeIcon,
  EllipsisIcon,
  FlagIcon,
  InfoIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  ListChecksIcon,
} from "lucide-react";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useEffect,
  useEffectEvent,
  useState,
} from "react";

import { useAssetUrlState } from "~/assets/assetUrls";

import { m } from "~/i18n/messages";
import { cn, newMessageId } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { reviewEnvironment } from "~/state/review";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { useCloseAppModal } from "../sidebar/mainAppLocation";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildChangeRequestMessage,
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
  viewKey,
  visit,
} from "./changeReview.logic";
import {
  type ChangeReviewLoad,
  changeReviewSessionKey,
  useChangeReviewLoadStore,
  useChangeReviewStore,
} from "./changeReviewStore";

const LOADING: ChangeReviewLoad = { status: "loading" };

// Screenshots are minted per environment; the review itself carries only attachment ids.
const ReviewEnvironment = createContext<EnvironmentId | null>(null);

type ReviewRequest = "load" | "generate" | "regenerate";

export function ChangeReviewPage({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const gt = useGT();
  const threadHref = `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  const closeModal = useCloseAppModal(threadHref);
  const thread = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const canReview = useAtomValue(reviewEnvironment.changeReview.permissionAtom(environmentId));
  const getReview = useAtomCommand(reviewEnvironment.changeReview, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const threadKey = `${environmentId}:${threadId}`;
  const load =
    useChangeReviewLoadStore((state) => state.loads.find(([key]) => key === threadKey)?.[1]) ??
    LOADING;
  const setLoad = (next: ChangeReviewLoad) =>
    useChangeReviewLoadStore.getState().setLoad(threadKey, next);
  const [sending, setSending] = useState(false);
  const review = load.status === "ready" ? load.review : null;
  const sessionKey =
    review === null ? null : changeReviewSessionKey(environmentId, threadId, review.diffHash);
  const session =
    useChangeReviewStore((state) => (sessionKey === null ? null : state.sessions[sessionKey])) ??
    EMPTY_CHANGE_REVIEW_SESSION;
  const update = (change: (session: ChangeReviewSession) => Partial<ChangeReviewSession>) => {
    if (sessionKey !== null) useChangeReviewStore.getState().update(sessionKey, change);
  };

  const requestReview = async (request: ReviewRequest) => {
    const result = await getReview({
      environmentId,
      input: {
        threadId,
        ...(request === "generate" ? { generate: true } : {}),
        ...(request === "regenerate" ? { regenerate: true } : {}),
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setLoad({
        status: "error",
        message:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("The review could not be loaded.")),
      });
      return;
    }
    const loaded = result.value;
    setLoad({ status: "ready", review: loaded });
    const key = changeReviewSessionKey(environmentId, threadId, loaded.diffHash);
    useChangeReviewStore
      .getState()
      .update(key, (previous) => visit(loaded, previous, currentPosition(loaded, previous)));
  };
  const fetchReview = (request: ReviewRequest) => {
    setLoad({ status: "loading", ...(request === "load" ? {} : { generating: true }) });
    void requestReview(request);
  };
  const requestOnOpen = useEffectEvent(() => {
    void requestReview("load");
  });
  // The route remounts this page per thread, so only a permission change asks again.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for the thread's review once the page may
  useEffect(() => {
    if (canReview) requestOnOpen();
  }, [canReview]);

  const goTo = (position: string) => {
    if (review !== null) update((previous) => visit(review, previous, position));
  };

  const sendRequest = async () => {
    if (review === null || thread === null || sending) return;
    setSending(true);
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildChangeRequestMessage(review, session),
          attachments: [],
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "queue",
        createdAt: new Date().toISOString(),
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: m(msg("Could not send the review")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Try again in a moment.")),
      });
      return;
    }
    update(() => ({ outcome: { kind: "requested", at: new Date().toISOString() } }));
    toastManager.add({
      type: "success",
      title: m(msg("Review sent to the agent")),
    });
    closeModal();
  };

  const approve = () => {
    update(() => ({ outcome: { kind: "approved", at: new Date().toISOString() } }));
    toastManager.add({ type: "success", title: m(msg("Review approved")) });
    closeModal();
  };

  const position = review === null ? null : currentPosition(review, session);
  const changes = review === null ? [] : reviewSteps(review);
  const index = changes.findIndex((change) => change.id === position);
  const change = index === -1 ? null : changes[index];
  const order = [...changes.map((step) => step.id), FINISH_POSITION];
  const at = position === null ? -1 : order.indexOf(position);
  const stepBy = (delta: 1 | -1) => {
    const target = at === -1 ? undefined : order[at + delta];
    if (target !== undefined) goTo(target);
  };
  const onArrowKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const target = event.target;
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the review's arrow keys while the page is open
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onArrowKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <AppRouteModal label={gt`Change review`} fallbackHref={threadHref}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ReviewHeader
          threadTitle={thread?.title ?? null}
          branch={thread?.branch ?? null}
          review={review}
          session={session}
          position={position}
          onGoTo={goTo}
        />
        <ReviewEnvironment value={environmentId}>
          <ScrollArea className="min-h-0 flex-1" observeContent>
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-9 px-4 py-6 sm:px-8 sm:py-10 lg:px-12">
              {!canReview ? (
                <ReviewNotice
                  title={gt`You can't review changes here`}
                  body={gt`This connection is not allowed to run actions on this environment.`}
                />
              ) : load.status === "loading" ? (
                <ReviewLoading generating={load.generating === true} />
              ) : load.status === "error" ? (
                <ReviewNotice
                  title={gt`The review could not be loaded`}
                  body={load.message}
                  action={
                    <Button variant="outline" onClick={() => fetchReview("load")}>
                      <T>Try again</T>
                    </Button>
                  }
                />
              ) : review !== null && review.files.length === 0 && review.changes.length === 0 ? (
                <ReviewNotice
                  title={gt`Nothing to review yet`}
                  body={gt`The agent has not changed any files in this thread.`}
                />
              ) : review !== null && review.changes.length === 0 ? (
                <ReviewNotice
                  title={gt`No review saved yet`}
                  body={gt`The agent did not save a review of these changes. Generate one from the thread's changes with the change review model.`}
                  action={
                    <Button onClick={() => fetchReview("generate")}>
                      <ListChecksIcon />
                      <T>Generate review</T>
                    </Button>
                  }
                />
              ) : review !== null && change ? (
                <ChangeView
                  review={review}
                  change={change}
                  index={index}
                  total={changes.length}
                  session={session}
                  onComment={(text) =>
                    update((previous) => ({
                      comments: { ...previous.comments, [change.id]: text },
                    }))
                  }
                  onRegenerate={() => fetchReview("regenerate")}
                />
              ) : review !== null ? (
                <FinishView
                  review={review}
                  session={session}
                  sending={sending}
                  canSend={thread !== null}
                  onGoTo={goTo}
                  onNote={(note) => update(() => ({ note }))}
                  onRequestChanges={() => void sendRequest()}
                  onApprove={approve}
                />
              ) : null}
            </div>
          </ScrollArea>
        </ReviewEnvironment>
        {review !== null && at !== -1 && changes.length > 0 ? (
          <ReviewFooter
            request={change ? (session.requests[change.id] ?? "") : null}
            hasPrevious={at > 0}
            next={change ? (changes[index + 1] ?? null) : null}
            onRequest={(text) => {
              if (change)
                update((previous) => ({ requests: { ...previous.requests, [change.id]: text } }));
            }}
            onPrevious={() => stepBy(-1)}
            onNext={() => stepBy(1)}
          />
        ) : null}
      </div>
    </AppRouteModal>
  );
}

function ReviewHeader({
  threadTitle,
  branch,
  review,
  session,
  position,
  onGoTo,
}: {
  threadTitle: string | null;
  branch: string | null;
  review: ChangeReview | null;
  session: ChangeReviewSession;
  position: string | null;
  onGoTo: (position: string) => void;
}) {
  const gt = useGT();
  const changes = review === null ? [] : reviewSteps(review);
  const index = changes.findIndex((change) => change.id === position);
  const totals = review === null ? null : reviewTotals(review.files);
  const title = review?.title ?? threadTitle ?? gt`Change review`;
  return (
    <header className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b py-2 ps-4 pe-2 md:min-h-14 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:ps-5">
      <Tooltip>
        <TooltipTrigger
          render={<span className="min-w-0 truncate text-sm font-semibold" tabIndex={0} />}
        >
          {title}
        </TooltipTrigger>
        <TooltipPopup side="bottom" align="start">
          <span className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {threadTitle ? (
              <>
                <span className="text-muted-foreground">
                  <T>Thread</T>
                </span>
                <span>{threadTitle}</span>
              </>
            ) : null}
            {branch ? (
              <>
                <span className="text-muted-foreground">
                  <T>Branch</T>
                </span>
                <span className="font-mono">{branch}</span>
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
      <div className="col-span-2 row-start-2 flex min-w-0 items-center justify-center gap-3 md:col-span-1 md:col-start-2 md:row-start-1">
        {changes.length > 0 ? (
          <span className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
            {changes.map((change, changeIndex) => (
              <ProgressSegment
                key={change.id}
                change={change}
                number={changeIndex + 1}
                current={change.id === position}
                viewed={session.viewed.includes(viewKey(change))}
                onSelect={() => onGoTo(change.id)}
              />
            ))}
          </span>
        ) : null}
        {review !== null ? (
          <span className="shrink-0 text-xs font-semibold tabular-nums">
            {position === FINISH_POSITION ? <T>Done</T> : `${index + 1} / ${changes.length}`}
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-1">
        {review !== null && position !== FINISH_POSITION ? (
          <Button size="compact" variant="outline" onClick={() => onGoTo(FINISH_POSITION)}>
            <T>Finish review</T>
          </Button>
        ) : null}
        <AppRouteModalClose />
      </div>
    </header>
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
              ? "w-6 bg-foreground sm:w-10"
              : change.kind === "minor"
                ? "w-2 sm:w-3"
                : "w-3 sm:w-6",
            !current && (viewed ? "bg-foreground/60" : "bg-border"),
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
  return step.members ? gt`Minor changes` : step.title;
}

/** Model text with its «marked» on-screen names set apart; rendered as text, never as HTML. */
function Marked({ text }: { text: string }) {
  // One inline box, so a flex-column parent lays the runs out as text rather than as rows.
  return (
    <span>
      {splitMarkedText(text).map((run, runIndex) =>
        run.marked ? (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- runs come from one fixed string
            key={runIndex}
            className="inline rounded-sm bg-foreground/6 px-1 box-decoration-clone"
          >
            {run.text}
          </span>
        ) : (
          run.text
        ),
      )}
    </span>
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
  onRegenerate,
}: {
  review: ChangeReview;
  change: ReviewStep;
  index: number;
  total: number;
  session: ChangeReviewSession;
  onComment: (text: string) => void;
  onRegenerate: () => void;
}) {
  const gt = useGT();
  const comment = session.comments[change.id] ?? "";
  const request = session.requests[change.id] ?? "";
  const updates = stepUpdates(change);
  return (
    <>
      {review.source === "fallback" ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-4 py-3 text-sm text-muted-foreground">
          <InfoIcon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">
            <T>
              These changes are grouped by file because no summary could be written:{" "}
              <Var>{review.fallbackReason ?? ""}</Var>
            </T>
          </span>
          <Button size="compact" variant="outline" onClick={onRegenerate}>
            <RefreshCwIcon />
            <T>Try again</T>
          </Button>
        </div>
      ) : review.outdated ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/32 bg-warning/8 px-4 py-3 text-sm">
          <InfoIcon className="size-4 shrink-0 text-warning-foreground" />
          <span className="min-w-0 flex-1">
            {review.source === "agent" ? (
              <T>
                The code changed in ways this review does not describe. Those edits are listed by
                file at the end.
              </T>
            ) : (
              <T>The code changed after this review was written.</T>
            )}
          </span>
          <Button size="compact" variant="outline" onClick={onRegenerate}>
            <RefreshCwIcon />
            <T>Regenerate</T>
          </Button>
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
          {request.trim().length > 0 ? (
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
        <h1 className="text-balance text-2xl font-semibold tracking-tight sm:text-4xl">
          <Marked text={stepTitle(change, gt)} />
        </h1>
        {change.why.length > 0 ? (
          <p className="max-w-2xl text-base text-muted-foreground sm:text-lg">
            <T>
              Why:{" "}
              <Var>
                <Marked text={change.why.replace(/^why:\s*/i, "")} />
              </Var>
            </T>
          </p>
        ) : null}
        {comment.trim().length > 0 ? (
          <p className="max-w-2xl rounded-lg bg-muted px-4 py-3 text-sm">
            <T>
              Your comment: <Var>{comment}</Var>
            </T>
          </p>
        ) : null}
      </section>
      <div className="flex flex-col">
        {change.members
          ? change.members.map((member, memberIndex) => (
              <MinorMemberView
                key={member.id}
                review={review}
                member={member}
                number={memberIndex + 1}
              />
            ))
          : change.parts.map((changePart, partIndex) => (
              <PartView
                key={`${change.id}:${changePart.title}:${changePart.hunkIds.join(",")}`}
                review={review}
                change={change}
                part={changePart}
                number={partIndex + 1}
              />
            ))}
      </div>
    </>
  );
}

type ChangeReviewPart = ChangeReviewChange["parts"][number];

function StepRow({
  number,
  kind,
  children,
}: {
  number: number;
  kind: ChangeReviewChange["kind"];
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 border-t py-6 sm:grid-cols-[2.5rem_minmax(0,1fr)] sm:gap-4">
      <span className={cn("text-xl font-semibold tabular-nums", kindTextClass(kind))}>
        {String(number).padStart(2, "0")}
      </span>
      <div className="flex min-w-0 max-w-3xl flex-col gap-3.5">{children}</div>
    </div>
  );
}

function PartView({
  review,
  change,
  part: changePart,
  number,
}: {
  review: ChangeReview;
  change: ChangeReviewChange;
  part: ChangeReviewPart;
  number: number;
}) {
  return (
    <StepRow number={number} kind={change.kind}>
      <span className="text-lg font-semibold">
        <Marked text={changePart.title} />
      </span>
      <PartBody review={review} part={changePart} />
    </StepRow>
  );
}

/** One minor change inside the "Minor changes" step, with the model's text as written. */
function MinorMemberView({
  review,
  member,
  number,
}: {
  review: ChangeReview;
  member: ChangeReviewChange;
  number: number;
}) {
  return (
    <StepRow number={number} kind="minor">
      <span className="text-lg font-semibold">
        <Marked text={member.title} />
      </span>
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
    </StepRow>
  );
}

function PartBody({ review, part: changePart }: { review: ChangeReview; part: ChangeReviewPart }) {
  const blocks = partCodeBlocks(review.files, changePart);
  const additions = blocks.reduce((sum, block) => sum + block.additions, 0);
  const deletions = blocks.reduce((sum, block) => sum + block.deletions, 0);
  const hasStory = changePart.before.length > 0 || changePart.after.length > 0;
  return (
    <>
      {hasStory ? (
        <div className="grid grid-cols-1 items-stretch gap-1 text-sm sm:grid-cols-[minmax(0,1fr)_1.75rem_minmax(0,1fr)] sm:text-base">
          <div className="flex flex-col gap-1 rounded-lg border px-4 py-3 text-muted-foreground">
            <span className="text-xs font-semibold">
              <T>Before</T>
            </span>
            {changePart.before.length > 0 ? <Marked text={changePart.before} /> : <T>Nothing</T>}
          </div>
          <span className="grid place-items-center text-muted-foreground">
            <ArrowRightIcon className="size-4 max-sm:rotate-90" />
          </span>
          <div className="flex flex-col gap-1 rounded-lg bg-foreground/5 px-4 py-3">
            <span className="text-xs font-semibold text-muted-foreground">
              <T>After</T>
            </span>
            {changePart.after.length > 0 ? <Marked text={changePart.after} /> : <T>Removed</T>}
          </div>
        </div>
      ) : null}
      {changePart.beforeImage || changePart.afterImage ? (
        <ScreenshotStage before={changePart.beforeImage} after={changePart.afterImage} />
      ) : null}
      {changePart.example ? (
        <div className="flex items-baseline gap-3 text-sm sm:text-base">
          <span className="shrink-0 text-xs font-semibold text-muted-foreground">
            <T>Example</T>
          </span>
          <span>
            <Marked text={changePart.example} />
          </span>
        </div>
      ) : null}
      {blocks.length > 0 ? (
        <Collapsible>
          {/* Sticks while its code scrolls past, so the code can be closed from anywhere. */}
          <CollapsibleTrigger className="group sticky top-0 z-20 flex h-9 w-full items-center gap-2 bg-background text-sm text-muted-foreground">
            <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
            <CodeIcon className="size-4 shrink-0" />
            <span className="font-medium text-foreground">
              <T>Code</T>
            </span>
            <span className="min-w-0 truncate font-mono text-xs">
              {blocks.length === 1 ? (
                blocks[0]?.file.path
              ) : (
                <T>
                  <Var>{blocks.length}</Var> files
                </T>
              )}{" "}
              <span className="text-success-foreground">+{additions}</span>{" "}
              <span className="text-destructive-foreground">−{deletions}</span>
            </span>
          </CollapsibleTrigger>
          {/* Visible overflow keeps the file headers inside sticky. */}
          <CollapsiblePanel animate={false} className="overflow-visible">
            <div className="mt-1 flex flex-col gap-3">
              {blocks.map((block) => (
                <CodeBlockView key={block.file.path} block={block} />
              ))}
            </div>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </>
  );
}

/** The agent's Before → After screenshots, side by side on a neutral stage. */
function ScreenshotStage({
  before,
  after,
}: {
  before: ChangeReviewImage | undefined;
  after: ChangeReviewImage | undefined;
}) {
  return (
    <figure className="flex flex-col gap-3 rounded-2xl bg-muted p-3 sm:p-5">
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <Screenshot image={before} label={<T>Before</T>} dashed />
        <Screenshot image={after} label={<T>After</T>} />
      </div>
    </figure>
  );
}

function Screenshot({
  image,
  label,
  dashed = false,
}: {
  image: ChangeReviewImage | undefined;
  label: ReactNode;
  dashed?: boolean;
}) {
  const environmentId = use(ReviewEnvironment);
  const url = useAssetUrlState(
    environmentId,
    image === undefined
      ? null
      : { _tag: "attachment", attachmentId: image.attachmentId, disposition: "inline" },
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        <span
          className={cn(
            "size-2.5 rounded-full border-2 border-foreground/60",
            dashed ? "border-dashed" : "bg-foreground/60",
          )}
        />
        {label}
      </span>
      {image === undefined ? (
        <div className="grid aspect-video place-items-center rounded-lg border border-dashed text-sm text-muted-foreground">
          <T>No screenshot</T>
        </div>
      ) : url._tag === "Success" ? (
        <a href={url.url} target="_blank" rel="noreferrer" className="block">
          <img
            src={url.url}
            alt={image.alt}
            loading="lazy"
            className="w-full rounded-lg bg-background shadow-md ring-1 ring-foreground/5"
          />
        </a>
      ) : url._tag === "Loading" ? (
        <Skeleton className="aspect-video w-full" />
      ) : (
        <div className="grid aspect-video place-items-center rounded-lg border text-sm text-muted-foreground">
          <T>The screenshot could not be loaded.</T>
        </div>
      )}
    </div>
  );
}

function CodeBlockView({ block }: { block: ReturnType<typeof partCodeBlocks>[number] }) {
  const gt = useGT();
  const name = (
    <span className="min-w-0 truncate">
      {block.file.previousPath ? `${block.file.previousPath} → ` : ""}
      {block.file.path}
      {block.file.binary ? (
        <span>
          {" · "}
          <T>binary file</T>
        </span>
      ) : null}
    </span>
  );
  if (block.hunks.length === 0) {
    return (
      <div className="rounded-lg border bg-card px-3.5 py-1.5 font-mono text-xs text-muted-foreground">
        {name}
      </div>
    );
  }
  return (
    <Collapsible defaultOpen>
      <CollapsibleTrigger className="group sticky top-9 z-10 flex w-full items-center gap-2 rounded-t-lg border bg-card px-3.5 py-1.5 text-start font-mono text-xs text-muted-foreground not-data-[panel-open]:rounded-b-lg">
        <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90" />
        {name}
        <span className="ms-auto shrink-0">
          <span className="text-success-foreground">+{block.additions}</span>{" "}
          <span className="text-destructive-foreground">−{block.deletions}</span>
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="overflow-x-auto rounded-b-lg border border-t-0 bg-card pb-1.5 font-mono text-xs leading-5.5">
          {block.hunks.map((hunk, hunkIndex) => {
            const skipped = linesSkippedBefore(
              hunkIndex > 0 ? block.hunks[hunkIndex - 1] : undefined,
              hunk,
            );
            return (
              <div key={hunk.id} className="min-w-max">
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
                      "flex whitespace-pre",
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
                    <span className={cn("pe-3.5", row.kind === "note" && "text-muted-foreground")}>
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
    <footer className="flex min-h-16 shrink-0 items-center justify-between gap-3 border-t px-4 py-3 sm:px-8">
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
          <span className="max-sm:hidden">
            {requested ? <T>Change requested</T> : <T>Request change</T>}
          </span>
        </NotePopover>
      )}
      {/* Fixed sizes keep Next under the pointer from one change to the next. */}
      <div className="flex min-w-0 flex-col items-end gap-1">
        <div className="flex gap-2">
          <Button
            variant="outline"
            className={cn("w-28 max-sm:w-9", !hasPrevious && "invisible")}
            aria-label={gt`Previous change`}
            aria-hidden={!hasPrevious}
            disabled={!hasPrevious}
            onClick={onPrevious}
          >
            <ChevronLeftIcon />
            <span className="max-sm:hidden">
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
        <span className="h-4 w-full max-w-full truncate text-end text-xs text-muted-foreground max-sm:max-w-46 sm:max-w-66">
          {next ? plainText(stepTitle(next, gt)) : null}
        </span>
      </div>
    </footer>
  );
}

function FinishView({
  review,
  session,
  sending,
  canSend,
  onGoTo,
  onNote,
  onRequestChanges,
  onApprove,
}: {
  review: ChangeReview;
  session: ChangeReviewSession;
  sending: boolean;
  canSend: boolean;
  onGoTo: (position: string) => void;
  onNote: (note: string) => void;
  onRequestChanges: () => void;
  onApprove: () => void;
}) {
  const gt = useGT();
  const main = reviewSteps(review);
  const viewedMain = main.filter((change) => session.viewed.includes(viewKey(change))).length;
  const feedback = main.flatMap((change, changeIndex) => {
    const request = session.requests[change.id]?.trim() ?? "";
    const comment = session.comments[change.id]?.trim() ?? "";
    return request.length === 0 && comment.length === 0
      ? []
      : [{ change, number: changeIndex + 1, request, comment }];
  });
  const requestCount = feedback.filter((item) => item.request.length > 0).length;
  const commentCount = feedback.filter((item) => item.comment.length > 0).length;
  const canRequest = hasFeedback(session) && canSend && !sending;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 sm:mt-10">
      <section className="flex flex-col gap-3.5">
        <span className="text-sm text-muted-foreground">
          {viewedMain === main.length
            ? gt`All ${{ count: main.length }} changes viewed`
            : gt`${{ viewed: viewedMain }} of ${{ count: main.length }} changes viewed`}
        </span>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-4xl">
          {session.outcome?.kind === "approved" ? (
            <T>Approved</T>
          ) : session.outcome?.kind === "requested" ? (
            <T>Changes requested</T>
          ) : (
            <T>Ready to submit</T>
          )}
        </h1>
        <p className="text-base text-muted-foreground sm:text-lg">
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
                item.request.length > 0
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
            </span>
          </button>
        ))}
        <label className="flex flex-col gap-2 text-sm text-muted-foreground">
          <T>Overall note (optional)</T>
          <Textarea
            rows={3}
            value={session.note}
            placeholder={gt`Anything the agent should know…`}
            onChange={(event) => onNote(event.target.value)}
          />
        </label>
        <div className="mt-1 flex flex-wrap justify-end gap-2.5">
          <Tooltip>
            <TooltipTrigger render={<span />}>
              <Button variant="outline" disabled={!canRequest} onClick={onRequestChanges}>
                {sending ? <Spinner /> : null}
                <T>Request changes</T>
              </Button>
            </TooltipTrigger>
            <TooltipPopup side="top">
              {hasFeedback(session)
                ? gt`Sends your requests, comments and note to the thread's agent as a new message.`
                : gt`Add a change request, a comment or a note first.`}
            </TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<span />}>
              <Button onClick={onApprove} disabled={sending}>
                <T>Approve</T>
              </Button>
            </TooltipTrigger>
            <TooltipPopup side="top">
              {gt`Marks this review done. Nothing is sent to the agent.`}
            </TooltipPopup>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

function ReviewLoading({ generating }: { generating: boolean }) {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <span className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        {generating ? (
          <T>Reading the thread's changes and writing the review. This can take a minute.</T>
        ) : (
          <T>Loading the review.</T>
        )}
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
    <div className="mx-auto flex max-w-xl flex-col items-start gap-3 sm:mt-10">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}
