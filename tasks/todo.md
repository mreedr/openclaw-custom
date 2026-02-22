# TODO

- [x] Add reasoning trace diagnostics config fields (types + schema + labels/help).
- [x] Implement reasoning trace writer utility (JSONL in state logs, env overrides, optional text capture).
- [x] Wire reasoning trace into embedded attempt subscription callbacks without changing reply behavior.
- [x] Add focused tests for reasoning trace enablement/output shape.
- [x] Run targeted tests and record results.

## Review

- Added `diagnostics.reasoningTrace` config surface and help/labels.
- Added `src/agents/reasoning-trace.ts` with default path `$OPENCLAW_STATE_DIR/logs/reasoning-trace.jsonl` and env overrides (`OPENCLAW_REASONING_TRACE*`).
- Wired tracing into `run/attempt.ts` via `onReasoningStream` and `onReasoningEnd` wrappers, preserving existing callbacks.
- Added `diagnostics.cacheTrace.perSessionFile` and per-session naming (`<sessionId>-cache-trace.jsonl`) with safe filename sanitization.
- Verified with: `pnpm vitest run --config vitest.e2e.config.ts src/agents/reasoning-trace.e2e.test.ts src/agents/cache-trace.e2e.test.ts`.
