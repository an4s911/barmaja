import { createFileRoute, redirect } from "@tanstack/react-router";

import { ChangeReviewStandalone } from "../components/changeReview/ChangeReviewStandalone";

/** Barmaja: the standalone change review page, which its own port serves on its own. */
export const Route = createFileRoute("/review")({
  beforeLoad: ({ context }) => {
    if (context.authGateState.status !== "authenticated") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: ChangeReviewStandalone,
});
