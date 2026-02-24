import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentMessage, StreamFn } from "@mariozechner/pi-agent-core";
import type { OpenClawConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { resolveUserPath } from "../utils.js";
import { parseBooleanValue } from "../utils/boolean.js";
import { safeJsonStringify } from "../utils/safe-json.js";
import { getQueuedFileWriter, type QueuedFileWriter } from "./queued-file-writer.js";

export type CacheTraceStage =
  | "session:loaded"
  | "session:sanitized"
  | "session:limited"
  | "prompt:before"
  | "prompt:images"
  | "stream:context"
  | "session:after";

export type CacheTraceEvent = {
  seq: number;
  stage: CacheTraceStage;
  runId?: string;
  sessionKey?: string;
  prompt?: string;
  system?: unknown;
  options?: Record<string, unknown>;
  model?: Record<string, unknown>;
  messages?: AgentMessage[];
  messageCount?: number;
  totalMessageCount?: number;
  messageRoles?: Array<string | undefined>;
  messageFingerprints?: string[];
  deltaFromFingerprint?: string;
  deltaReset?: boolean;
  systemDigest?: string;
  note?: string;
  error?: string;
};

export type CacheTrace = {
  enabled: true;
  filePath: string;
  recordStage: (stage: CacheTraceStage, payload?: Partial<CacheTraceEvent>) => void;
  wrapStreamFn: (streamFn: StreamFn) => StreamFn;
};

type CacheTraceInit = {
  cfg?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  runId?: string;
  sessionId?: string;
  sessionKey?: string;
  provider?: string;
  modelId?: string;
  modelApi?: string | null;
  workspaceDir?: string;
  writer?: CacheTraceWriter;
};

type CacheTraceConfig = {
  enabled: boolean;
  filePath: string;
  includeMessages: boolean;
  includePrompt: boolean;
  includeSystem: boolean;
  perSessionFile: boolean;
  monitoringMode: boolean;
  deltaOnly: boolean;
};

type CacheTraceWriter = QueuedFileWriter;

type CacheTraceCursorEntry = {
  lastMessageFingerprint: string;
  updatedAt: number;
};

type CacheTraceCursorFile = {
  version: 1;
  sessions: Record<string, CacheTraceCursorEntry>;
};

const writers = new Map<string, CacheTraceWriter>();
const cursorFiles = new Map<string, CacheTraceCursorFile>();

function sanitizeSessionIdForFileName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function resolveCacheTraceConfig(params: CacheTraceInit): CacheTraceConfig {
  const env = params.env ?? process.env;
  const config = params.cfg?.diagnostics?.cacheTrace;
  const envEnabled = parseBooleanValue(env.OPENCLAW_CACHE_TRACE);
  const enabled = envEnabled ?? config?.enabled ?? false;
  const fileOverride = config?.filePath?.trim() || env.OPENCLAW_CACHE_TRACE_FILE?.trim();
  const baseFilePath = fileOverride
    ? resolveUserPath(fileOverride)
    : path.join(resolveStateDir(env), "logs", "cache-trace.jsonl");

  const includeMessages =
    parseBooleanValue(env.OPENCLAW_CACHE_TRACE_MESSAGES) ?? config?.includeMessages;
  const includePrompt = parseBooleanValue(env.OPENCLAW_CACHE_TRACE_PROMPT) ?? config?.includePrompt;
  const includeSystem = parseBooleanValue(env.OPENCLAW_CACHE_TRACE_SYSTEM) ?? config?.includeSystem;
  const perSessionFile =
    parseBooleanValue(env.OPENCLAW_CACHE_TRACE_PER_SESSION_FILE) ?? config?.perSessionFile;
  const monitoringMode =
    parseBooleanValue(env.OPENCLAW_CACHE_TRACE_MONITORING) ?? config?.monitoringMode;
  const deltaOnly = parseBooleanValue(env.OPENCLAW_CACHE_TRACE_DELTA) ?? config?.deltaOnly;

  const resolvedFilePath =
    perSessionFile && params.sessionId
      ? path.join(
          path.dirname(baseFilePath),
          `${sanitizeSessionIdForFileName(params.sessionId)}-${path.basename(baseFilePath)}`,
        )
      : baseFilePath;

  return {
    enabled,
    filePath: resolvedFilePath,
    includeMessages: includeMessages ?? true,
    includePrompt: includePrompt ?? true,
    includeSystem: includeSystem ?? true,
    perSessionFile: perSessionFile ?? false,
    monitoringMode: monitoringMode ?? false,
    deltaOnly: deltaOnly ?? false,
  };
}

function getWriter(filePath: string): CacheTraceWriter {
  return getQueuedFileWriter(writers, filePath);
}

function resolveCursorFilePath(traceFilePath: string): string {
  const parsed = path.parse(traceFilePath);
  return path.join(parsed.dir, `${parsed.name}-cursor.json`);
}

function loadCursorFile(cursorFilePath: string): CacheTraceCursorFile {
  const cached = cursorFiles.get(cursorFilePath);
  if (cached) {
    return cached;
  }

  let loaded: CacheTraceCursorFile = {
    version: 1,
    sessions: {},
  };
  try {
    if (fs.existsSync(cursorFilePath)) {
      const raw = fs.readFileSync(cursorFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<CacheTraceCursorFile>;
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.sessions &&
        typeof parsed.sessions === "object"
      ) {
        loaded = {
          version: 1,
          sessions: parsed.sessions,
        };
      }
    }
  } catch {
    loaded = {
      version: 1,
      sessions: {},
    };
  }

  cursorFiles.set(cursorFilePath, loaded);
  return loaded;
}

function persistCursorFile(cursorFilePath: string, cursorFile: CacheTraceCursorFile): void {
  try {
    fs.mkdirSync(path.dirname(cursorFilePath), { recursive: true });
    const tempPath = `${cursorFilePath}.tmp`;
    fs.writeFileSync(tempPath, `${safeJsonStringify(cursorFile) ?? "{}"}\n`, "utf8");
    fs.renameSync(tempPath, cursorFilePath);
  } catch {
    // Best-effort persistence; tracing should never fail the run.
  }
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return JSON.stringify(String(value));
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (value instanceof Error) {
    return stableStringify({
      name: value.name,
      message: value.message,
      stack: value.stack,
    });
  }
  if (value instanceof Uint8Array) {
    return stableStringify({
      type: "Uint8Array",
      data: Buffer.from(value).toString("base64"),
    });
  }
  if (Array.isArray(value)) {
    const serializedEntries: string[] = [];
    for (const entry of value) {
      serializedEntries.push(stableStringify(entry));
    }
    return `[${serializedEntries.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const serializedFields: string[] = [];
  for (const key of Object.keys(record).toSorted()) {
    serializedFields.push(`${JSON.stringify(key)}:${stableStringify(record[key])}`);
  }
  return `{${serializedFields.join(",")}}`;
}

function digest(value: unknown): string {
  const serialized = stableStringify(value);
  return crypto.createHash("sha256").update(serialized).digest("hex");
}

function selectTraceOptions(options: unknown): Record<string, unknown> {
  const reasoning =
    options && typeof options === "object"
      ? (options as Record<string, unknown>).reasoning
      : undefined;
  return reasoning === undefined ? {} : { reasoning };
}

function selectTraceModel(model: unknown): Record<string, unknown> {
  if (!model || typeof model !== "object") {
    return {};
  }
  const record = model as Record<string, unknown>;
  return {
    reasoning: record.reasoning,
    input: record.input,
    contextWindow: record.contextWindow,
    maxTokens: record.maxTokens,
    cost: record.cost,
  };
}

function summarizeMessages(messages: AgentMessage[]): {
  messageCount: number;
  messageRoles: Array<string | undefined>;
  messageFingerprints: string[];
} {
  const messageFingerprints = messages.map((msg) => digest(msg));
  return {
    messageCount: messages.length,
    messageRoles: messages.map((msg) => (msg as { role?: string }).role),
    messageFingerprints,
  };
}

function sanitizeTraceMessage(message: AgentMessage): AgentMessage {
  if (!message || typeof message !== "object") {
    return message;
  }
  type TraceMessage = AgentMessage &
    Partial<Record<"api" | "provider" | "model" | "usage", unknown>>;
  const sanitized: TraceMessage = { ...message };
  delete sanitized.api;
  delete sanitized.provider;
  delete sanitized.model;
  delete sanitized.usage;
  return sanitized;
}

function resolveCursorKey(params: CacheTraceInit): string {
  return params.sessionKey || params.sessionId || params.runId || "global";
}

export function createCacheTrace(params: CacheTraceInit): CacheTrace | null {
  const cfg = resolveCacheTraceConfig(params);
  if (!cfg.enabled) {
    return null;
  }

  const writer = params.writer ?? getWriter(cfg.filePath);
  const cursorFilePath = resolveCursorFilePath(cfg.filePath);
  const cursorKey = resolveCursorKey(params);
  const cursorFile = cfg.monitoringMode && cfg.deltaOnly ? loadCursorFile(cursorFilePath) : null;
  let seq = 0;

  const base: Omit<CacheTraceEvent, "seq" | "stage"> = {
    runId: params.runId,
    sessionKey: params.sessionKey,
  };

  const recordStage: CacheTrace["recordStage"] = (stage, payload = {}) => {
    if (cfg.monitoringMode && stage !== "session:after") {
      return;
    }

    const event: CacheTraceEvent = {
      ...base,
      seq: (seq += 1),
      stage,
    };

    if (payload.prompt !== undefined && cfg.includePrompt) {
      event.prompt = payload.prompt;
    }
    if (payload.system !== undefined && cfg.includeSystem) {
      const systemValue = stage === "session:loaded" ? "[System Prompt]" : payload.system;
      event.system = systemValue;
      event.systemDigest = digest(payload.system);
    }
    if (payload.options) {
      event.options = payload.options;
    }
    if (payload.model) {
      event.model = payload.model;
    }

    const messages = payload.messages;
    if (Array.isArray(messages)) {
      let selectedMessages = messages;
      if (cfg.monitoringMode && cfg.deltaOnly && stage === "session:after") {
        const allSummary = summarizeMessages(messages);
        event.totalMessageCount = allSummary.messageCount;

        const previousFingerprint = cursorFile?.sessions[cursorKey]?.lastMessageFingerprint;
        if (previousFingerprint) {
          event.deltaFromFingerprint = previousFingerprint;
          const lastSeenIndex = allSummary.messageFingerprints.lastIndexOf(previousFingerprint);
          if (lastSeenIndex >= 0) {
            selectedMessages = messages.slice(lastSeenIndex + 1);
          } else {
            event.deltaReset = true;
          }
        }

        const latestFingerprint = allSummary.messageFingerprints.at(-1);
        if (cursorFile && latestFingerprint) {
          cursorFile.sessions[cursorKey] = {
            lastMessageFingerprint: latestFingerprint,
            updatedAt: Date.now(),
          };
          persistCursorFile(cursorFilePath, cursorFile);
        }
      }

      const summary = summarizeMessages(selectedMessages);
      event.messageCount = summary.messageCount;
      event.messageRoles = summary.messageRoles;
      event.messageFingerprints = summary.messageFingerprints;
      if (cfg.includeMessages) {
        event.messages = selectedMessages.map((msg) => sanitizeTraceMessage(msg));
      }
    }

    if (payload.note) {
      event.note = payload.note;
    }
    if (payload.error) {
      event.error = payload.error;
    }

    const line = safeJsonStringify(event);
    if (!line) {
      return;
    }
    writer.write(`${line}\n`);
  };

  const wrapStreamFn: CacheTrace["wrapStreamFn"] = (streamFn) => {
    if (cfg.monitoringMode) {
      return streamFn;
    }

    const wrapped: StreamFn = (model, context, options) => {
      recordStage("stream:context", {
        model: selectTraceModel(model),
        system: (context as { system?: unknown }).system,
        messages: (context as { messages?: AgentMessage[] }).messages ?? [],
        options: selectTraceOptions(options),
      });
      return streamFn(model, context, options);
    };
    return wrapped;
  };

  return {
    enabled: true,
    filePath: cfg.filePath,
    recordStage,
    wrapStreamFn,
  };
}
