import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ChangeReview,
  type ChangeReviewProgress,
  EMPTY_CHANGE_REVIEW_PROGRESS,
  changeReviewFeedbackRows,
} from "@t3tools/contracts/changeReview";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";

import {
  buildFeedbackMessage,
  foldProgress,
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
            start: { commit: "0123456789abcdef", subject: "Base" },
            baseRef: "origin/anas",
          },
          review: export_,
          verdict: "approved",
          unsent: sent("branch:feature/export", export_.diffHash, {
            verdict: "approved:d4",
            note: "Looks good.\r\n\r\nThanks!",
            comments: { a1: "Keep this." },
          }),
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
            comments: { a1: "Too early." },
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
    const sections = text.split("\n\n---\n\n");
    assert.strictEqual(sections.length, 5);
    const [push = "", merge = "", reject = "", note = "", request = ""] = sections;
    assert.ok(
      push.startsWith("**Change Review · Approved ✅**  \nSource `main` · default branch `anas`"),
    );
    assert.ok(push.includes("Push the default branch."));
    assert.ok(!push.includes("> "));
    assert.strictEqual(merge.split("feature/export").length, 2);
    assert.ok(merge.includes("Source `branch:feature/export`"));
    assert.ok(!merge.includes("/work/export"));
    assert.ok(merge.includes("Merge locally into `anas`. Do not push."));
    assert.ok(merge.includes("Only changes after `0123456789`"));
    assert.ok(merge.includes("target lacks that commit or its history"));
    assert.ok(merge.includes("or the merge includes anything else"));
    for (const approval of [push, merge]) {
      assert.ok(approval.includes("Immediately before acting, call `t3_change_review_read`"));
      assert.ok(approval.includes("Stop and report unless `approved: true` and `outdated: false`"));
    }
    assert.ok(merge.includes("**Review note**\n\n> Looks good.\n> \n> Thanks!"));
    assert.ok(merge.indexOf("**Comment**") < merge.indexOf("**Agent instructions**"));
    assert.ok(merge.includes("**Comment**\n\n> Keep this."));
    assert.ok(reject.includes("**Change Review · Rejected ❌**"));
    assert.ok(reject.includes("Immediately before undoing anything, call `t3_change_review_read`"));
    assert.ok(reject.includes("Stop and report unless `rejected: true`"));
    assert.ok(reject.includes("Preserve unrelated work"));
    assert.ok(reject.includes("stash uncommitted edits"));
    assert.ok(reject.includes("Report the hash"));
    assert.ok(reject.includes("**Review note**\n\n> We are not running a sale."));
    assert.ok(reject.includes("**Comment**\n\n> Too early."));
    assert.ok(note.endsWith("**Review note**\n\n> Banner copy reads well."));
    assert.ok(request.includes("**1. Yearly price is ten months**  \n`src/price.ts`"));
    assert.ok(request.includes("**Request**\n\n> Default to yearly.\n\n**Comment**\n\n> Nice."));
    assert.ok(request.includes("**Review note**\n\n> Thanks!"));
    for (const verdict of ["approved", "rejected"] as const) {
      const followUp = buildFeedbackMessage([
        {
          source: { key: "main", kind: "main", name: "anas", branch: "anas" },
          review: main,
          verdict,
          unsent: sent("main", main.diffHash, { comments: { a1: "One\ntwo" }, note: "Later" }),
        },
      ]);
      assert.ok(followUp.includes("Follow-up"));
      assert.ok(followUp.includes("context only"));
      assert.ok(followUp.includes("**Comment**\n\n> One\n> two"));
      assert.ok(followUp.includes("**Review note**\n\n> Later"));
      assert.ok(!/Push|Revert|t3_change_review_read/.test(followUp));
    }
  });
  it("keeps part feedback through a revision that renames its part", () => {
    const withParts = (titles: ReadonlyArray<string>): ChangeReview => {
      const base = review("branch:yearly", "Yearly");
      return {
        ...base,
        changes: base.changes.map((change) => ({
          ...change,
          parts: titles.map((title) => ({ title, before: "", after: "", hunkIds: ["h1"] })),
        })),
      };
    };
    const unsentFor = (shown: ChangeReview, source: StoredSource) =>
      unsentFeedback({
        sourceKey: "branch:yearly",
        diffHash: "d1",
        review: shown,
        progress: source.progress[shown.diffHash] ?? EMPTY_CHANGE_REVIEW_PROGRESS,
        verdict: null,
        sent: sentFeedbackOf(source),
      });
    const before = withParts(["Price", "Label"]);
    let source: StoredSource = withSentTracked({
      ...EMPTY_STORED_SOURCE,
      progress: {
        [before.diffHash]: progress({
          requests: { a1: "Check rounding.", "a1::Price": "Round it." },
          comments: { "a1::Label": "Nice." },
        }),
      },
    });
    const first = unsentFor(before, source)!;
    assert.deepStrictEqual(first.requests, { a1: "Check rounding.", "a1::Price": "Round it." });
    const message = buildFeedbackMessage([
      {
        source: { key: "branch:yearly", kind: "branch", name: "yearly" },
        review: before,
        verdict: null,
        unsent: first,
      },
    ]);
    assert.ok(
      message.includes(
        "**Request**\n\n> Check rounding.\n\nPart: Price\n\n**Request**\n\n> Round it.\n\nPart: Label\n\n**Comment**\n\n> Nice.",
      ),
    );
    source = markSent(source, first);

    // The agent renames "Price"; its request moves up to the change, still counted as sent.
    const after = withParts(["Yearly price", "Label"]);
    const rows = changeReviewFeedbackRows(after.changes);
    const shown = foldProgress(rows, source.progress[after.diffHash]!);
    assert.deepStrictEqual(shown.requests, {
      a1: 'Check rounding.\n\nOn the part "Price":\nRound it.',
    });
    assert.deepStrictEqual(shown.comments, { "a1::Label": "Nice." });
    assert.strictEqual(unsentFor(after, source), null);
    // The reviewer's next save stores the folded copy; nothing turns unsent.
    source = { ...source, progress: { [after.diffHash]: shown } };
    assert.strictEqual(unsentFor(after, source), null);
    source = {
      ...source,
      progress: {
        [after.diffHash]: { ...shown, requests: { ...shown.requests, "a1::Label": "Bigger." } },
      },
    };
    const next = unsentFor(after, source)!;
    assert.deepStrictEqual(next.requests, { "a1::Label": "Bigger." });
    source = markSent(source, next, rows);
    assert.strictEqual(unsentFor(after, source), null);
  });
});
