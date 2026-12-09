// The six planner tools (PLAN.md, Planner Tools). Only a run's own planner
// session may call them: the caller is the verified `context.sessionId`,
// resolved to a run through `session_index`. Every accepted call bumps
// `runs.progress_seq` (the watchdog's progress counter), updates `now` and
// `updated_at`, and appends one activity line. Arguments are validated
// strictly; an error names the field, the id or the limit so the model can fix
// the call. Each tool validates and builds every document before it writes
// any, and writes in the plan's order (route documents, then the run, then
// symbols, then activity).

import {
  type ActivityStatus,
  type ChangedSymbol,
  type Hop,
  type Issue,
  type ProofKind,
  type Route,
  type Run,
  type Test,
  ENTRY_KINDS,
  LIMITS,
  PHASES,
  PROOF_KINDS,
  SIDES,
  TEST_KINDS,
  emptyCounts,
} from "./types";
import { routeStatus, shiftCount, symbolCounts, verdict } from "./status";
import {
  ROUTES,
  ROUTE_KEYS,
  RUNS,
  SYMBOLS,
  appendActivity,
  assertFits,
  clip,
  getRoute,
  getRouteKeys,
  getRun,
  getSessionRunId,
  getSymbols,
  nowIso,
  putRoute,
  putRouteKeys,
  putRun,
  putSymbols,
  routeKey,
} from "./store";

// ── Validation helpers ──────────────────────────────────────────────────────

function isObj(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function label(where: string, field: string): string {
  return where ? `${where}.${field}` : field;
}

/// Reject arguments the tool does not take (a misspelt field would otherwise
/// be silently ignored).
function onlyKeys(obj: Record<string, any>, allowed: string[], where: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) {
      throw new Error(
        `unknown argument ${label(where, k)}; ${where || "this tool"} takes only: ${allowed.join(", ")}`,
      );
    }
  }
}

function asObject(v: unknown, where: string): Record<string, any> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw new Error(`${where || "arguments"} must be an object`);
  return v;
}

function reqString(obj: Record<string, any>, field: string, max: number, where = ""): string {
  const v = obj[field];
  if (v === undefined || v === null) throw new Error(`${label(where, field)} is required`);
  if (typeof v !== "string") throw new Error(`${label(where, field)} must be a string`);
  const s = v.trim();
  if (!s) throw new Error(`${label(where, field)} must not be empty`);
  if (s.length > max) {
    throw new Error(`${label(where, field)} is ${s.length} characters, over the limit of ${max}`);
  }
  return s;
}

function optString(obj: Record<string, any>, field: string, max: number, where = ""): string | null {
  const v = obj[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new Error(`${label(where, field)} must be a string`);
  const s = v.trim();
  if (!s) return null;
  if (s.length > max) {
    throw new Error(`${label(where, field)} is ${s.length} characters, over the limit of ${max}`);
  }
  return s;
}

function reqEnum<T extends string>(
  obj: Record<string, any>,
  field: string,
  values: readonly T[],
  where = "",
): T {
  const v = obj[field];
  if (v === undefined || v === null) {
    throw new Error(`${label(where, field)} is required: one of ${values.join(", ")}`);
  }
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) {
    throw new Error(`${label(where, field)} must be one of ${values.join(", ")}; got ${JSON.stringify(v)}`);
  }
  return v as T;
}

function optLine(obj: Record<string, any>, field: string, where = ""): number | null {
  const v = obj[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new Error(`${label(where, field)} must be a whole number of 1 or more`);
  }
  return v;
}

function optBool(obj: Record<string, any>, field: string, where = ""): boolean {
  const v = obj[field];
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") throw new Error(`${label(where, field)} must be true or false`);
  return v;
}

function reqArray(obj: Record<string, any>, field: string, where = ""): any[] {
  const v = obj[field];
  if (v === undefined || v === null) throw new Error(`${label(where, field)} is required`);
  if (!Array.isArray(v)) throw new Error(`${label(where, field)} must be an array`);
  return v;
}

function sameSha(a: string, b: string): boolean {
  return a.toLowerCase() === String(b ?? "").toLowerCase();
}

function idNumber(id: string): number {
  const m = /(\d+)$/.exec(id);
  return m ? Number(m[1]) : 0;
}

function listIds(ids: string[], max = 20): string {
  return ids.length <= max ? ids.join(", ") : `${ids.slice(0, max).join(", ")} and ${ids.length - max} more`;
}

// ── Caller and run bookkeeping ──────────────────────────────────────────────

/// The verified calling session id core puts in the tool context.
export function callerSessionId(context: any): string {
  const v = context?.sessionId ?? context?.session_id;
  return typeof v === "string" ? v : "";
}

/// The run whose planner is calling, or an error. Any other session (no id,
/// no index entry, or an index entry for a run whose session differs) is
/// refused.
export function plannerRun(context: any): Run {
  const sid = callerSessionId(context);
  if (!sid) {
    throw new Error(
      "no calling session: release-testing planner tools only work from a run's own planner session",
    );
  }
  const runId = getSessionRunId(sid);
  const run = runId ? getRun(runId) : null;
  if (!runId || !run || run.session_id !== sid) {
    throw new Error(
      `session ${sid} is not the planner of any release-testing run; only a run's own planner ` +
        "session may call this tool",
    );
  }
  if (run.status === "failed" || run.status === "cancelled") {
    throw new Error(`run ${run.id} is ${run.status}; stop working on it and end your turn`);
  }
  if (!run.counts) run.counts = emptyCounts();
  if (!Array.isArray(run.route_ids)) run.route_ids = [];
  return run;
}

/// Record an accepted call on the run (not yet written): progress counter,
/// live line, timestamp. A finished (idle) run the planner works on again is
/// live again.
function touch(run: Run, line: string): void {
  run.progress_seq = (Number(run.progress_seq) || 0) + 1;
  run.idle_ends = 0;
  run.now = clip(line, LIMITS.activityLine);
  run.updated_at = nowIso();
  if (run.status === "idle") run.status = run.mapping_done ? "testing" : "mapping";
}

function applySymbolCounts(run: Run, symbols: ChangedSymbol[]): void {
  run.counts = { ...run.counts, ...symbolCounts(symbols) };
}

function requireSymbols(run: Run): ChangedSymbol[] {
  const symbols = getSymbols(run.id);
  if (!symbols) {
    throw new Error("no changed symbols reported yet; call release_testing_set_symbols first");
  }
  return symbols;
}

function requireRoute(run: Run, routeId: string): Route {
  const route = run.route_ids.includes(routeId) ? getRoute(run.id, routeId) : null;
  if (!route) {
    throw new Error(
      `unknown route_id '${routeId}'` +
        (run.route_ids.length ? `; this run's routes are ${listIds(run.route_ids)}` : "; this run has no routes yet"),
    );
  }
  if (!Array.isArray(route.tests)) route.tests = [];
  if (!Array.isArray(route.hops)) route.hops = [];
  return route;
}

function finish(run: Run, text: string, status: ActivityStatus): void {
  appendActivity(run.id, text, status);
}

// ── release_testing_phase ───────────────────────────────────────────────────

export function toolPhase(rawArgs: any, context: any): unknown {
  const args = asObject(rawArgs, "arguments");
  onlyKeys(args, ["phase", "note", "abort_reason"], "");
  const run = plannerRun(context);
  const phase = reqEnum(args, "phase", PHASES);
  const note = optString(args, "note", LIMITS.name);
  const abort = optString(args, "abort_reason", LIMITS.detail);
  // After the first call, a note in the phase the run is already in (for
  // example "waiting for your approval" while testing) is the live line on its
  // own, not a phase change.
  const samePhase = run.phase === phase && (run.progress_seq ?? 0) > 0;

  if (abort) {
    const text = `Run failed: ${abort}`;
    touch(run, text);
    run.status = "failed";
    run.error = abort;
    assertFits(RUNS, run.id, run);
    putRun(run);
    finish(run, text, "failed");
    // `reason`, not `error`: an `error` key marks a refused call.
    return { ok: true, run_id: run.id, status: run.status, reason: run.error };
  }

  if (phase === "test") {
    const symbols = requireSymbols(run);
    const pending = symbols.filter((s) => s.state !== "done").map((s) => s.id);
    if (pending.length) {
      throw new Error(
        `cannot move to phase test: ${pending.length} symbol(s) still queued or tracing (` +
          `${listIds(pending)}); report each with release_testing_trace state done first`,
      );
    }
    run.mapping_done = true;
    run.status = "testing";
    applySymbolCounts(run, symbols);
  } else {
    run.mapping_done = false;
    run.status = "mapping";
  }
  run.phase = phase;
  const names: Record<string, string> = {
    diff: "Reading the diff",
    trace: "Tracing routes",
    test: `Mapping done: ${run.counts.routes} routes`,
  };
  const text = note ? (samePhase ? note : `${names[phase]}. ${note}`) : names[phase];
  touch(run, text);
  putRun(run);
  finish(run, text, "info");
  return { ok: true, run_id: run.id, phase: run.phase, mapping_done: run.mapping_done };
}

// ── release_testing_set_symbols ─────────────────────────────────────────────

export function toolSetSymbols(rawArgs: any, context: any): unknown {
  const args = asObject(rawArgs, "arguments");
  onlyKeys(args, ["base_sha", "target_sha", "symbols"], "");
  const run = plannerRun(context);
  const base = reqString(args, "base_sha", 100);
  const target = reqString(args, "target_sha", 100);
  if (!sameSha(base, run.base_sha)) {
    throw new Error(`base_sha ${base} does not match this run's base_sha ${run.base_sha}`);
  }
  if (!sameSha(target, run.target_sha)) {
    throw new Error(`target_sha ${target} does not match this run's target_sha ${run.target_sha}`);
  }
  if (run.mapping_done) {
    throw new Error(
      "mapping is finished (phase test); call release_testing_phase with phase trace before reporting more symbols",
    );
  }
  const input = reqArray(args, "symbols");

  const symbols = getSymbols(run.id) ?? [];
  const seen = new Map<string, ChangedSymbol>();
  for (const s of symbols) seen.set(`${s.name}\u0000${s.file}`, s);
  let next = symbols.reduce((m, s) => Math.max(m, idNumber(s.id)), 0);
  const added: ChangedSymbol[] = [];
  input.forEach((raw, i) => {
    const where = `symbols[${i}]`;
    if (!isObj(raw)) throw new Error(`${where} must be an object`);
    onlyKeys(raw, ["name", "file", "line", "side"], where);
    const name = reqString(raw, "name", LIMITS.name, where);
    const file = reqString(raw, "file", LIMITS.name, where);
    const line = optLine(raw, "line", where);
    const side = reqEnum(raw, "side", SIDES, where);
    if (seen.has(`${name}\u0000${file}`)) return; // dedupe on name + file
    const sym: ChangedSymbol = {
      id: `S${++next}`,
      name,
      file,
      line,
      side,
      state: "queued",
      route_ids: [],
      acknowledged: null,
    };
    seen.set(`${name}\u0000${file}`, sym);
    added.push(sym);
  });
  const all = [...symbols, ...added];
  if (all.length > LIMITS.symbols) {
    throw new Error(`too many symbols: ${all.length}, over the limit of ${LIMITS.symbols} per run`);
  }
  applySymbolCounts(run, all);
  const text = `Read the diff: ${all.length} changed symbols` + (symbols.length ? ` (${added.length} new)` : "");
  touch(run, text);
  assertFits(SYMBOLS, run.id, { items: all });
  assertFits(RUNS, run.id, run);
  putSymbols(run.id, all);
  putRun(run);
  finish(run, text, "change");
  return {
    ok: true,
    added: added.length,
    symbols: all.map((s) => ({ id: s.id, name: s.name, file: s.file, side: s.side, state: s.state })),
  };
}

// ── release_testing_trace ───────────────────────────────────────────────────

interface RouteInput {
  key: string;
  entry_kind: Route["entry_kind"];
  title: string;
  hops: Hop[];
}

function parseRoute(raw: unknown, where: string): RouteInput {
  if (!isObj(raw)) throw new Error(`${where} must be an object`);
  onlyKeys(raw, ["key", "entry_kind", "title", "hops"], where);
  const key = reqString(raw, "key", LIMITS.name, where);
  const entry_kind = reqEnum(raw, "entry_kind", ENTRY_KINDS, where);
  const title = reqString(raw, "title", LIMITS.name, where);
  const hopsRaw = reqArray(raw, "hops", where);
  if (hopsRaw.length === 0) throw new Error(`${where}.hops must list at least the entry point`);
  if (hopsRaw.length > LIMITS.hops) {
    throw new Error(`${where}.hops has ${hopsRaw.length} hops, over the limit of ${LIMITS.hops} per route`);
  }
  const hops: Hop[] = hopsRaw.map((h, j) => {
    const hw = `${where}.hops[${j}]`;
    if (!isObj(h)) throw new Error(`${hw} must be an object`);
    onlyKeys(h, ["name", "file", "line", "changed"], hw);
    return {
      name: reqString(h, "name", LIMITS.name, hw),
      file: optString(h, "file", LIMITS.name, hw) ?? "",
      line: optLine(h, "line", hw),
      changed: optBool(h, "changed", hw),
    };
  });
  return { key, entry_kind, title, hops };
}

/// Merge a re-reported path into an existing route: keep its id, title, kind
/// and tests; add hops it did not have; a hop is changed if either report says so.
function mergeHops(route: Route, hops: Hop[]): void {
  for (const h of hops) {
    const same = route.hops.find((x) => x.name === h.name && x.file === h.file);
    if (same) {
      same.changed = same.changed || h.changed;
      if (same.line === null) same.line = h.line;
    } else {
      route.hops.push({ ...h });
    }
  }
  if (route.hops.length > LIMITS.hops) {
    throw new Error(
      `route ${route.id} (key ${route.key}) would have ${route.hops.length} hops after merging, over ` +
        `the limit of ${LIMITS.hops} per route; report a shorter path`,
    );
  }
}

export function toolTrace(rawArgs: any, context: any): unknown {
  const args = asObject(rawArgs, "arguments");
  onlyKeys(args, ["symbol_id", "state", "routes"], "");
  const run = plannerRun(context);
  const symbolId = reqString(args, "symbol_id", LIMITS.name);
  const state = reqEnum(args, "state", ["tracing", "done"] as const);
  if (run.mapping_done) {
    throw new Error(
      "mapping is finished (phase test); call release_testing_phase with phase trace before tracing again",
    );
  }
  const symbols = requireSymbols(run);
  const sym = symbols.find((s) => s.id === symbolId);
  if (!sym) {
    throw new Error(
      `unknown symbol_id '${symbolId}'` +
        (symbols.length ? `; this run's symbols are ${listIds(symbols.map((s) => s.id))}` : ""),
    );
  }
  if (!Array.isArray(sym.route_ids)) sym.route_ids = [];
  if (run.phase === "diff") run.phase = "trace";

  if (state === "tracing") {
    if (Array.isArray(args.routes) && args.routes.length) {
      throw new Error("routes are only accepted with state done");
    }
    sym.state = "tracing";
    applySymbolCounts(run, symbols);
    const text = `Tracing callers of ${sym.name}`;
    touch(run, text);
    assertFits(SYMBOLS, run.id, { items: symbols });
    assertFits(RUNS, run.id, run);
    putRun(run);
    putSymbols(run.id, symbols);
    finish(run, text, "change");
    return { ok: true, symbol_id: sym.id, state: sym.state };
  }

  // The page shows a symbol as tracing (with a spinner) only if the planner
  // says so first; going straight from queued to done hides the mapping work.
  if (sym.state === "queued") {
    throw new Error(
      `symbol ${sym.id} (${sym.name}) is still queued: call release_testing_trace with state tracing ` +
        "before you start tracing it, then state done with its routes",
    );
  }

  const routesRaw = args.routes === undefined || args.routes === null ? [] : args.routes;
  if (!Array.isArray(routesRaw)) throw new Error("routes must be an array");
  const inputs = routesRaw.map((r: unknown, i: number) => parseRoute(r, `routes[${i}]`));

  const keys = { ...getRouteKeys(run.id) };
  const changed = new Map<string, Route>();
  const created = new Set<string>();
  const result: { key: string; id: string; created: boolean }[] = [];
  const routeIds = [...run.route_ids];
  let next = [...routeIds, ...Object.values(keys)].reduce((m, id) => Math.max(m, idNumber(id)), 0);

  for (const input of inputs) {
    let id = keys[input.key];
    let route: Route | null = id ? (changed.get(id) ?? getRoute(run.id, id)) : null;
    if (route) {
      if (!Array.isArray(route.hops)) route.hops = [];
      if (!Array.isArray(route.tests)) route.tests = [];
      mergeHops(route, input.hops);
    } else {
      if (!id) id = `R${++next}`;
      route = { id, key: input.key, entry_kind: input.entry_kind, title: input.title, hops: input.hops, tests: [], issue: null };
      created.add(id);
    }
    if (!routeIds.includes(id)) {
      routeIds.push(id);
      if (routeIds.length > LIMITS.routes) {
        throw new Error(`too many routes: this would make ${routeIds.length}, over the limit of ${LIMITS.routes} per run`);
      }
      shiftCount(run.counts, null, routeStatus(route));
    }
    keys[input.key] = id;
    changed.set(id, route);
    if (!result.some((r) => r.id === id)) result.push({ key: input.key, id, created: created.has(id) });
  }

  for (const r of result) if (!sym.route_ids.includes(r.id)) sym.route_ids.push(r.id);
  sym.state = "done";
  run.route_ids = routeIds;
  applySymbolCounts(run, symbols);
  const ids = result.map((r) => r.id);
  if (ids.length) run.last_route_id = ids[ids.length - 1];
  const text = ids.length ? `${sym.name} reaches ${listIds(ids, 10)}` : `No route found for ${sym.name}`;
  touch(run, text);

  // Size-check everything, then write in the plan's order.
  for (const route of changed.values()) assertFits(ROUTES, routeKey(run.id, route.id), route);
  assertFits(ROUTE_KEYS, run.id, { keys });
  assertFits(RUNS, run.id, run);
  assertFits(SYMBOLS, run.id, { items: symbols });
  for (const route of changed.values()) putRoute(run.id, route);
  putRouteKeys(run.id, keys);
  putRun(run);
  putSymbols(run.id, symbols);
  finish(run, text, "change");
  return { ok: true, symbol_id: sym.id, state: sym.state, route_ids: ids, routes: result };
}

// ── release_testing_plan_test ───────────────────────────────────────────────

function parseProofs(args: Record<string, any>): ProofKind[] {
  const raw = reqArray(args, "proofs");
  if (raw.length === 0) throw new Error(`proofs must list at least one of ${PROOF_KINDS.join(", ")}`);
  const out: ProofKind[] = [];
  raw.forEach((p, i) => {
    if (typeof p !== "string" || !(PROOF_KINDS as readonly string[]).includes(p)) {
      throw new Error(`proofs[${i}] must be one of ${PROOF_KINDS.join(", ")}; got ${JSON.stringify(p)}`);
    }
    if (!out.includes(p as ProofKind)) out.push(p as ProofKind);
  });
  return out;
}

export function toolPlanTest(rawArgs: any, context: any): unknown {
  const args = asObject(rawArgs, "arguments");
  onlyKeys(args, ["route_id", "kind", "name", "proofs", "command"], "");
  const run = plannerRun(context);
  const routeId = reqString(args, "route_id", LIMITS.name);
  const kind = reqEnum(args, "kind", TEST_KINDS);
  const name = reqString(args, "name", LIMITS.name);
  const proofs = parseProofs(args);
  const command = optString(args, "command", LIMITS.command);
  const route = requireRoute(run, routeId);
  if (route.tests.length >= LIMITS.tests) {
    throw new Error(`route ${route.id} already has ${route.tests.length} tests, the limit of ${LIMITS.tests} per route`);
  }
  const before = routeStatus(route);
  const n = route.tests.reduce((m, t) => Math.max(m, idNumber(t.id)), 0) + 1;
  const test: Test = {
    id: `${route.id}.T${n}`,
    kind,
    name,
    command,
    proofs,
    state: "planned",
    evidence: "",
    commit: null,
    finished_at: null,
  };
  route.tests.push(test);
  const after = routeStatus(route);
  shiftCount(run.counts, before, after);
  const article = kind === "integration" || kind === "e2e" || kind === "api" ? "an" : "a";
  const text = `Planned ${article} ${kind} test for ${route.id}: ${name}`;
  run.last_route_id = route.id;
  touch(run, text);
  assertFits(ROUTES, routeKey(run.id, route.id), route);
  assertFits(RUNS, run.id, run);
  putRoute(run.id, route);
  putRun(run);
  finish(run, text, "planned");
  return { ok: true, test_id: test.id, route_id: route.id, route_status: after };
}

// ── release_testing_test_result ─────────────────────────────────────────────

function parseIssue(raw: unknown): Issue {
  if (!isObj(raw)) {
    throw new Error("failed needs issue: an object with summary (one line saying what is wrong)");
  }
  onlyKeys(raw, ["summary", "detail", "file", "line"], "issue");
  if (raw.summary === undefined || raw.summary === null || String(raw.summary).trim() === "") {
    throw new Error("failed needs issue.summary: one line saying what is wrong");
  }
  return {
    summary: reqString(raw, "summary", LIMITS.name, "issue"),
    detail: optString(raw, "detail", LIMITS.detail, "issue"),
    file: optString(raw, "file", LIMITS.name, "issue"),
    line: optLine(raw, "line", "issue"),
  };
}

export function toolTestResult(rawArgs: any, context: any): unknown {
  const args = asObject(rawArgs, "arguments");
  onlyKeys(args, ["test_id", "state", "commit", "evidence", "issue"], "");
  const run = plannerRun(context);
  const testId = reqString(args, "test_id", LIMITS.name);
  const state = reqEnum(args, "state", ["running", "passed", "failed"] as const);
  const evidence = optString(args, "evidence", LIMITS.evidence);
  const commit = optString(args, "commit", 100);

  const m = /^(R\d+)\.T\d+$/.exec(testId);
  const route = m && run.route_ids.includes(m[1]) ? getRoute(run.id, m[1]) : null;
  const test = route && Array.isArray(route.tests) ? route.tests.find((t) => t.id === testId) : undefined;
  if (!route || !test) {
    throw new Error(`unknown test_id '${testId}'; plan the test with release_testing_plan_test first and use the id it returns`);
  }

  let issue: Issue | null = null;
  if (state === "running") {
    if (evidence || (args.issue !== undefined && args.issue !== null)) {
      throw new Error("evidence and issue are only accepted with state passed or failed");
    }
  } else {
    if (!commit) {
      throw new Error(
        `${state} needs commit: the full sha the test ran against, which must be this run's target_sha ${run.target_sha}`,
      );
    }
    if (!sameSha(commit, run.target_sha)) {
      throw new Error(
        `commit ${commit} is not this run's target_sha ${run.target_sha}; run the test at the target commit and report that sha`,
      );
    }
    if (state === "passed") {
      if (!evidence) {
        throw new Error(
          "passed needs evidence: the command and an output excerpt, a browser run id, or the request and response",
        );
      }
      if (args.issue !== undefined && args.issue !== null) {
        throw new Error("issue is only accepted with state failed");
      }
    } else {
      issue = parseIssue(args.issue);
    }
  }

  const before = routeStatus(route);
  test.state = state;
  if (state === "running") {
    test.evidence = "";
    test.commit = null;
    test.finished_at = null;
  } else {
    test.evidence = evidence ?? "";
    test.commit = run.target_sha;
    test.finished_at = nowIso();
  }
  if (issue) route.issue = issue;
  else if (!route.tests.some((t) => t.state === "failed")) route.issue = null;
  const after = routeStatus(route);
  shiftCount(run.counts, before, after);

  let text: string;
  let status: ActivityStatus;
  if (state === "running") {
    text = `Running ${test.id}: ${test.name}`;
    status = "running";
  } else if (state === "passed") {
    text = after === "proven" ? `${route.id} proven: ${test.name}` : `${test.id} passed: ${test.name}`;
    status = "proven";
  } else {
    text = `${route.id}: issue found, ${issue!.summary}`;
    status = "issue";
  }
  touch(run, text);
  run.last_route_id = route.id;
  assertFits(ROUTES, routeKey(run.id, route.id), route);
  assertFits(RUNS, run.id, run);
  putRoute(run.id, route);
  putRun(run);
  finish(run, text, status);
  return { ok: true, test_id: test.id, state: test.state, route_id: route.id, route_status: after };
}

// ── release_testing_finish ──────────────────────────────────────────────────

export function toolFinish(rawArgs: any, context: any): unknown {
  const args = asObject(rawArgs, "arguments");
  onlyKeys(args, ["summary"], "");
  const run = plannerRun(context);
  const summary = reqString(args, "summary", LIMITS.detail);
  const text = `Finished: ${summary}`;
  touch(run, text);
  // The page prints the summary in full under the live strip; the live line
  // only says the planner is done.
  run.now = "Planner finished; its summary is below";
  run.status = "idle";
  run.summary = summary;
  assertFits(RUNS, run.id, run);
  putRun(run);
  finish(run, text, "info");
  // The verdict is the plugin's to derive; finishing never changes it.
  const v = verdict(run, run.counts);
  return { ok: true, run_id: run.id, status: run.status, verdict: v.text, reasons: v.reasons };
}

// ── Registry and schemas ────────────────────────────────────────────────────

export const PLANNER_TOOLS: Record<string, (args: any, context: any) => unknown> = {
  release_testing_phase: toolPhase,
  release_testing_set_symbols: toolSetSymbols,
  release_testing_trace: toolTrace,
  release_testing_plan_test: toolPlanTest,
  release_testing_test_result: toolTestResult,
  release_testing_finish: toolFinish,
};

const ONLY_PLANNER = " Only works from the run's own planner session.";

const LINE = { type: "integer", minimum: 1, description: "1-based line number." };

export const PLANNER_TOOL_SCHEMAS = [
  {
    name: "release_testing_phase",
    description:
      "Tell the Release Testing page which phase the run is in: diff (reading the diff), trace " +
      "(tracing changed symbols to entry points) or test (planning and running tests). Moving to " +
      "test means mapping is finished and is refused while any symbol is still queued or " +
      "tracing. Calling it again with the phase you are already in and a note only updates the " +
      "page's live line (e.g. that you wait for the owner to approve a command). Pass " +
      "abort_reason ONLY when the run cannot continue at all; it fails the run." +
      ONLY_PLANNER,
    input_schema: {
      type: "object",
      properties: {
        phase: { type: "string", enum: [...PHASES], description: "The phase you are in now." },
        note: { type: "string", description: `One short line on what is happening (max ${LIMITS.name} characters).` },
        abort_reason: {
          type: "string",
          description: "Fails the whole run with this reason, e.g. the target commit cannot be checked out.",
        },
      },
      required: ["phase"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_set_symbols",
    description:
      "Report the symbols (functions, methods, types, constants, config keys, migrations) the " +
      "diff between base_sha and target_sha changes, including symbols the change REMOVED " +
      "(side base). Each is recorded as queued and gets an id (S1, S2, …) that you pass to " +
      "release_testing_trace. Calling again adds new symbols; a name + file already reported " +
      `is skipped. At most ${LIMITS.symbols} symbols per run. The shas must equal the run's.` +
      ONLY_PLANNER,
    input_schema: {
      type: "object",
      properties: {
        base_sha: { type: "string", description: "The run's full base commit sha." },
        target_sha: { type: "string", description: "The run's full target commit sha." },
        symbols: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Symbol name, e.g. OrderService::refund." },
              file: { type: "string", description: "Repository-relative file path." },
              line: LINE,
              side: {
                type: "string",
                enum: [...SIDES],
                description: "target: added; base: removed by the change; both: modified.",
              },
            },
            required: ["name", "file", "side"],
            additionalProperties: false,
          },
        },
      },
      required: ["base_sha", "target_sha", "symbols"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_trace",
    description:
      "Report tracing of one changed symbol. Call with state tracing before you start it (state " +
      "done is refused for a symbol still queued), then with state done and every route " +
      "(entry point → … → the symbol) that reaches it. Routes " +
      "are deduplicated on key: reporting a key that already exists links the existing route " +
      "(same id) and adds any new hops. Returns the route ids (R1, R2, …) for " +
      "release_testing_plan_test. state done with an empty routes array means no route reaches " +
      "the symbol; the user must then accept it before the run can be Ready." +
      ONLY_PLANNER,
    input_schema: {
      type: "object",
      properties: {
        symbol_id: { type: "string", description: "Symbol id from release_testing_set_symbols, e.g. S3." },
        state: { type: "string", enum: ["tracing", "done"] },
        routes: {
          type: "array",
          description: `With state done: every route that reaches the symbol. At most ${LIMITS.routes} routes per run.`,
          items: {
            type: "object",
            properties: {
              key: {
                type: "string",
                description:
                  "Stable unique id of the entry point, e.g. 'POST /api/orders/:id/refund' or " +
                  "'grpc PaymentService.Refund'. The same entry point must always get the same key.",
              },
              entry_kind: { type: "string", enum: [...ENTRY_KINDS] },
              title: { type: "string", description: "Short human title of the route." },
              hops: {
                type: "array",
                description: `The call path from the entry point to the changed code, in order (1 to ${LIMITS.hops} hops).`,
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string", description: "Function, handler, table or component name." },
                    file: { type: "string", description: "Repository-relative file path ('' if none)." },
                    line: LINE,
                    changed: { type: "boolean", description: "True when this hop is changed by the diff." },
                  },
                  required: ["name"],
                  additionalProperties: false,
                },
              },
            },
            required: ["key", "entry_kind", "title", "hops"],
            additionalProperties: false,
          },
        },
      },
      required: ["symbol_id", "state"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_plan_test",
    description:
      "Plan one test for a route and get its test id (e.g. R3.T1). proofs says what the test " +
      "will prove: db (database state checked), code (code path executed), grpc, http, browser " +
      `(real browser run), manual (checked by hand). At most ${LIMITS.tests} tests per route.` +
      ONLY_PLANNER,
    input_schema: {
      type: "object",
      properties: {
        route_id: { type: "string", description: "Route id from release_testing_trace, e.g. R3." },
        kind: { type: "string", enum: [...TEST_KINDS] },
        name: { type: "string", description: "Test name or a one-line description." },
        proofs: { type: "array", items: { type: "string", enum: [...PROOF_KINDS] }, minItems: 1 },
        command: { type: "string", description: "The command that runs it, if any." },
      },
      required: ["route_id", "kind", "name", "proofs"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_test_result",
    description:
      "Report a planned test's state: running when you start it, then passed or failed. passed " +
      "and failed need commit = the run's target_sha (the commit the test ran at). passed needs " +
      "evidence: the command and an output excerpt, a browser run id, or the request and " +
      "response — never report passed for a test you did not run in this session. failed needs " +
      "issue.summary. Reporting running again starts a retest." +
      ONLY_PLANNER,
    input_schema: {
      type: "object",
      properties: {
        test_id: { type: "string", description: "Test id from release_testing_plan_test, e.g. R3.T1." },
        state: { type: "string", enum: ["running", "passed", "failed"] },
        commit: { type: "string", description: "Full sha the test ran against; must be the run's target_sha." },
        evidence: {
          type: "string",
          description: `Proof the test ran and what it showed (max ${LIMITS.evidence} characters; excerpt long output).`,
        },
        issue: {
          type: "object",
          description: "With failed: what is wrong.",
          properties: {
            summary: { type: "string", description: `One line (max ${LIMITS.name} characters).` },
            detail: { type: "string", description: `Details (max ${LIMITS.detail} characters).` },
            file: { type: "string", description: "File where the fault is, if known." },
            line: LINE,
          },
          required: ["summary"],
          additionalProperties: false,
        },
      },
      required: ["test_id", "state"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_finish",
    description:
      "Call when no more routes can be advanced. The summary says which routes are left " +
      "untested or failing and why. The run becomes idle; the verdict is derived by the plugin " +
      "and finishing does not change it." +
      ONLY_PLANNER,
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string", description: `What was proven and what is left and why (max ${LIMITS.detail} characters).` },
      },
      required: ["summary"],
      additionalProperties: false,
    },
  },
];
