import { createFileRoute } from "@tanstack/react-router";

import { WarRoomPage } from "../war-room/WarRoomPage";

export const Route = createFileRoute("/_chat/war-room")({
  component: WarRoomPage,
});
