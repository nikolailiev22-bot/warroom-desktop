import { createFileRoute } from "@tanstack/react-router";
import { WarRoomSettingsPanel } from "../war-room/WarRoomSettingsPanel";

export const Route = createFileRoute("/_chat/settings/warroom")({
  component: WarRoomSettingsPanel,
});
