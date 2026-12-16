import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  ChangeReviewApproveInput,
  ChangeReviewFeedback,
  ChangeReviewMarkFeedbackSentInput,
  ChangeReviewRequestThreadInput,
  ChangeReviewError,
  ChangeReviewProgressInput,
  ChangeReviewProjectInput,
  ChangeReviewProjectState,
  ChangeReviewPullRequestInput,
  ChangeReviewSourceInput,
  ChangeReviewSourceState,
} from "./changeReview.ts";

export const methods = {
  changeReviewSubscribeProject: "changeReview.subscribeProject",
  changeReviewSubscribeSource: "changeReview.subscribeSource",
  changeReviewRefresh: "changeReview.refresh",
  changeReviewUpdateProgress: "changeReview.updateProgress",
  changeReviewApprove: "changeReview.approve",
  changeReviewPrepareFeedback: "changeReview.prepareFeedback",
  changeReviewMarkFeedbackSent: "changeReview.markFeedbackSent",
  changeReviewSetRequestThread: "changeReview.setRequestThread",
  changeReviewAddPullRequest: "changeReview.addPullRequest",
  changeReviewRemovePullRequest: "changeReview.removePullRequest",
} as const;

const ChangeReviewRpcError = Schema.Union([ChangeReviewError, EnvironmentAuthorizationError]);

const WsChangeReviewSubscribeProjectRpc = Rpc.make(methods.changeReviewSubscribeProject, {
  payload: ChangeReviewProjectInput,
  success: ChangeReviewProjectState,
  error: ChangeReviewRpcError,
  stream: true,
});

const WsChangeReviewSubscribeSourceRpc = Rpc.make(methods.changeReviewSubscribeSource, {
  payload: ChangeReviewSourceInput,
  success: ChangeReviewSourceState,
  error: ChangeReviewRpcError,
  stream: true,
});

const WsChangeReviewRefreshRpc = Rpc.make(methods.changeReviewRefresh, {
  payload: ChangeReviewProjectInput,
  error: ChangeReviewRpcError,
});

const WsChangeReviewUpdateProgressRpc = Rpc.make(methods.changeReviewUpdateProgress, {
  payload: ChangeReviewProgressInput,
  error: ChangeReviewRpcError,
});

const WsChangeReviewApproveRpc = Rpc.make(methods.changeReviewApprove, {
  payload: ChangeReviewApproveInput,
  error: ChangeReviewRpcError,
});

const WsChangeReviewPrepareFeedbackRpc = Rpc.make(methods.changeReviewPrepareFeedback, {
  payload: ChangeReviewProjectInput,
  success: ChangeReviewFeedback,
  error: ChangeReviewRpcError,
});

const WsChangeReviewMarkFeedbackSentRpc = Rpc.make(methods.changeReviewMarkFeedbackSent, {
  payload: ChangeReviewMarkFeedbackSentInput,
  error: ChangeReviewRpcError,
});

const WsChangeReviewSetRequestThreadRpc = Rpc.make(methods.changeReviewSetRequestThread, {
  payload: ChangeReviewRequestThreadInput,
  error: ChangeReviewRpcError,
});

const WsChangeReviewAddPullRequestRpc = Rpc.make(methods.changeReviewAddPullRequest, {
  payload: ChangeReviewPullRequestInput,
  error: ChangeReviewRpcError,
});

const WsChangeReviewRemovePullRequestRpc = Rpc.make(methods.changeReviewRemovePullRequest, {
  payload: ChangeReviewPullRequestInput,
  error: ChangeReviewRpcError,
});

export const rpcs = [
  WsChangeReviewSubscribeProjectRpc,
  WsChangeReviewSubscribeSourceRpc,
  WsChangeReviewRefreshRpc,
  WsChangeReviewUpdateProgressRpc,
  WsChangeReviewApproveRpc,
  WsChangeReviewPrepareFeedbackRpc,
  WsChangeReviewMarkFeedbackSentRpc,
  WsChangeReviewSetRequestThreadRpc,
  WsChangeReviewAddPullRequestRpc,
  WsChangeReviewRemovePullRequestRpc,
] as const;
