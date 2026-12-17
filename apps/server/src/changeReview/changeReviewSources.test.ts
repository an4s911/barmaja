import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { branchSourceKey, readGitSources, resolveStart } from "./changeReviewSources.ts";

const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-review-sources-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(gitLayer)("readGitSources", (it) => {
  it.effect("starts a branch at its saved start, else where it left local main", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcs = yield* VcsProcess.VcsProcess;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-review-sources-" });
      const root = path.join(dir, "repo");
      const feature = path.join(dir, "feature");
      const git = (cwd: string, ...args: ReadonlyArray<string>) =>
        vcs
          .run({ operation: "changeReviewSources.test", command: "git", cwd, args })
          .pipe(Effect.map((result) => result.stdout.trim()));
      const commit = (cwd: string, file: string) =>
        fs
          .writeFileString(path.join(cwd, file), `${file}\n`)
          .pipe(
            Effect.andThen(git(cwd, "add", file)),
            Effect.andThen(git(cwd, "commit", "-qm", file)),
            Effect.andThen(git(cwd, "rev-parse", "HEAD")),
          );

      yield* git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
      yield* fs.makeDirectory(root);
      yield* git(root, "init", "-q", "-b", "main");
      for (const [key, value] of [
        ["user.email", "review@test.local"],
        ["user.name", "Review"],
        ["commit.gpgsign", "false"],
      ]) {
        yield* git(root, "config", key!, value!);
      }
      yield* git(root, "remote", "add", "origin", path.join(dir, "origin.git"));
      const pushed = yield* commit(root, "pushed.txt");
      yield* git(root, "push", "-q", "origin", "main");
      yield* git(root, "fetch", "-q", "origin");
      const unpushed = yield* commit(root, "unpushed.txt");
      yield* git(root, "worktree", "add", "-q", "-b", "feature", feature);
      yield* commit(feature, "feature.txt");
      yield* commit(root, "later.txt");

      const filesOf = (starts?: ReadonlyMap<string, string>) =>
        readGitSources(driver, root, starts).pipe(
          Effect.map((sources) =>
            sources.find((source) => source.key === branchSourceKey("feature")),
          ),
        );

      // Main's unpushed work stays out of a branch made from it.
      const plain = yield* filesOf();
      assert.deepStrictEqual(
        plain?.files.map((file) => file.path),
        ["feature.txt"],
      );
      assert.strictEqual(plain?.baseCommit, unpushed);

      const started = yield* filesOf(new Map([[branchSourceKey("feature"), pushed]]));
      assert.deepStrictEqual(started?.files.map((file) => file.path).toSorted(), [
        "feature.txt",
        "unpushed.txt",
      ]);
      assert.isTrue(started?.startApplied);

      const later = yield* git(root, "rev-parse", "main");
      const lost = yield* filesOf(new Map([[branchSourceKey("feature"), later]]));
      assert.isTrue(lost?.startLost);
      assert.strictEqual(lost?.baseCommit, unpushed);

      // A base branch that moved on starts where the branch left it; a stray commit is refused.
      assert.deepStrictEqual(yield* resolveStart(driver, feature, "HEAD", "main"), {
        ok: true,
        commit: unpushed,
      });
      assert.isFalse((yield* resolveStart(driver, feature, "HEAD", later)).ok);
    }).pipe(Effect.scoped),
  );
});
