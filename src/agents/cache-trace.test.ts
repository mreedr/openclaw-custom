import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/config.js";
import { resolveUserPath } from "../utils.js";
import { createCacheTrace } from "./cache-trace.js";

describe("createCacheTrace", () => {
  it("returns null when diagnostics cache tracing is disabled", () => {
    const trace = createCacheTrace({
      cfg: {} as OpenClawConfig,
      env: {},
    });

    expect(trace).toBeNull();
  });

  it("honors diagnostics cache trace config and expands file paths", () => {
    const lines: string[] = [];
    const trace = createCacheTrace({
      cfg: {
        diagnostics: {
          cacheTrace: {
            enabled: true,
            filePath: "~/.openclaw/logs/cache-trace.jsonl",
          },
        },
      },
      env: {},
      sessionKey: "slack:C123:thread:abc",
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    expect(trace).not.toBeNull();
    expect(trace?.filePath).toBe(resolveUserPath("~/.openclaw/logs/cache-trace.jsonl"));

    trace?.recordStage("session:loaded", {
      messages: [],
      system: "sys",
    });

    expect(lines.length).toBe(1);
    const event = JSON.parse(lines[0]?.trim() ?? "{}") as Record<string, unknown>;
    expect(event.sessionKey).toBe("slack:C123:thread:abc");
  });

  it("records empty prompt/system values when enabled", () => {
    const lines: string[] = [];
    const trace = createCacheTrace({
      cfg: {
        diagnostics: {
          cacheTrace: {
            enabled: true,
            includePrompt: true,
            includeSystem: true,
          },
        },
      },
      env: {},
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    trace?.recordStage("prompt:before", { prompt: "", system: "" });

    const event = JSON.parse(lines[0]?.trim() ?? "{}") as Record<string, unknown>;
    expect(event.prompt).toBe("");
    expect(event.system).toBe("");
  });

  it("uses per-session file naming when enabled", () => {
    const trace = createCacheTrace({
      cfg: {
        diagnostics: {
          cacheTrace: {
            enabled: true,
            perSessionFile: true,
          },
        },
      },
      env: {
        OPENCLAW_STATE_DIR: "/tmp/openclaw-test",
      },
      sessionId: "session/abc:123",
      writer: {
        filePath: "memory",
        write: () => undefined,
      },
    });

    expect(trace?.filePath).toBe("/tmp/openclaw-test/logs/session_abc_123-cache-trace.jsonl");
  });

  it("logs only selected options/model fields for stream context", () => {
    const lines: string[] = [];
    const trace = createCacheTrace({
      cfg: {
        diagnostics: {
          cacheTrace: {
            enabled: true,
          },
        },
      },
      env: {},
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    const wrapped = trace?.wrapStreamFn((() => ({})) as never);
    void wrapped?.(
      {
        id: "m1",
        provider: "p1",
        api: "a1",
        reasoning: true,
        input: ["text"],
        contextWindow: 1000,
        maxTokens: 200,
        cost: { input: 1, output: 2 },
      } as never,
      { messages: [] } as never,
      {
        reasoning: "medium",
        apiKey: "secret",
      } as never,
    );

    const event = JSON.parse(lines[0]?.trim() ?? "{}") as Record<string, unknown>;
    expect(event.options).toEqual({ reasoning: "medium" });
    expect(event.model).toEqual({
      reasoning: true,
      input: ["text"],
      contextWindow: 1000,
      maxTokens: 200,
      cost: { input: 1, output: 2 },
    });
  });

  it("emits only session:after events in monitoring mode", () => {
    const lines: string[] = [];
    const trace = createCacheTrace({
      cfg: {
        diagnostics: {
          cacheTrace: {
            enabled: true,
            monitoringMode: true,
          },
        },
      },
      env: {},
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    trace?.recordStage("session:loaded", { messages: [] });
    trace?.recordStage("session:after", {
      messages: [{ role: "assistant", content: [{ type: "text", text: "done" }] } as never],
    });

    expect(lines.length).toBe(1);
    const event = JSON.parse(lines[0]?.trim() ?? "{}") as Record<string, unknown>;
    expect(event.stage).toBe("session:after");
  });

  it("emits only new messages in monitoring delta mode", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cache-trace-delta-"));
    const filePath = path.join(tempDir, "trace.jsonl");

    try {
      const firstLines: string[] = [];
      const firstTrace = createCacheTrace({
        cfg: {
          diagnostics: {
            cacheTrace: {
              enabled: true,
              filePath,
              monitoringMode: true,
              deltaOnly: true,
              includeMessages: true,
            },
          },
        },
        env: {},
        sessionKey: "session:test",
        writer: {
          filePath: "memory",
          write: (line) => firstLines.push(line),
        },
      });

      firstTrace?.recordStage("session:after", {
        messages: [
          { role: "user", content: [{ type: "text", text: "first" }] } as never,
          { role: "assistant", content: [{ type: "text", text: "reply-1" }] } as never,
        ],
      });

      const firstEvent = JSON.parse(firstLines[0]?.trim() ?? "{}") as Record<string, unknown>;
      expect(firstEvent.messageCount).toBe(2);
      expect(firstEvent.totalMessageCount).toBe(2);

      const secondLines: string[] = [];
      const secondTrace = createCacheTrace({
        cfg: {
          diagnostics: {
            cacheTrace: {
              enabled: true,
              filePath,
              monitoringMode: true,
              deltaOnly: true,
              includeMessages: true,
            },
          },
        },
        env: {},
        sessionKey: "session:test",
        writer: {
          filePath: "memory",
          write: (line) => secondLines.push(line),
        },
      });

      secondTrace?.recordStage("session:after", {
        messages: [
          { role: "user", content: [{ type: "text", text: "first" }] } as never,
          { role: "assistant", content: [{ type: "text", text: "reply-1" }] } as never,
          { role: "user", content: [{ type: "text", text: "second" }] } as never,
          { role: "assistant", content: [{ type: "text", text: "reply-2" }] } as never,
        ],
      });

      const secondEvent = JSON.parse(secondLines[0]?.trim() ?? "{}") as Record<string, unknown>;
      expect(secondEvent.messageCount).toBe(2);
      expect(secondEvent.totalMessageCount).toBe(4);
      expect(secondEvent.messageRoles).toEqual(["user", "assistant"]);
      expect(secondEvent.deltaFromFingerprint).toBe(
        (firstEvent.messageFingerprints as string[] | undefined)?.at(-1),
      );
      expect(secondEvent.deltaReset).toBeUndefined();
      expect((secondEvent.messages as Array<Record<string, unknown>> | undefined)?.length).toBe(2);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("respects env overrides for enablement", () => {
    const lines: string[] = [];
    const trace = createCacheTrace({
      cfg: {
        diagnostics: {
          cacheTrace: {
            enabled: true,
          },
        },
      },
      env: {
        OPENCLAW_CACHE_TRACE: "0",
      },
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    expect(trace).toBeNull();
  });
});
