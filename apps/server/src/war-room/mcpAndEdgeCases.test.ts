/* oxlint-disable effecttsgo/node-builtin-import -- Test suite uses temp SQLite directory via node:fs, node:os, node:path */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { WarRoomDB } from "./db.ts";
import { WarRoomEngine } from "./engine.ts";
import type {
  DriverThreadSnapshot,
  DriverTurnResult,
  SendAndWaitInput,
  StartSessionInput,
  WarRoomDriver,
  WarRoomParticipantInput,
} from "./types.ts";

class StubDriver implements WarRoomDriver {
  private seq = 0;
  readonly calls: Array<{ readonly provider: string; readonly prompt: string }> = [];

  async startSession(input: StartSessionInput): Promise<DriverTurnResult> {
    this.seq += 1;
    const threadId = `stub-${input.providerInstanceId}-${this.seq}`;
    input.onThreadStarted?.({ threadId, worktreePath: null });
    this.calls.push({ provider: input.providerInstanceId, prompt: input.initialPrompt });
    return {
      threadId,
      status: "completed",
      replyText: `ack from ${input.providerInstanceId}`,
      errorText: null,
      runtimeMode: input.runtimeMode,
      runId: `r-${this.seq}`,
    };
  }

  async sendAndWait(input: SendAndWaitInput): Promise<DriverTurnResult> {
    this.seq += 1;
    this.calls.push({ provider: input.threadId, prompt: input.prompt });
    return {
      threadId: input.threadId,
      status: "completed",
      replyText: `reply ${this.seq}`,
      errorText: null,
      runtimeMode: "approval-required",
      runId: `r-${this.seq}`,
    };
  }

  async readSession(threadId: string): Promise<DriverThreadSnapshot> {
    return {
      threadId,
      status: "idle",
      runtimeMode: "approval-required",
      worktreePath: null,
      pendingQuestion: false,
    };
  }

  async stopSession(): Promise<void> {}
}

const SQUAD: WarRoomParticipantInput[] = [
  { handle: "claude", displayName: "Claude", providerInstanceId: "claudeAgent", model: "sonnet" },
  { handle: "codex", displayName: "Codex", providerInstanceId: "codex", model: "gpt-6" },
];

describe("WarRoom MCP identity, hop guard, and validation edge cases", () => {
  it("preserves agent identity, excludes self, and respects maxHops on MCP mid-turn posts", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "warroom-mcp-edge-"));
    const db = new WarRoomDB(NodePath.join(dir, "war-room.sqlite"));
    const driver = new StubDriver();
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "mcp-room",
        projectId: "p1",
        projectPath: dir,
        maxHops: 1,
        participants: SQUAD,
      });

      // Agent @claude posts via MCP mentioning both @claude (self) and @codex.
      const res = engine.postAgentMcpMessage(room.id, "claude", "@claude @codex verify edge case");
      await engine.waitIdle(room.id);

      expect(res.message.authorType).toBe("agent");
      expect(res.message.authorHandle).toBe("claude");
      expect(res.message.roundLabel).toBe("mcp");
      // Self is never woken; only @codex wakes.
      expect(res.woken).toEqual(["codex"]);
      expect(driver.calls).toHaveLength(1);
      expect(driver.calls[0]!.provider).toBe("codex");

      // With maxHops = 0, MCP agent post is recorded but does NOT wake peers.
      engine.updateRoomSettings(room.id, { maxHops: 0 });
      const capped = engine.postAgentMcpMessage(room.id, "claude", "@codex should be capped");
      await engine.waitIdle(room.id);
      expect(capped.woken).toEqual([]);
      expect(capped.hint).toContain("Hop budget (0)");
      expect(driver.calls).toHaveLength(1);
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects malformed participants with missing providerInstanceId or model", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "warroom-val-"));
    const db = new WarRoomDB(NodePath.join(dir, "war-room.sqlite"));
    const engine = new WarRoomEngine(db, new StubDriver());
    try {
      expect(() =>
        engine.createRoom({
          name: "bad",
          projectId: "p1",
          projectPath: dir,
          participants: [
            { handle: "claude", displayName: "Claude", providerInstanceId: "", model: "sonnet" },
          ],
        }),
      ).toThrow(/providerInstanceId/i);

      const ok = engine.createRoom({
        name: "good",
        projectId: "p1",
        projectPath: dir,
        participants: SQUAD,
      });
      expect(() =>
        engine.addParticipant(ok.id, {
          handle: "gemini",
          displayName: "Gemini",
          providerInstanceId: "antigravity",
          model: "   ",
        }),
      ).toThrow(/model/i);
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
