import { createFileRoute } from "@tanstack/react-router";
import { BarmajaSettingsPanel } from "../components/settings/BarmajaSettingsPanel";

export const Route = createFileRoute("/_chat/settings/barmaja")({
  component: BarmajaSettingsPanel,
});
