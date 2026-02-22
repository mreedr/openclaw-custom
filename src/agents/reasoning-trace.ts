import path from "node:path";
import type { OpenClawConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { resolveUserPath } from "../utils.js";
import { parseBooleanValue } from "../utils/boolean.js";
import { safeJsonStringify } from "../utils/safe-json.js";
import { getQueuedFileWriter, type QueuedFileWriter } from "./queued-file-writer.js";

export type ReasoningTraceEventType = "chunk" | "end";

export type ReasoningTraceEvent = {
  ts: string;
  seq: number;
  type: ReasoningTraceEventType;
  runId?: string;
  sessionId?: string;
  sessionKey?: string;
  provider?: string;
  modelId?: string;
  workspaceDir?: string;
  text?: string;
  chars?: number;
};

export type ReasoningTrace = {
  enabled: true;
  filePath: string;
  recordChunk: (text?: string) => void;
  recordEnd: () => void;
};

type ReasoningTraceWriter = QueuedFileWriter;

const writers = new Map<string, ReasoningTraceWriter>();

type ReasoningTraceConfig = {
  enabled: boolean;
  filePath: string;
  includeText: boolean;
};

type ReasoningTraceInit = {
  cfg?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  runId?: string;
  sessionId?: string;
  sessionKey?: string;
  provider?: string;
  modelId?: string;
  workspaceDir?: string;
  writer?: ReasoningTraceWriter;
};

function resolveReasoningTraceConfig(params: ReasoningTraceInit): ReasoningTraceConfig {
  const env = params.env ?? process.env;
  const config = params.cfg?.diagnostics?.reasoningTrace;
  const envEnabled = parseBooleanValue(env.OPENCLAW_REASONING_TRACE);
  const enabled = envEnabled ?? config?.enabled ?? false;
  const fileOverride = config?.filePath?.trim() || env.OPENCLAW_REASONING_TRACE_FILE?.trim();
  const filePath = fileOverride
    ? resolveUserPath(fileOverride)
    : path.join(resolveStateDir(env), "logs", "reasoning-trace.jsonl");
  const includeText = parseBooleanValue(env.OPENCLAW_REASONING_TRACE_TEXT) ?? config?.includeText;

  return {
    enabled,
    filePath,
    includeText: includeText ?? true,
  };
}

function getWriter(filePath: string): ReasoningTraceWriter {
  return getQueuedFileWriter(writers, filePath);
}

export function createReasoningTrace(params: ReasoningTraceInit): ReasoningTrace | null {
  const cfg = resolveReasoningTraceConfig(params);
  if (!cfg.enabled) {
    return null;
  }

  const writer = params.writer ?? getWriter(cfg.filePath);
  let seq = 0;

  const base: Omit<ReasoningTraceEvent, "ts" | "seq" | "type"> = {
    runId: params.runId,
    sessionId: params.sessionId,
    sessionKey: params.sessionKey,
    provider: params.provider,
    modelId: params.modelId,
    workspaceDir: params.workspaceDir,
  };

  const writeEvent = (type: ReasoningTraceEventType, text?: string) => {
    const event: ReasoningTraceEvent = {
      ...base,
      ts: new Date().toISOString(),
      seq: (seq += 1),
      type,
    };

    if (type === "chunk") {
      const chunk = text ?? "";
      event.chars = chunk.length;
      if (cfg.includeText) {
        event.text = chunk;
      }
    }

    const line = safeJsonStringify(event);
    if (!line) {
      return;
    }
    writer.write(`${line}\n`);
  };

  return {
    enabled: true,
    filePath: cfg.filePath,
    recordChunk: (text) => writeEvent("chunk", text),
    recordEnd: () => writeEvent("end"),
  };
}
