import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  currentMainReview,
  type SavedAgentReview,
  applyAgentSave,
  materializeAgentReview,
  type ResolvedAgentChange,
} from "./agentReview.ts";
import { parseReviewDiff } from "./changeReviewDiff.ts";
import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { markUncommitted, readGitSources } from "./changeReviewSources.ts";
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

      // price.ts is not described yet, so it is listed at the end.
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
      assert.deepStrictEqual(
        shown.uncovered.map((file) => file.path),
        ["src/price.ts"],
      );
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
      assert.deepStrictEqual(updated.uncovered, []);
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

const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-change-review-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(gitLayer)("change review sources", (it) => {
  it.effect("compares a branch with the base T3 recorded for it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-change-review-git-" });
      const git = (...args: ReadonlyArray<string>) =>
        driver.execute({ operation: "test", cwd: root, args, timeoutMs: 10_000 });
      const commit = (file: string) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(root, file), `${file}\n`);
          yield* git("add", file);
          yield* git("commit", "-m", file);
        });
      yield* git("init", "-b", "main");
      yield* git("config", "user.email", "test@example.com");
      yield* git("config", "user.name", "Test");
      yield* git("config", "commit.gpgsign", "false");
      yield* commit("readme.md");
      yield* git("checkout", "-b", "work");
      for (const index of [1, 2, 3]) yield* commit(`work-${index}.md`);
      yield* git("checkout", "-b", "idea");
      yield* commit("idea.md");
      yield* git("checkout", "main");

      const idea = () =>
        readGitSources(driver, root).pipe(
          Effect.map((sources) => sources.find((source) => source.key === "branch:idea")),
        );
      const unrecorded = yield* idea();
      assert.equal(unrecorded?.baseRef, "main");
      assert.equal(unrecorded?.files.length, 4);

      yield* git("config", "branch.idea.t3-merge-base", "work");
      const recorded = yield* idea();
      assert.equal(recorded?.baseRef, "work");
      assert.deepEqual(
        recorded?.files.map((file) => file.path),
        ["idea.md"],
      );

      const files = (branch: string) =>
        readGitSources(driver, root).pipe(
          Effect.map((sources) =>
            sources.find((source) => source.key === `branch:${branch}`)?.files.map((f) => f.path),
          ),
        );
      const remote = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-change-review-remote-" });
      yield* git("init", "--bare", remote);
      yield* git("remote", "add", "origin", remote);
      yield* git("push", "origin", "main", "work");

      // The local base has a commit origin lacks; a branch built on it shows only its own.
      yield* git("checkout", "work");
      yield* commit("work-unpushed.md");
      yield* git("checkout", "-b", "on-local");
      yield* commit("on-local.md");
      yield* git("config", "branch.on-local.t3-merge-base", "work");
      yield* git("checkout", "main");
      assert.deepEqual(yield* files("on-local"), ["on-local.md"]);

      // A stale local base changes nothing for a branch made from origin's newer copy.
      yield* git("checkout", "-b", "dev");
      for (const file of ["dev-c.md", "dev-d.md"]) yield* commit(file);
      yield* git("push", "origin", "dev");
      yield* git("checkout", "main");
      yield* git("branch", "-f", "dev", "main");
      yield* git("checkout", "-b", "on-remote", "origin/dev");
      yield* commit("on-remote.md");
      yield* git("config", "branch.on-remote.t3-merge-base", "dev");
      yield* git("checkout", "main");
      assert.deepEqual(yield* files("on-remote"), ["on-remote.md"]);
    }),
  );

  it.effect("retires pushed descriptions without losing later saves or pending files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-change-review-git-" });
      const git = (...args: ReadonlyArray<string>) =>
        driver.execute({ operation: "test", cwd: root, args, timeoutMs: 10_000 });
      const commit = (file: string, text = `${file}\n`) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(root, file), text);
          yield* git("add", file);
          yield* git("commit", "-m", file);
        });
      yield* git("init", "-b", "main");
      yield* git("config", "user.email", "test@example.com");
      yield* git("config", "user.name", "Test");
      yield* git("config", "commit.gpgsign", "false");
      const remote = yield* fs.makeTempDirectoryScoped();
      yield* git("init", "--bare", "-b", "main", remote);
      yield* git("remote", "add", "origin", remote);
      yield* commit("shared.md");
      yield* git("push", "origin", "main");
      yield* commit("shared.md", "new work");
      const first = (yield* git("rev-parse", "HEAD")).stdout.trim();
      const read = (saved: SavedAgentReview | null) =>
        readGitSources(driver, root, new Map(), saved).pipe(
          Effect.map((sources) => sources.find((source) => source.kind === "main")!.main!),
        );
      const old = applyAgentSave(
        null,
        {
          title: "Old title",
          changes: Array.from({ length: 65 }, () => change("Old", "shared.md")),
        },
        "2000-01-01T00:00:00Z",
      );
      assert.isTrue(old.ok);
      if (!old.ok) return;
      const legacy = applyAgentSave(
        old.review,
        { changes: [change("New", "shared.md")] },
        "2099-01-01T00:00:00Z",
      );
      assert.isTrue(legacy.ok);
      if (!legacy.ok) return;
      const main = yield* read(legacy.review);
      const active = currentMainReview(legacy.review, main);
      assert.deepEqual(
        active?.changes.map((c) => c.id),
        ["a66"],
      );
      assert.isUndefined(active?.title);
      assert.isDefined(active?.progressKey);
      const save = applyAgentSave(
        active,
        { main, changes: [change("First", "shared.md")] },
        "2026-12-20T02:00:00Z",
      );
      assert.isTrue(save.ok);
      if (!save.ok) return;
      yield* commit("later.md");
      yield* fs.writeFileString(path.join(root, "pending.md"), "pending");
      yield* git("fetch", ".", "main:refs/remotes/origin/unrelated");
      const next = yield* read(save.review);
      assert.strictEqual(next.base, main.base);
      assert.deepEqual(
        next.files.map((file) => file.path),
        ["later.md", "shared.md", "pending.md"],
      );
      const second = applyAgentSave(
        currentMainReview(save.review, next),
        {
          main: next,
          changes: [change("Later", "later.md"), change("Pending", "pending.md")],
        },
        "2026-12-20T03:00:00Z",
      );
      assert.isTrue(second.ok);
      if (!second.ok) return;
      yield* git("push", "origin", `${first}:refs/heads/main`);
      yield* commit("shared.md", "another edit");
      const partial = yield* read(second.review);
      const kept = currentMainReview(second.review, partial)!;
      assert.deepEqual(
        kept.changes.map((c) => c.title),
        ["Later", "Pending"],
      );
      assert.deepEqual(
        materializeAgentReview(kept, partial.files)?.uncovered.map((f) => f.path),
        ["shared.md"],
      );
      const afterPartial = applyAgentSave(
        kept,
        {
          main: partial,
          changes: [change("Another", "shared.md")],
        },
        "2026-12-20T04:00:00Z",
      );
      assert.isTrue(afterPartial.ok);
      if (!afterPartial.ok) return;
      assert.deepEqual(
        afterPartial.review.changes.map((c) => c.title),
        ["Later", "Pending", "Another"],
      );
      const store = yield* fs.makeTempDirectoryScoped();
      yield* writeStored(store, projectId, {
        ...EMPTY_STORED,
        sources: { main: { ...EMPTY_STORED_SOURCE, agent: afterPartial.review } },
      });
      const restored = (yield* readStored(store, projectId)).sources.main!.agent;
      yield* git("push", "origin", "main");
      const pushed = yield* read(restored);
      assert.deepEqual(
        currentMainReview(restored, pushed)?.changes.map((c) => c.title),
        ["Pending"],
      );
      yield* commit("pending.md", "pending");
      yield* git("push", "origin", "main");
      yield* commit("pending.md", "next feature");
      assert.isNull(currentMainReview(restored, yield* read(restored)));
    }),
  );

  it.effect("leaves a merged upstream out of the main branch's unpushed work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-change-review-git-" });
      const git = (...args: ReadonlyArray<string>) =>
        driver.execute({
          operation: "test",
          cwd: root,
          args,
          timeoutMs: 10_000,
          allowNonZeroExit: true,
        });
      const commit = (file: string, text = `${file}\n`) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(root, file), text);
          yield* git("add", file);
          yield* git("commit", "-m", file);
        });
      yield* git("init", "-b", "main");
      yield* git("config", "user.email", "test@example.com");
      yield* git("config", "user.name", "Test");
      yield* git("config", "commit.gpgsign", "false");
      yield* commit("shared.md", "base\n");
      for (const remote of ["origin", "upstream"]) {
        const dir = yield* fs.makeTempDirectoryScoped({
          prefix: `t3code-change-review-${remote}-`,
        });
        yield* git("init", "--bare", dir);
        yield* git("remote", "add", remote, dir);
      }
      yield* git("push", "origin", "main");
      yield* git("checkout", "-b", "nightly");
      yield* commit("upstream.md");
      yield* commit("shared.md", "upstream\n");
      yield* git("push", "upstream", "nightly");
      yield* git("checkout", "main");
      yield* commit("own.md");
      yield* commit("shared.md", "ours\n");
      yield* git("merge", "nightly");
      yield* commit("shared.md", "ours and upstream\n");

      const main = (yield* readGitSources(driver, root)).find((source) => source.key === "main");
      assert.deepEqual(
        main?.files.map((file) => file.path),
        ["own.md", "shared.md"],
      );
    }),
  );
});
