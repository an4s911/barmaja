import {
  ChangeReviewSaveInput,
  ChangeReviewSaveResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ChangeReviewService from "../../../changeReview/ChangeReviewService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Barmaja: the thread's agent explains its own changes for the user's change review. */
export const ChangeReviewToolkit = Toolkit.make(
  Tool.make("t3_change_review_save", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      ChangeReviewService.ChangeReviewService,
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
    description:
      "Save what you changed so the user can review it step by step; it joins the change review of the branch or worktree you work in. Call it at the end of every turn that changed files, with that turn's changes only. Each change is one logical change: `kind` is `logic`, `visual` (looks different on screen) or `minor` (renames, formatting, small fixes). Write `title`, `why`, `before` and `after` in plain words someone who does not read code follows; add an `example` when it helps. Wrap names the user sees on screen or in code in «» (the «Save» button, «parseDate»). `files` lists repo-relative paths, with the new file's `lines` when only part of a file belongs to the change. For a visual change, take a before screenshot BEFORE you edit and an after screenshot once done, and pass their file paths as `beforeScreenshot` and `afterScreenshot`. To revise a change you saved earlier, send it again in full with its `id`: it keeps its place and shows as updated. Leave `id` out to add a change.",
    parameters: ChangeReviewSaveInput,
    success: ChangeReviewSaveResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileChangeReviewOff),
);
