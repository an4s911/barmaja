import { useGT } from "gt-react";

import { SettingsRow } from "../settings/settingsLayout";
import { useSearchableSetting } from "../settings/settingsSearch";
import { ScopedSwitch } from "../settings/ScopedSwitch";
import { useScopedSettings, useUpdateScopedSettings } from "../settings/useScopedSettings";

/** Barmaja: change review is opt-in; off hides its panel, buttons and agent tool. */
export function ChangeReviewEnabledRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["changeReviewEnabled"]}
      {...setting("change-review")}
      description={gt`Review a project's changes step by step in the right panel, and let agents save what they changed for you to review.`}
      control={
        <ScopedSwitch
          settingKeys={["changeReviewEnabled"]}
          checked={settings.changeReviewEnabled}
          onCheckedChange={(checked) => updateSettings({ changeReviewEnabled: Boolean(checked) })}
          aria-label={gt`Change review`}
        />
      }
    />
  );
}
