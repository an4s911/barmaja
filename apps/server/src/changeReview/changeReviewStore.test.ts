import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { applyAgentSave, materializeAgentReview, type ResolvedAgentChange } from "./agentReview.ts";
import { parseReviewDiff } from "./changeReviewDiff.ts";
import { markUncommitted } from "./changeReviewSources.ts";
import {
  copyScreenshot,
  EMPTY_STORED,
  EMPTY_STORED_SOURCE,
  readStored,
  writeStored,
} from "./changeReviewStore.ts";

const threadId = ThreadId.make("thread-review");
const projectId = ProjectId.make("project-review");
const sourceKey = "branch:feature/yearly";

const files = parseReviewDiff({
  diff: [
    "diff --git a/src/price.ts b/src/price.ts",
    "--- a/src/price.ts",
    "+++ b/src/price.ts",
    "@@ -1,2 +1,2 @@",
    " export function priceFor(plan) {",
    "-  return plan.monthly",
    "+  return plan.monthly * 10",
    "diff --git a/src/Pricing.tsx b/src/Pricing.tsx",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/Pricing.tsx",
    "@@ -0,0 +1 @@",
    "+export const Pricing = () => null",
    "",
  ].join("\n"),
}).files;

const change = (title: string, path: string, id?: string): ResolvedAgentChange => ({
  ...(id === undefined ? {} : { id }),
  kind: "visual",
  title,
  why: "Customers asked to compare plans by year.",
  parts: [{ title, before: "Monthly.", after: "Yearly.", files: [{ path }] }],
});

describe("change review store", () => {
  it.effect("keeps the agent's review across saves, updates and restarts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-change-review-" });
      const storeDir = path.join(baseDir, "change-reviews");
      const attachmentsDir = path.join(baseDir, "attachments");
      yield* fs.writeFileString(path.join(baseDir, "after.png"), "after");

      assert.deepStrictEqual(yield* readStored(storeDir, projectId), EMPTY_STORED);

      const afterImage = yield* copyScreenshot({
        attachmentsDir,
        threadId,
        cwd: baseDir,
        file: "after.png",
        alt: "After",
      });
      assert.strictEqual(
        yield* fs.readFileString(path.join(attachmentsDir, `${afterImage.attachmentId}.png`)),
        "after",
      );
      const refused = yield* copyScreenshot({
        attachmentsDir,
        threadId,
        cwd: baseDir,
        file: "notes.txt",
        alt: "Notes",
      }).pipe(Effect.flip);
      assert.include(refused.message, "must be a PNG");

      const pricing = change("Yearly prices", "src/Pricing.tsx");
      const first = applyAgentSave(
        null,
        {
          title: "Yearly pricing",
          changes: [{ ...pricing, parts: pricing.parts.map((part) => ({ ...part, afterImage })) }],
        },
        "2026-12-12T10:00:00.000Z",
      );
      assert.isTrue(first.ok);
      if (!first.ok) return;
      yield* writeStored(storeDir, projectId, {
        ...EMPTY_STORED,
        sources: { [sourceKey]: { ...EMPTY_STORED_SOURCE, agent: first.review } },
      });

      // price.ts is not described yet, so it is listed at the end and the review is outdated.
      const stored = (yield* readStored(storeDir, projectId)).sources[sourceKey]?.agent ?? null;
      assert.isNotNull(stored);
      if (stored === null) return;
      const shown = materializeAgentReview(stored, files);
      assert.isNotNull(shown);
      if (shown === null) return;
      assert.deepStrictEqual(
        shown.changes.map((item) => item.id),
        ["a1", "c1"],
      );
      assert.isTrue(shown.outdated);
      assert.deepStrictEqual(shown.changes[0]?.parts[0]?.afterImage, afterImage);

      const second = applyAgentSave(
        stored,
        {
          changes: [
            change("Yearly prices only", "src/Pricing.tsx", "a1"),
            change("Ten months per year", "src/price.ts"),
          ],
        },
        "2026-12-12T11:30:00.000Z",
      );
      assert.isTrue(second.ok);
      if (!second.ok) return;
      const updated = materializeAgentReview(second.review, files);
      assert.isNotNull(updated);
      if (updated === null) return;
      assert.deepStrictEqual(
        updated.changes.map((item) => [item.id, item.title, item.updates?.count ?? 0]),
        [
          ["a1", "Yearly prices only", 1],
          ["a2", "Ten months per year", 0],
        ],
      );
      assert.isFalse(updated.outdated);
      assert.strictEqual(second.review.title, "Yearly pricing");

      const unknown = applyAgentSave(
        second.review,
        { changes: [change("Gone", "src/price.ts", "a9")] },
        "2026-12-12T12:00:00.000Z",
      );
      assert.isFalse(unknown.ok);

      // Once none of the described code is in the diff, there is no saved review to show.
      const unrelated = parseReviewDiff({
        diff: [
          "diff --git a/README.md b/README.md",
          "--- a/README.md",
          "+++ b/README.md",
          "@@ -1 +1 @@",
          "-old",
          "+new",
          "",
        ].join("\n"),
      }).files;
      assert.isNull(materializeAgentReview(second.review, unrelated));
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layerDigest))),
  );
});

describe("markUncommitted", () => {
  it("marks only the hunks whose new lines overlap an uncommitted edit", () => {
    const diff = (hunks: ReadonlyArray<string>) =>
      parseReviewDiff({
        diff: [
          "diff --git a/src/a.ts b/src/a.ts",
          "--- a/src/a.ts",
          "+++ b/src/a.ts",
          ...hunks,
          "",
        ].join("\n"),
      }).files;
    const branch = diff(["@@ -1 +1 @@", "-a", "+b", "@@ -40 +40 @@", "-c", "+d"]);
    const pending = diff(["@@ -40 +40 @@", "-c", "+d"]);
    const marked = markUncommitted(branch, pending);
    assert.deepStrictEqual(
      marked[0]?.hunks.map((hunk) => hunk.uncommitted === true),
      [false, true],
    );
  });
});
