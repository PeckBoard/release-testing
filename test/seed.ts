// Test helpers shared by the step 2 to 5 tests: a fake store with a seeded
// run and its session_index entry, plus thin wrappers that drive the plugin
// through `dispatch` exactly as core does.

import { expect } from "vitest";
import { docStore, setHandlers } from "./fakeHost";
import { dispatch } from "../src/lib";
import { API } from "../src/http";
import { type Run, emptyCounts } from "../src/types";

export const BASE_SHA = "1111111111111111111111111111111111111111";
export const TARGET_SHA = "2222222222222222222222222222222222222222";
export const PLANNER = "sess-planner";

export function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: "run1",
    folder_id: "f1",
    repo_path: "/repo",
    worktree_path: "/repo",
    mode: "commits",
    base_ref: "main~3",
    base_sha: BASE_SHA,
    target_ref: "main",
    target_sha: TARGET_SHA,
    model: "claude:claude-opus-5-5",
    session_id: PLANNER,
    started_by: "user-1",
    status: "mapping",
    phase: "diff",
    mapping_done: false,
    now: "Starting…",
    error: null,
    summary: null,
    progress_seq: 0,
    seq_at_last_end: 0,
    idle_ends: 0,
    route_ids: [],
    counts: emptyCounts(),
    created_at: "2026-12-09T10:00:00.000Z",
    updated_at: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

/// Install a fresh fake store holding one run and its session_index entry.
/// Extra host handlers (folders, models, exec, …) can be passed in.
export function seedRun(
  overrides: Partial<Run> = {},
  extra: Record<string, (input: any) => unknown> = {},
): { run: Run; docs: Record<string, any> } {
  const run = makeRun(overrides);
  const store = docStore();
  store.docs[`runs/${run.id}`] = JSON.parse(JSON.stringify(run));
  if (run.session_id) store.docs[`session_index/${run.session_id}`] = { run_id: run.id };
  // Sessions exist unless a test says otherwise (GET state fails a live run
  // whose planner session is gone).
  setHandlers({ peckboard_orchestrate_session_state: () => ({ exists: true }), ...store.handlers, ...extra });
  return { run, docs: store.docs };
}

/// Call an MCP tool as a session; returns the tool's result value (an
/// `{error}` object for a refused call).
export function callTool(tool: string, args: unknown, sessionId: string | null = PLANNER): any {
  const context = sessionId === null ? {} : { sessionId };
  const v = JSON.parse(dispatch("mcp.tool.invoke", { tool, arguments: args, context }));
  expect(v.verdict).toBe("allow");
  return v.payload;
}

/// Call a tool that must succeed.
export function ok(tool: string, args: unknown, sessionId: string | null = PLANNER): any {
  const r = callTool(tool, args, sessionId);
  expect(r.error, `${tool} failed: ${r.error}`).toBeUndefined();
  return r;
}

/// Call a tool that must be refused; returns the error message.
export function refused(tool: string, args: unknown, sessionId: string | null = PLANNER): string {
  const r = callTool(tool, args, sessionId);
  expect(typeof r.error, `${tool} was accepted: ${JSON.stringify(r)}`).toBe("string");
  return r.error;
}

/// An authenticated page request; returns status and parsed body.
export function get(path: string, query = ""): { status: number; json: any } {
  const v = JSON.parse(dispatch("http.request.authed", { method: "GET", path: `${API}/${path}`, query }));
  expect(v.verdict).toBe("allow");
  return { status: v.payload.status, json: JSON.parse(v.payload.body) };
}

/// Report symbols as tracing (the planner must do so before state done).
export function startTracing(...ids: string[]): void {
  for (const symbol_id of ids) ok("release_testing_trace", { symbol_id, state: "tracing" });
}

/// Drive a run from symbols to one traced route: S1 reaches R1.
export function seedSymbolAndRoute(): void {
  ok("release_testing_set_symbols", {
    base_sha: BASE_SHA,
    target_sha: TARGET_SHA,
    symbols: [{ name: "refund", file: "src/orders.rs", line: 10, side: "both" }],
  });
  startTracing("S1");
  ok("release_testing_trace", {
    symbol_id: "S1",
    state: "done",
    routes: [
      {
        key: "POST /orders/:id/refund",
        entry_kind: "http",
        title: "Refund an order",
        hops: [
          { name: "refund_handler", file: "src/routes.rs", line: 5 },
          { name: "refund", file: "src/orders.rs", line: 10, changed: true },
        ],
      },
    ],
  });
}
