import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/config.js";
import { resolveUserPath } from "../utils.js";
import { createReasoningTrace } from "./reasoning-trace.js";

describe("createReasoningTrace", () => {
  it("returns null when diagnostics reasoning tracing is disabled", () => {
    const trace = createReasoningTrace({
      cfg: {} as OpenClawConfig,
      env: {},
    });

    expect(trace).toBeNull();
  });

  it("honors diagnostics reasoning trace config and expands file paths", () => {
    const lines: string[] = [];
    const trace = createReasoningTrace({
      cfg: {
        diagnostics: {
          reasoningTrace: {
            enabled: true,
            filePath: "~/.openclaw/logs/reasoning-trace.jsonl",
          },
        },
      },
      env: {},
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    expect(trace).not.toBeNull();
    expect(trace?.filePath).toBe(resolveUserPath("~/.openclaw/logs/reasoning-trace.jsonl"));

    trace?.recordChunk("thinking");
    trace?.recordEnd();

    expect(lines.length).toBe(2);
    const chunk = JSON.parse(lines[0]?.trim() ?? "{}") as Record<string, unknown>;
    expect(chunk.type).toBe("chunk");
    expect(chunk.text).toBe("thinking");
    expect(chunk.chars).toBe(8);

    const end = JSON.parse(lines[1]?.trim() ?? "{}") as Record<string, unknown>;
    expect(end.type).toBe("end");
  });

  it("supports includeText=false", () => {
    const lines: string[] = [];
    const trace = createReasoningTrace({
      cfg: {
        diagnostics: {
          reasoningTrace: {
            enabled: true,
            includeText: false,
          },
        },
      },
      env: {},
      writer: {
        filePath: "memory",
        write: (line) => lines.push(line),
      },
    });

    trace?.recordChunk("internal text");

    const event = JSON.parse(lines[0]?.trim() ?? "{}") as Record<string, unknown>;
    expect(event.type).toBe("chunk");
    expect(event.text).toBeUndefined();
    expect(event.chars).toBe(13);
  });

  it("respects env overrides for enablement", () => {
    const trace = createReasoningTrace({
      cfg: {
        diagnostics: {
          reasoningTrace: {
            enabled: true,
          },
        },
      },
      env: {
        OPENCLAW_REASONING_TRACE: "0",
      },
      writer: {
        filePath: "memory",
        write: () => undefined,
      },
    });

    expect(trace).toBeNull();
  });
});
