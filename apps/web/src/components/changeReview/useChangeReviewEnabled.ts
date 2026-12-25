import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useServerConfigs } from "~/state/entities";

/** Barmaja: change review is opt-in per environment, in Settings. */
export function useChangeReviewEnabled(environmentId: EnvironmentId | null) {
  const configs = useServerConfigs();
  return (
    environmentId !== null && configs.get(environmentId)?.settings.changeReviewEnabled === true
  );
}
