import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";

import { ChatRightPanel } from "../chat/ChatRightPanel";
import { ChangeReviewKeepAlive } from "./ChangeReviewKeepAlive";
import { OpenReview, ReviewProject, type useReviewActions } from "./reviewActions";

export function ReviewChatRightPanel({
  review,
  projectId,
  children,
  ...panel
}: ComponentProps<typeof ChatRightPanel> & {
  review: ReturnType<typeof useReviewActions>;
  projectId: ProjectId | null;
}) {
  const hiddenReview =
    panel.open &&
    review.enabled &&
    panel.surfaces.some(
      (surface) => surface.kind === "change-review" && surface.id !== panel.activeSurfaceId,
    );
  return (
    <OpenReview value={review.add}>
      <ReviewProject value={projectId}>
        <ChatRightPanel {...panel}>
          {children}
          {hiddenReview && panel.environmentId !== null && projectId !== null ? (
            <ChangeReviewKeepAlive environmentId={panel.environmentId} projectId={projectId} />
          ) : null}
        </ChatRightPanel>
      </ReviewProject>
    </OpenReview>
  );
}
