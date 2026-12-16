import { useGT } from "gt-react";
import { useRef } from "react";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { isElectron } from "~/env";

import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SettingResetButton,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ScopedSwitch } from "./ScopedSwitch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function BarmajaSettingsPanel() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Project reviews`}>
        <SettingsRow
          serverScoped
          settingKeys={["changeReviewEnabled"]}
          {...setting("change-review")}
          description={gt`Review a project's changes step by step in the right panel, and let agents save what they changed for you to review.`}
          control={
            <ScopedSwitch
              settingKeys={["changeReviewEnabled"]}
              checked={settings.changeReviewEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ changeReviewEnabled: Boolean(checked) })
              }
              aria-label={gt`Change review`}
            />
          }
        />
        <ChangeReviewPageRows />
      </SettingsSection>
      <SettingsSection
        title={gt`Desktop app`}
        description={
          isElectron ? undefined : gt`Open Barmaja on your desktop to change these settings.`
        }
      >
        <DesktopSwitch
          id="pinch-zoom"
          name="pinchZoomEnabled"
          description={gt`Pinch on a touchpad to zoom in place, like in a browser. While on, the background grain uses a pre-rendered image so zooming stays smooth.`}
          warning={gt`Only tested on one machine. Pinching may still stutter on other GPUs, and the grain may look slightly softer on very sharp screens.`}
        />
        <DesktopSwitch
          id="middle-click-autoscroll"
          name="middleClickAutoscrollEnabled"
          description={gt`Middle-click, then move the mouse to scroll threads and pages in the built-in browser. Takes effect after restarting the app.`}
        />
        <DesktopSwitch
          id="fork-sync-warnings"
          name="forkSyncWarningsEnabled"
          description={gt`Check GitHub every 30 minutes and show a yellow dot on the update button if a merge conflict blocks Barmaja’s upstream sync.`}
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

/** Where the standalone review page listens on this machine, and its address on a phone. */
function ChangeReviewPageRows() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const setting = useSearchableSetting();
  const portEdited = useRef(false);
  const addressEdited = useRef(false);
  const port = settings.changeReviewPagePort;
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["changeReviewPagePort"]}
        {...setting("change-review-page-port")}
        description={gt`Opens a page on this machine (127.0.0.1) that shows only Change review, while this app runs. Point a tailnet port at it to review from a phone. Leave empty for none.`}
        control={
          <Input
            disabled={!settings.changeReviewEnabled}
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
        {...setting("change-review-phone-address")}
        description={gt`The page's address on your phone, such as https://my-machine.tailnet.ts.net:8444. Open on phone shows it as a QR code.`}
        control={
          <Input
            disabled={!settings.changeReviewEnabled}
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

function DesktopSwitch({
  id,
  name,
  description,
  warning,
}: {
  id: "pinch-zoom" | "middle-click-autoscroll" | "fork-sync-warnings";
  name: "pinchZoomEnabled" | "middleClickAutoscrollEnabled" | "forkSyncWarningsEnabled";
  description: string;
  warning?: string;
}) {
  const gt = useGT();
  const setting = useSearchableSetting()(id);
  const value = useScopedSettings((settings) => settings[name]);
  const update = useUpdateScopedSettings();
  const initial = DEFAULT_UNIFIED_SETTINGS[name];
  return (
    <SettingsRow
      {...setting}
      devicePreference
      description={description}
      status={
        isElectron && warning ? <span className="block text-xs text-warning">{warning}</span> : null
      }
      resetAction={
        isElectron && value !== initial ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ setting: setting.title }} to default`}
            onClick={() => update({ [name]: initial })}
          />
        ) : null
      }
      control={
        <Switch
          disabled={!isElectron}
          checked={value}
          onCheckedChange={(checked) => update({ [name]: checked })}
          aria-label={setting.title}
        />
      }
    />
  );
}
