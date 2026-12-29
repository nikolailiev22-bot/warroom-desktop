/* oxlint-disable effecttsgo/node-builtin-import -- Isolated WarRoom service joins stateDir with war-room.sqlite */
/** Shared Effect service providing the singleton WarRoomEngine to HTTP routes and MCP tools. */

import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { WarRoomDB } from "./db.ts";
import { WarRoomEngine } from "./engine.ts";
import { T3WarRoomDriver } from "./t3Driver.ts";

export class WarRoomService extends Context.Service<
  WarRoomService,
  {
    readonly engine: WarRoomEngine;
  }
>()("t3/war-room/service/WarRoomService") {}

export const layer = Layer.effect(
  WarRoomService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const launch = yield* ThreadLaunchService.ThreadLaunchService;
    const threads = yield* ThreadManagementService.ThreadManagementService;

    const dbPath = NodePath.join(config.stateDir, "war-room.sqlite");
    const db = new WarRoomDB(dbPath);
    yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));

    const driver = new T3WarRoomDriver({ launch, threads });
    const engine = new WarRoomEngine(db, driver);
    return WarRoomService.of({ engine });
  }),
);
