import { ClientSettingsSchema } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { applyLanguage } from "../../i18n/messages.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopPinchZoom from "../../app/DesktopPinchZoom.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../../window/DesktopTray.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CLIENT_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(ClientSettingsSchema),
  handler: Effect.fn("desktop.ipc.clientSettings.get")(function* () {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const settings = Option.getOrNull(yield* clientSettings.get);
    // Every window hydrates through here, so this applies the saved choice at startup.
    DesktopPinchZoom.setEnabled(settings?.pinchZoomEnabled ?? false);
    return settings;
  }),
});

export const setClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CLIENT_SETTINGS_CHANNEL,
  payload: ClientSettingsSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.clientSettings.set")(function* (settings) {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    const tray = yield* DesktopTray.DesktopTray;
    yield* clientSettings.set(settings);
    yield* snapShot.configure(settings);
    yield* tray.configure(settings.keepRunningInTray);
    yield* applyLanguage(settings.language);
    DesktopPinchZoom.setEnabled(settings.pinchZoomEnabled);
  }),
});
