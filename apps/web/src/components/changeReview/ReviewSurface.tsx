import { lazy, Suspense, type ComponentProps } from "react";
import type { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";

const ChangeReviewPanel = lazy(() =>
  import("./ChangeReviewPanel").then((module) => ({ default: module.ChangeReviewPanel })),
);

export function ReviewSurface({
  environmentId,
  pullRequest,
  serverThreadRef,
}: ComponentProps<typeof RightPanelSurfaceContent>) {
  return (
    <Suspense fallback={null}>
      <ChangeReviewPanel
        environmentId={environmentId}
        projectId={pullRequest.projectId}
        threadRef={serverThreadRef}
      />
    </Suspense>
  );
}
