import { useAtomMount } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { reviewEnvironment } from "~/state/review";
import { useChangeReviewPanelStore } from "./changeReviewStore";

const noSource = Atom.make<unknown>(null);

// Only the active tab renders its panel. Keep its data live without running the hidden
// review's keyboard shortcuts or marking newly arrived changes as viewed.
export function ChangeReviewKeepAlive({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const sourceKey = useChangeReviewPanelStore(
    (state) => state.selected[`${environmentId}:${projectId}`],
  );
  useAtomMount(reviewEnvironment.changeReviewProject({ environmentId, input: { projectId } }));
  useAtomMount(
    sourceKey === undefined
      ? noSource
      : reviewEnvironment.changeReviewSource({ environmentId, input: { projectId, sourceKey } }),
  );
  return null;
}
