/* oxlint-disable effecttsgo/node-builtin-import -- Isolated WarRoom HTTP integration tests create temp repo fixtures */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerHttp from "../http.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { WarRoomDB } from "./db.ts";
import { WarRoomEngine } from "./engine.ts";
import * as WarRoomHttp from "./http.ts";
import * as WarRoomService from "./service.ts";
import type { WarRoomDriver } from "./types.ts";

const VALID_TOKEN = "test-desktop-bearer-token";

const dummyDriver: WarRoomDriver = {
  async startSession() {
    return {
      threadId: "t-1",
      status: "completed",
      replyText: "ok",
      errorText: null,
      runtimeMode: "approval-required",
      runId: "r-1",
    };
  },
  async sendAndWait() {
    return {
      threadId: "t-1",
      status: "completed",
      replyText: "ok",
      errorText: null,
      runtimeMode: "approval-required",
      runId: "r-2",
    };
  },
  async readSession(threadId) {
    return {
      threadId,
      status: "idle",
      runtimeMode: "approval-required",
      worktreePath: null,
      pendingQuestion: false,
    };
  },
  async stopSession() {},
};

describe("WarRoom HTTP + CORS + body limit integration", () => {
  it("handles packaged Electron CORS, auth, repo defaults, file search, PATCH/DELETE, and >1MB image attachments", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "warroom-http-it-"));
    const repoDir = NodePath.join(tmpDir, "demo-repo");
    NodeFS.mkdirSync(NodePath.join(repoDir, "src"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(repoDir, "package.json"),
      JSON.stringify({
        name: "demo-repo",
        scripts: { test: "vitest run" },
        packageManager: "pnpm@10.0.0",
      }),
    );
    NodeFS.writeFileSync(NodePath.join(repoDir, "src", "auth.ts"), "export const ok = true;\n");

    const db = new WarRoomDB(NodePath.join(tmpDir, "war-room.sqlite"));
    const engine = new WarRoomEngine(db, dummyDriver);

    const mockAuth = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
      getSessionState: (req: { readonly headers: Record<string, string | undefined> }) => {
        const authHeader = req.headers.authorization ?? "";
        const authenticated = authHeader === `Bearer ${VALID_TOKEN}`;
        return Effect.succeed({ authenticated } as never);
      },
    } as never);

    const mockProjects = Layer.succeed(ProjectService.ProjectService, {
      snapshot: Effect.succeed({
        sequence: 1,
        projects: [
          {
            id: "proj-demo",
            title: "Demo Repo",
            workspaceRoot: repoDir,
          },
        ],
      }),
    } as never);

    const mockProviders = Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          name: "Claude",
          enabled: true,
          status: "ready",
          models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
        },
        {
          instanceId: "codex",
          driver: "codex",
          name: "Codex",
          enabled: true,
          status: "ready",
          models: [{ slug: "gpt-5.3-codex", name: "GPT-5.3 Codex" }],
        },
      ]),
    } as never);

    const layerApp = Layer.mergeAll(
      WarRoomHttp.layer.pipe(Layer.provide(ServerHttp.layerApiBodyLimit)),
      ServerHttp.layerBrowserApiCors,
    ).pipe(
      Layer.provideMerge(Layer.succeed(WarRoomService.WarRoomService, { engine })),
      Layer.provideMerge(mockAuth),
      Layer.provideMerge(mockProjects),
      Layer.provideMerge(mockProviders),
      Layer.provideMerge(ServerConfig.layerTest(tmpDir, { prefix: "warroom-http-cfg-" })),
      Layer.provideMerge(NodeServices.layer),
    );

    const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });

    try {
      // 1. Packaged Electron CORS preflight allows GET and POST with Authorization header.
      const preflight = await handler(
        new Request("http://127.0.0.1:4100/api/war-room/catalog", {
          method: "OPTIONS",
          headers: {
            origin: "t3code://app",
            "access-control-request-method": "POST",
            "access-control-request-headers": "authorization, content-type",
          },
        }),
      );
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      const allowMethods = (preflight.headers.get("access-control-allow-methods") ?? "")
        .split(",")
        .map((m) => m.trim().toUpperCase());
      expect(allowMethods).toContain("GET");
      expect(allowMethods).toContain("POST");

      // 2. Unauthenticated catalog is rejected with 401.
      const unauth = await handler(new Request("http://127.0.0.1:4100/api/war-room/catalog"));
      expect(unauth.status).toBe(401);

      const authHeaders = {
        authorization: `Bearer ${VALID_TOKEN}`,
        origin: "t3code://app",
      };

      // 3. Authenticated catalog returns enriched project defaults (including non-git status).
      const catRes = await handler(
        new Request("http://127.0.0.1:4100/api/war-room/catalog", { headers: authHeaders }),
      );
      expect(catRes.status).toBe(200);
      const catJson = (await catRes.json()) as {
        projects: Array<{
          id: string;
          defaultBranch: string;
          suggestedVerifyCommand: string | null;
          isGitRepo: boolean;
          hasCommits: boolean;
        }>;
      };
      expect(catJson.projects[0]?.id).toBe("proj-demo");
      expect(catJson.projects[0]?.suggestedVerifyCommand).toBe("pnpm test");
      expect(catJson.projects[0]?.isGitRepo).toBe(false);
      expect(catJson.projects[0]?.hasCommits).toBe(false);

      // 4. Create room, search files, PATCH participant, DELETE participant.
      const createRes = await handler(
        new Request("http://127.0.0.1:4100/api/war-room/rooms", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            name: "HTTP Test Room",
            projectId: "proj-demo",
            projectPath: repoDir,
            participants: [
              {
                handle: "claude",
                displayName: "Claude",
                providerInstanceId: "claudeAgent",
                model: "claude-sonnet-4-6",
                roleSummary: "Architect",
              },
              {
                handle: "codex",
                displayName: "Codex",
                providerInstanceId: "codex",
                model: "gpt-5.3-codex",
                roleSummary: "Reviewer",
              },
            ],
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const { room } = (await createRes.json()) as { room: { id: number } };

      const filesRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/files?q=auth`, {
          headers: authHeaders,
        }),
      );
      expect(filesRes.status).toBe(200);
      const filesJson = (await filesRes.json()) as { files: string[] };
      expect(filesJson.files).toContain("src/auth.ts");

      const updateRes = await handler(
        new Request(
          `http://127.0.0.1:4100/api/war-room/rooms/${room.id}/participants/codex/update`,
          {
            method: "POST",
            headers: { ...authHeaders, "content-type": "application/json" },
            body: JSON.stringify({ roleSummary: "Security Reviewer" }),
          },
        ),
      );
      expect(updateRes.status).toBe(200);

      const removeRes = await handler(
        new Request(
          `http://127.0.0.1:4100/api/war-room/rooms/${room.id}/participants/codex/remove`,
          {
            method: "POST",
            headers: authHeaders,
          },
        ),
      );
      expect(removeRes.status).toBe(200);

      // Pin & DELETE an ADR decision (verifies DELETE works over packaged desktop CORS).
      const pinRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/decisions`, {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ title: "Use WAL", body: "Keep SQLite WAL enabled." }),
        }),
      );
      expect(pinRes.status).toBe(201);
      const { decision } = (await pinRes.json()) as { decision: { id: number } };
      const delDecisionRes = await handler(
        new Request(
          `http://127.0.0.1:4100/api/war-room/rooms/${room.id}/decisions/${decision.id}/delete`,
          {
            method: "POST",
            headers: authHeaders,
          },
        ),
      );
      expect(delDecisionRes.status).toBe(200);

      // Rename room via settings, initialize Git on non-git repo, and retry participant.
      const renameRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/settings`, {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ name: "Renamed Squad" }),
        }),
      );
      expect(renameRes.status).toBe(200);
      const renamedJson = (await renameRes.json()) as { room: { name: string } };
      expect(renamedJson.room.name).toBe("Renamed Squad");

      const gitInitRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/git-init`, {
          method: "POST",
          headers: authHeaders,
        }),
      );
      expect(gitInitRes.status).toBe(200);
      const gitInitJson = (await gitInitRes.json()) as {
        defaults: { isGitRepo: boolean; hasCommits: boolean; defaultBranch: string };
      };
      expect(gitInitJson.defaults.isGitRepo).toBe(true);
      expect(gitInitJson.defaults.hasCommits).toBe(true);

      const retryRes = await handler(
        new Request(
          `http://127.0.0.1:4100/api/war-room/rooms/${room.id}/participants/claude/retry`,
          {
            method: "POST",
            headers: authHeaders,
          },
        ),
      );
      expect(retryRes.status).toBe(200);
      await engine.waitIdle(room.id);
      const msgsAfterRetry = db.listMessages(room.id);
      expect(
        msgsAfterRetry.some((m) => m.authorHandle === "claude" && m.roundLabel === "retry"),
      ).toBe(true);

      // 2-tier Project Memory Vault, FTS5 search, sync .warroom/memory.md, scratchpad, and Mission Report.
      const saveMemRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/projects/proj-demo/memory`, {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            projectPath: repoDir,
            category: "contract",
            title: "Use Effect Layers",
            body: "All HTTP routes register through HttpRouter layers.",
            roomId: room.id,
          }),
        }),
      );
      expect(saveMemRes.status).toBe(201);

      const searchMemRes = await handler(
        new Request(
          `http://127.0.0.1:4100/api/war-room/projects/proj-demo/memory/search?q=Effect`,
          {
            headers: authHeaders,
          },
        ),
      );
      expect(searchMemRes.status).toBe(200);
      const searchMemJson = (await searchMemRes.json()) as { hits: Array<{ title: string }> };
      expect(searchMemJson.hits.some((h) => h.title === "Use Effect Layers")).toBe(true);

      const syncFileRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/projects/proj-demo/memory/sync-file`, {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ projectPath: repoDir, projectName: "Demo Repo" }),
        }),
      );
      expect(syncFileRes.status).toBe(200);
      expect(NodeFS.existsSync(NodePath.join(repoDir, ".warroom", "memory.md"))).toBe(true);

      const padRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/scratchpad`, {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ scratchpad: "Working on HTTP integration verification." }),
        }),
      );
      expect(padRes.status).toBe(200);

      const reportRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/mission-report`, {
          headers: authHeaders,
        }),
      );
      expect(reportRes.status).toBe(200);
      const reportJson = (await reportRes.json()) as { markdown: string };
      expect(reportJson.markdown).toContain("Use Effect Layers");
      expect(reportJson.markdown).toContain("Working on HTTP integration verification.");

      // 5. Upload a ~1.2 MB PNG screenshot (exceeds global 1 MB API limit, handled by 12 MB per-route override).
      const bigPngBytes = Buffer.alloc(1_200_000, 0x42);
      const dataUrl = `data:image/png;base64,${bigPngBytes.toString("base64")}`;
      const uploadRes = await handler(
        new Request(`http://127.0.0.1:4100/api/war-room/rooms/${room.id}/attachments`, {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({ name: "ui-bug.png", dataUrl }),
        }),
      );
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as { id: string; url: string };
      expect(uploaded.url).toBe(`/api/war-room/rooms/${room.id}/attachments/${uploaded.id}`);

      // Fetching attachment without auth returns 401; with Bearer auth returns exact PNG bytes.
      const attUnauth = await handler(new Request(`http://127.0.0.1:4100${uploaded.url}`));
      expect(attUnauth.status).toBe(401);

      const attAuth = await handler(
        new Request(`http://127.0.0.1:4100${uploaded.url}`, { headers: authHeaders }),
      );
      expect(attAuth.status).toBe(200);
      expect(attAuth.headers.get("content-type")).toBe("image/png");
      const downloaded = Buffer.from(await attAuth.arrayBuffer());
      expect(downloaded.length).toBe(bigPngBytes.length);
      expect(downloaded.equals(bigPngBytes)).toBe(true);

      // Path traversal attempt is rejected.
      const badAtt = await handler(
        new Request(
          `http://127.0.0.1:4100/api/war-room/rooms/${room.id}/attachments/..%2Fsecret.png`,
          {
            headers: authHeaders,
          },
        ),
      );
      expect(badAtt.status).toBe(400);
    } finally {
      await dispose();
      db.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
