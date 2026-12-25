import {
  ChangeReviewAddPullRequestToolInput,
  ChangeReviewAddPullRequestToolResult,
  ChangeReviewReadInput,
  ChangeReviewReadResult,
  ChangeReviewSaveInput,
  ChangeReviewSaveResult,
  ChangeReviewSetRequestThreadToolInput,
  ChangeReviewSetRequestThreadToolResult,
} from "@t3tools/contracts/changeReview";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ChangeReviewService from "../../../changeReview/ChangeReviewService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  ChangeReviewService.ChangeReviewService,
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

/** Barmaja: agents read and write the reviews the user walks in Change review. */
export const ChangeReviewToolkit = Toolkit.make(
  Tool.make("t3_change_review_save", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies,
    description: [
      'Save what changed so the user can review it one change at a time. Keep every text short: title ≤ 80 characters, why ≤ 140, before ≤ 140, after ≤ 140, example ≤ 100. The reviewer reads the title and why, glances at the rest and presses Next, so the title and why alone must say enough to approve the change, reject it or ask for something different. When a change touches two screens, name both. Write every title, the review\'s, each change\'s and each part\'s, as the change itself: what is different now, like "Branch reviews now compare with the parent branch, not main" or "«Checkout» is now a green «Pay now»". Never a heading, topic or branch name, like "Branch and worktree sources", "Button markup" or "feat/cart vs main". Longer text is rejected with a request to shorten it.',
      "When: at the end of every turn that changed files, with that turn's changes only, or when asked to write or update a review.",
      "Where: `source` is the review to save to (a key from t3_change_review_read or the request); leave it out to save to the branch or worktree you work in.",
      "Start: a branch's review shows its changes since the commit it starts from, fixed on its first save. On that first save, if the branch was made from a branch other than the default one, pass `base` with that branch's name or a commit; without it the review starts where the branch left the local default branch. Pass `base` later only to fix a wrong start, or when told the start is gone after a rebase.",
      'Each change is one logical change. `kind` is `logic`, `visual` (looks different on screen) or `minor` (renames, formatting, small fixes). Write in plain words for someone who doesn\'t read code, and wrap names the user sees on screen or in code in «» (the «Save» button, «parseDate»). In `terms`, list each project-specific word or piece of jargon used in the title or why, written exactly as it appears there, with what it is (term ≤ 40 characters, meaning ≤ 140, like «Owes»: "the screen listing who owes you money"); the review explains it on hover. Use `details` for anything else worth knowing. `files` lists repo-relative paths, with the changed lines in the new file when only part of a file belongs to the change.',
      'Visual changes: take a Before screenshot of the whole page BEFORE you edit, and an After screenshot of the same page when done. If the change is already made, capture Before from the base, for example in a temporary worktree. Give `page` (the path shown in the browser bar, like /pricing, never the domain), `label` (what changed, ≤ 30 characters, like "3 cards") and `change` (`added`, `changed` or `removed`). Give `beforeBox` and `afterBox`, the changed area as x, y, width and height in screenshot pixels. For something added, beforeBox is the line where it will appear (height 0); for something removed, afterBox is the line where it was. The review draws the red marker and the close-up from these boxes; don\'t draw on the screenshots. If the project has light and dark themes, also pass `beforeScreenshotDark` and `afterScreenshotDark`, taken the same way.',
      "Animations and motion: record a short MP4 or WebM clip of each side and pass it as `beforeScreenshot` and `afterScreenshot` in place of the screenshots; the review plays them with a player.",
      'New and deleted pages: for a new page, give only `afterScreenshot`, with `change` `added`. In `linkedFrom`, list each page that links to it: `page` (its path), `where` (where the link sits, ≤ 30 characters, like "footer"), `linkText` (≤ 60), and a `screenshot` of that page with `box` around the link. For a deleted page, give only `beforeScreenshot`, with `change` `removed`, `redirectsTo` (the path its old links now go to) and `linkedFrom` listing the pages that still link to it; send an empty list when none are left.',
      "To revise a change you saved earlier, send it again in full with its `id`: it keeps its place and shows as updated. Leave `id` out to add a change.",
    ].join("\n\n"),
    parameters: ChangeReviewSaveInput,
    success: ChangeReviewSaveResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileChangeReviewOff),
  Tool.make("t3_change_review_read", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies,
    description:
      "Check whether the user approved (`approved`) or rejected (`rejected`) the current diff and whether the review needs updating (`outdated`). Approved means go ahead with exactly that code: push the default branch's unpushed work, merge a branch or worktree into its local base branch (without pushing that branch), or merge a pull request. Rejected means undo those changes. Right before acting, read again: act on an approval only if `approved` is still true and `outdated` false, on a rejection only if `rejected` is still true. Read one source of this project's change review: its saved changes (ids, kinds, titles and parts) and the edits no saved change describes yet, as diff hunks. Use it before t3_change_review_save when asked to write or update a review. `source` is the key from the request, such as `main` (the default branch, whatever its name), `branch:feature-x` or a pull request key; leave it out for the branch or worktree you work in. Long diffs are cut and marked `truncated`; read the files themselves for the rest.",
    parameters: ChangeReviewReadInput,
    success: ChangeReviewReadResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileChangeReviewOff),
  Tool.make("t3_change_review_set_request_thread", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies,
    description:
      "Choose the thread that gets a project's change review requests (Send feedback, write or update the review) when the user reviews with no thread open, such as on the standalone review page. `project` is the project's id or name; leave it out for your own project. `thread` defaults to your own thread; send null to clear it, so requests go back to the thread that saved the review.",
    parameters: ChangeReviewSetRequestThreadToolInput,
    success: ChangeReviewSetRequestThreadToolResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileChangeReviewOff),
  Tool.make("t3_change_review_add_pull_request", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies,
    description:
      "Add a pull request to your project's change review, so the user can review it there; `remove: true` takes it out again. Leave `host` out for this project's host. Not for linking a pull request to a thread.",
    parameters: ChangeReviewAddPullRequestToolInput,
    success: ChangeReviewAddPullRequestToolResult,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileChangeReviewOff),
);
