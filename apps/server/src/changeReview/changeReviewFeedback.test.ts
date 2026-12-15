import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ChangeReview,
  type ChangeReviewProgress,
  EMPTY_CHANGE_REVIEW_PROGRESS,
  ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";

import {
  buildFeedbackMessage,
  localBaseBranch,
  markSent,
  sentFeedbackOf,
  unsentFeedback,
  verdictOf,
  withSentTracked,
} from "./changeReviewFeedback.ts";
import {
  EMPTY_STORED_SOURCE,
  readStored,
  type StoredSource,
  writeStored,
} from "./changeReviewStore.ts";

const projectId = ProjectId.make("project-feedback");

const review = (sourceKey: string, title: string): ChangeReview => ({
  projectId,
  sourceKey,
  diffHash: `agent-${sourceKey}`,
  generatedAt: "2026-12-15T00:00:00.000Z",
  source: "agent",
  title,
  files: [
    {
      path: "src/price.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
      hunks: [{ id: "h1", header: "@@ -1 +1 @@", lines: "-a\n+b", additions: 1, deletions: 1 }],
    },
  ],
  changes: [
    {
      id: "a1",
      kind: "logic",
      title: "Yearly price is «ten» months",
      why: "",
      details: [],
      parts: [{ title: "Price", before: "", after: "", hunkIds: ["h1"] }],
    },
  ],
});

const progress = (change: Partial<ChangeReviewProgress>): ChangeReviewProgress => ({
  ...EMPTY_CHANGE_REVIEW_PROGRESS,
  ...change,
});

const unsentOf = (source: StoredSource, key = "branch:yearly", diffHash = "d1") => {
  const shown = review(key, "Yearly");
  return unsentFeedback({
    sourceKey: key,
    diffHash,
    review: shown,
    progress: source.progress[shown.diffHash] ?? EMPTY_CHANGE_REVIEW_PROGRESS,
    verdict: verdictOf(source, diffHash),
    sent: sentFeedbackOf(source),
  });
};

describe("change review feedback", () => {
  it("sends each piece once, and again only after it is edited", () => {
    let source: StoredSource = withSentTracked({
      ...EMPTY_STORED_SOURCE,
      progress: {
        "agent-branch:yearly": progress({ requests: { a1: " Default to yearly. " }, note: "Hi" }),
      },
    });
    const first = unsentOf(source);
    assert.deepStrictEqual(first, {
      sourceKey: "branch:yearly",
      reviewDiffHash: "agent-branch:yearly",
      requests: { a1: "Default to yearly." },
      comments: {},
      note: "Hi",
    });
    // The reviewer types a comment after the message was built; only what it held is marked.
    source = {
      ...source,
      progress: {
        "agent-branch:yearly": progress({
          requests: { a1: "Default to yearly." },
          comments: { a1: "Nice." },
          note: "Hi",
        }),
      },
    };
    source = markSent(source, first!);
    assert.deepStrictEqual(unsentOf(source), {
      sourceKey: "branch:yearly",
      reviewDiffHash: "agent-branch:yearly",
      requests: {},
      comments: { a1: "Nice." },
    });
    source = markSent(source, unsentOf(source)!);
    assert.strictEqual(unsentOf(source), null);

    source = {
      ...source,
      progress: {
        "agent-branch:yearly": progress({
          requests: { a1: "Default to monthly." },
          comments: { a1: "Nice." },
          note: "Hi",
        }),
      },
    };
    assert.deepStrictEqual(unsentOf(source)?.requests, { a1: "Default to monthly." });
  });

  it("ties a rejection to its diff and sends a new verdict once", () => {
    let source: StoredSource = withSentTracked({ ...EMPTY_STORED_SOURCE });
    source = { ...source, rejectedDiffHash: "d1" };
    assert.strictEqual(verdictOf(source, "d1"), "rejected");
    assert.strictEqual(unsentOf(source)?.verdict, "rejected:d1");
    source = markSent(source, unsentOf(source)!);
    assert.strictEqual(unsentOf(source), null);
    // New code clears the rejection, and with it anything left to send about it.
    assert.strictEqual(verdictOf(source, "d2"), null);
    assert.strictEqual(unsentOf(source, "branch:yearly", "d2"), null);
    source = { ...source, rejectedDiffHash: null, approvedDiffHash: "d2" };
    assert.strictEqual(unsentOf(source, "branch:yearly", "d2")?.verdict, "approved:d2");
  });

  it.effect("treats approvals and old sent requests as sent in state saved before tracking", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const storeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-feedback-" });
      const legacy = {
        sources: {
          "branch:yearly": {
            agent: null,
            generated: null,
            progress: {
              "agent-branch:yearly": {
                ...EMPTY_CHANGE_REVIEW_PROGRESS,
                requests: { a1: "Default to yearly." },
                requestedAt: "2026-12-01T00:00:00.000Z",
              },
            },
            approvedDiffHash: "d1",
          },
        },
        pullRequests: [],
      };
      // Saved in the shape used before this feature: no `sent`, no `rejectedDiffHash`.
      yield* writeStored(storeDir, projectId, legacy);
      const stored = yield* readStored(storeDir, projectId);
      const source = stored.sources["branch:yearly"]!;
      assert.strictEqual(source.sent, undefined);
      assert.strictEqual(verdictOf(source, "d1"), "approved");
      assert.strictEqual(unsentOf(source), null);
      // The first write fixes that reading, so a later "Request changes" is not taken as sent.
      const tracked = withSentTracked(source);
      const edited: StoredSource = {
        ...tracked,
        progress: {
          "agent-branch:yearly": progress({
            requests: { a1: "Default to yearly." },
            comments: { a1: "Also the badge." },
            requestedAt: "2026-12-15T00:00:00.000Z",
          }),
        },
      };
      assert.deepStrictEqual(unsentOf(edited)?.comments, { a1: "Also the badge." });
      assert.strictEqual(unsentOf(edited)?.verdict, undefined);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it("names the local base branch, keeping slashes that are not a remote", () => {
    assert.strictEqual(localBaseBranch("origin/anas", ["origin", "upstream"]), "anas");
    assert.strictEqual(localBaseBranch("team/base", ["origin"]), "team/base");
  });

  it("writes one message naming each source and what to do with it", () => {
    const main = review("main", "Prices go up by one");
    const banner = review("branch:feature/banner", "Banner");
    const yearly = review("branch:feature/yearly", "Yearly");
    const coupon = review("branch:feature/coupon", "Coupon");
    const export_ = review("branch:feature/export", "Export");
    const sent = (sourceKey: string, diffHash: string, rest: object) => ({
      sourceKey,
      reviewDiffHash: diffHash,
      requests: {},
      comments: {},
      ...rest,
    });
    const text = buildFeedbackMessage(
      [
        {
          source: { key: "main", kind: "main", name: "anas", branch: "anas" },
          review: main,
          verdict: "approved",
          unsent: sent("main", main.diffHash, { verdict: "approved:d1" }),
        },
        {
          source: {
            key: "branch:feature/export",
            kind: "branch",
            name: "feature/export",
            branch: "feature/export",
            worktreePath: "/work/export",
            baseRef: "origin/anas",
          },
          review: export_,
          verdict: "approved",
          unsent: sent("branch:feature/export", export_.diffHash, { verdict: "approved:d4" }),
        },
        {
          source: {
            key: "branch:feature/coupon",
            kind: "branch",
            name: "feature/coupon",
            branch: "feature/coupon",
            worktreePath: "/work/coupon",
            baseRef: "anas",
          },
          review: coupon,
          verdict: "rejected",
          unsent: sent("branch:feature/coupon", coupon.diffHash, {
            verdict: "rejected:d2",
            note: "We are not running a sale.",
          }),
        },
        {
          source: {
            key: "branch:feature/banner",
            kind: "branch",
            name: "feature/banner",
            branch: "feature/banner",
            baseRef: "anas",
          },
          review: banner,
          verdict: null,
          unsent: sent("branch:feature/banner", banner.diffHash, {
            note: "Banner copy reads well.",
          }),
        },
        {
          source: {
            key: "branch:feature/yearly",
            kind: "branch",
            name: "feature/yearly",
            branch: "feature/yearly",
            baseRef: "anas",
          },
          review: yearly,
          verdict: null,
          unsent: sent("branch:feature/yearly", yearly.diffHash, {
            requests: { a1: "Default to yearly." },
            comments: { a1: "Nice." },
            note: "Thanks!",
          }),
        },
      ],
      ["origin"],
    );
    assert.strictEqual(
      text,
      [
        "Here is my change review feedback. Each section is one source of this project's change review, named by its source key.",
        "",
        "## Default branch `anas`, not pushed yet (source `main`)",
        "",
        'Approved. Go ahead for exactly the code I approved, with nothing added: push it to `anas`. Right before you do, call t3_change_review_read (source: "main") and check that it says approved: true and outdated: false. If not, stop and tell me.',
        "",
        "## Branch `feature/export`, worktree at /work/export (source `branch:feature/export`)",
        "",
        'Approved. Go ahead for exactly the code I approved, with nothing added: merge it into the local branch `anas`. Do not push `anas`: this approval does not cover that, and the merged result gets its own review. Right before you do, call t3_change_review_read (source: "branch:feature/export") and check that it says approved: true and outdated: false. If not, stop and tell me.',
        "",
        "## Branch `feature/coupon`, worktree at /work/coupon (source `branch:feature/coupon`)",
        "",
        'Rejected. These changes are bad, so undo them: revert them, or delete branch `feature/coupon` and its worktree at /work/coupon if they hold nothing else. Undo only the rejected changes and keep any unrelated work. Right before you undo anything, call t3_change_review_read (source: "branch:feature/coupon") and check that it says rejected: true; if not, stop and tell me. Then tell me the last commit hash, and stash rather than discard uncommitted edits, so the changes can be restored.',
        "",
        "Reason: We are not running a sale.",
        "",
        "## Branch `feature/banner` (source `branch:feature/banner`)",
        "",
        "My note on these changes:",
        "",
        "Banner copy reads well.",
        "",
        "## Branch `feature/yearly` (source `branch:feature/yearly`)",
        "",
        "I reviewed these changes. Please update them as described below.",
        "",
        "### Changes to make",
        "",
        "#### Change 1: Yearly price is ten months",
        "Files: src/price.ts",
        "Requested: Default to yearly.",
        "Comment: Nice.",
        "",
        "### Overall note",
        "Thanks!",
        "",
        "Keep every other change as it is. When you are done, list what you changed for each item above.",
      ].join("\n"),
    );
  });
});
