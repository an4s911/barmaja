import { useGT } from "gt-react";
import { useRef } from "react";

import { Input } from "../ui/input";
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
    <>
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
      {settings.changeReviewEnabled ? <ChangeReviewPageRows /> : null}
    </>
  );
}

/** Where the standalone review page listens on this machine, and its address on a phone. */
function ChangeReviewPageRows() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const portEdited = useRef(false);
  const addressEdited = useRef(false);
  const port = settings.changeReviewPagePort;
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["changeReviewPagePort"]}
        title={gt`Change review page port`}
        description={gt`Opens a page on this machine (127.0.0.1) that shows only Change review, while this app runs. Point a tailnet port at it to review from a phone. Leave empty for none.`}
        control={
          <Input
            key={`port:${port ?? ""}`}
            aria-label={gt`Change review page port`}
            inputMode="numeric"
            placeholder={gt`None`}
            defaultValue={port === null ? "" : String(port)}
            onChange={() => {
              portEdited.current = true;
            }}
            onBlur={(event) => {
              if (!portEdited.current) return;
              portEdited.current = false;
              const value = event.target.value.trim();
              const next = value === "" ? null : Number(value);
              if (next !== null && !(Number.isInteger(next) && next >= 1 && next <= 65535)) {
                event.target.value = port === null ? "" : String(port);
                return;
              }
              if (next !== port) updateSettings({ changeReviewPagePort: next });
            }}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["changeReviewPhoneAddress"]}
        title={gt`Change review phone address`}
        description={gt`The page's address on your phone, such as https://my-machine.tailnet.ts.net:8444. Open on phone shows it as a QR code.`}
        control={
          <Input
            key={`address:${settings.changeReviewPhoneAddress}`}
            aria-label={gt`Change review phone address`}
            autoCapitalize="none"
            spellCheck={false}
            placeholder={gt`None`}
            defaultValue={settings.changeReviewPhoneAddress}
            onChange={() => {
              addressEdited.current = true;
            }}
            onBlur={(event) => {
              if (!addressEdited.current) return;
              addressEdited.current = false;
              const value = event.target.value.trim();
              if (value !== settings.changeReviewPhoneAddress)
                updateSettings({ changeReviewPhoneAddress: value });
            }}
          />
        }
      />
    </>
  );
}
