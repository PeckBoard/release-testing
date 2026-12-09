// Any-session MCP tools (PLAN.md, Planner Tools, "Any session"): any
// Peckboard session can create runs, read their status, routes, paths,
// results, symbols and activity, and manage them, through the same functions
// the page's HTTP routes use. Read tools derive route status through
// `routeView` (via `runDetail`), so they show exactly what the page shows.
//
// A Release Testing planner session (one with a `session_index` entry) is
// refused every management tool; it reports through the planner tools only.
// Every result is JSON, small by default, names the page in `page_hint`, and
// says when a list or a text was cut.

import { askTestMessage, plannerAction, plannerBlockReason, retestMessage } from "../page/util.js";
import { gitOptions } from "./git";
import { ackSymbol, issueCard, pageProjects } from "./actions";
import {
  cancelRun,
  deleteRun,
  isLive,
  messageRun,
  pickDefaultModel,
  requireRun,
  runDetailChecked,
  safeModels,
  startRun,
} from "./runs";
import { runSummary } from "./state";
import { getActivity, getSessionRunId, listRuns } from "./store";
import {
  type ProofStates,
  type Run,
  type RouteView,
  ENTRY_KINDS,
  MODES,
  PROOF_KINDS,
  ROUTE_STATUSES,
  RUN_STATUSES,
  SYMBOL_STATES,
  TEST_STATES,
} from "./types";

/// Output bounds. Each list tool takes `limit` (and `offset` where a list can
/// be long) and says `cut: true` when more was left out.
export const OUT = {
  routes: 300, // release_testing_routes: default and maximum
  paths: 50, // release_testing_paths: default routes per call
  pathsMax: 300,
  results: 50, // release_testing_results: default tests per call
  resultsMax: 300,
  evidence: 2000, // characters of evidence / issue detail per item by default
  evidenceMax: 4000, // the stored limit
  symbols: 200,
  symbolsMax: 400,
  activity: 30,
  activityMax: 200,
  commits: 30, // release_testing_options: commits per list by default
  commitsMax: 100,
  branches: 200,
  summary: 1000, // run summary in release_testing_status
} as const;

type Tool = (args: any, context: any) => unknown;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function argsOf(args: unknown, allowed: string[]): Record<string, any> {
  const a = args === undefined || args === null ? {} : args;
  if (typeof a !== "object" || Array.isArray(a)) throw new Error("arguments must be an object");
  for (const k of Object.keys(a)) {
    if (!allowed.includes(k)) throw new Error(`unknown argument ${k}; allowed: ${allowed.join(", ") || "none"}`);
  }
  return a as Record<string, any>;
}

function intArg(a: Record<string, any>, name: string, def: number, min: number, max: number): number {
  const v = a[name];
  if (v === undefined || v === null) return def;
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return v;
}

function enumArg<T extends string>(a: Record<string, any>, name: string, values: readonly T[]): T | null {
  const v = a[name];
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) {
    throw new Error(`${name} must be one of ${values.join(", ")}`);
  }
  return v as T;
}

function callerSession(context: any): string {
  return str(context?.sessionId) || str(context?.session_id);
}

/// Who did it, for activity lines and planner messages.
function sessionName(context: any): string {
  const sid = callerSession(context);
  return sid ? `session ${sid}` : "a session";
}

/// Management tools are refused to every Release Testing planner session.
function refusePlanner(context: any, action: string): void {
  const sid = callerSession(context);
  if (sid && getSessionRunId(sid)) {
    throw new Error(
      `a Release Testing planner session cannot ${action}; it reports through the planner tools only`,
    );
  }
}

function listIds(ids: string[], max = 30): string {
  if (!ids.length) return "none";
  return ids.length <= max ? ids.join(", ") : `${ids.slice(0, max).join(", ")} and ${ids.length - max} more`;
}

/// The run, or an error that tells the caller how to find run ids.
function runOf(id: unknown): Run {
  try {
    return requireRun(id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`${msg}; call release_testing_list for run ids`);
  }
}

function clipped(text: string | null | undefined, max: number): { text: string | null; cut: boolean } {
  if (text === null || text === undefined) return { text: null, cut: false };
  return text.length <= max ? { text, cut: false } : { text: text.slice(0, max), cut: true };
}

/// Proof kinds a test of the route lists, with their worst state.
function proofsShown(p: ProofStates): Partial<ProofStates> {
  const out: Partial<ProofStates> = {};
  for (const k of PROOF_KINDS) if (p[k] !== null) out[k] = p[k];
  return out;
}

export function pageHint(runId?: string): string {
  return (
    "Open Release Testing in the Peckboard sidebar to watch the run live" +
    (runId ? ` (run ${runId} is in its runs list).` : ".")
  );
}

function routeOf(routes: RouteView[], runId: string, routeId: unknown): RouteView {
  const id = str(routeId);
  if (!id) throw new Error("route_id is required");
  const route = routes.find((r) => r.id === id);
  if (!route) {
    throw new Error(`route ${id} not found in run ${runId}; routes: ${listIds(routes.map((r) => r.id))}`);
  }
  return route;
}

// ── Create ──────────────────────────────────────────────────────────────────

export function toolOptions(args: any, context: any): unknown {
  const a = argsOf(args, ["folder_id", "repo", "worktree", "ref", "commit_limit"]);
  const folderId = str(a.folder_id) || str(context?.folderId) || str(context?.folder_id);
  if (!folderId) throw new Error("folder_id is required (this session has no folder to default to)");
  const limit = intArg(a, "commit_limit", OUT.commits, 1, OUT.commitsMax);
  const o = gitOptions({
    folder_id: folderId,
    repo: str(a.repo) || undefined,
    worktree: str(a.worktree) || undefined,
    ref: str(a.ref) || undefined,
  });
  const models = safeModels().filter((m) => !/fable/i.test(m.id));
  return {
    folder: o.folder,
    repos: o.repos,
    repo: o.repo,
    default_branch: o.default_branch,
    worktrees: o.worktrees,
    worktree: o.worktree,
    branches: o.branches.slice(0, OUT.branches),
    branches_cut: o.branches.length > OUT.branches,
    ref: o.ref,
    commits: o.commits.slice(0, limit),
    commits_cut: o.commits.length > limit,
    base_commits: o.base_commits.slice(0, limit),
    base_commits_cut: o.base_commits.length > limit,
    modes: [...MODES],
    models: models.map((m) => ({ id: m.id, name: m.display_name })),
    default_model: pickDefaultModel(models) || null,
    how_to_start:
      "release_testing_start: mode branch takes base from base_commits (or the default branch name) and target " +
      "from commits of a branch other than the default one (pass that branch as ref); mode commits takes two " +
      "commits of base_commits, base older than target. Pass repo as repo_path and worktree as worktree_path.",
    page_hint: pageHint(),
  };
}

export function toolStart(args: any, context: any): unknown {
  refusePlanner(context, "start runs");
  const caller = callerSession(context);
  const a = args && typeof args === "object" && !Array.isArray(args) ? { ...args } : {};
  if (!str(a.folder_id)) {
    const own = str(context?.folderId) || str(context?.folder_id);
    if (!own) throw new Error("folder_id is required (this session has no folder to default to)");
    a.folder_id = own;
  }
  const run = startRun(a, caller ? `session:${caller}` : "session");
  if (run.status === "failed") throw new Error(run.error ?? "the run could not be started");
  return { run: runSummary(run), message: pageHint(run.id), page_hint: pageHint(run.id) };
}

// ── Read ────────────────────────────────────────────────────────────────────

export function toolList(args: any, _context: any): unknown {
  const a = argsOf(args, ["status", "limit"]);
  const status = enumArg(a, "status", RUN_STATUSES);
  const limit = intArg(a, "limit", 20, 1, 100);
  const all = listRuns().filter((r) => !status || r.status === status);
  const runs = all.slice(0, limit).map((r) => {
    const s = runSummary(r);
    return {
      id: s.id,
      status: s.status,
      phase: s.phase,
      repo_path: s.repo_path,
      base_ref: s.base_ref,
      target_ref: s.target_ref,
      target_sha: s.target_sha,
      session_id: s.session_id,
      now: s.now,
      error: s.error,
      verdict: s.verdict.text,
      reasons: s.verdict.reasons,
      counts: s.counts,
      created_at: s.created_at,
    };
  });
  return { runs, total: all.length, cut: all.length > runs.length, page_hint: pageHint() };
}

export function toolGet(args: any, _context: any): unknown {
  const a = argsOf(args, ["id"]);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  return { ...d, activity: d.activity.slice(0, 20), page_hint: pageHint(d.run.id) };
}

export function toolStatus(args: any, _context: any): unknown {
  const a = argsOf(args, ["id"]);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const run = d.run;
  const byStatus: Record<string, string[]> = {};
  for (const s of ROUTE_STATUSES) byStatus[s] = [];
  for (const r of d.routes) byStatus[r.status].push(r.id);
  const summary = clipped(run.summary, OUT.summary);
  return {
    id: run.id,
    status: run.status,
    live: isLive(run),
    phase: run.phase,
    mapping_done: run.mapping_done,
    now: run.now,
    verdict: { ready: d.verdict.ready, text: d.verdict.text, reasons: d.verdict.reasons },
    counts: d.verdict.counts,
    symbols: { traced: d.symbols.filter((s) => s.state === "done").length, total: d.symbols.length },
    routes_by_status: byStatus,
    base_ref: run.base_ref,
    target_ref: run.target_ref,
    target_sha: run.target_sha,
    session_id: run.session_id,
    session_gone: d.session_gone,
    last_route_id: run.last_route_id ?? null,
    // Not `error`: a tool result with an `error` key reads as a refused call.
    run_error: run.error,
    summary: summary.text,
    summary_cut: summary.cut,
    updated_at: run.updated_at,
    page_hint: pageHint(run.id),
  };
}

export function toolRoutes(args: any, _context: any): unknown {
  const a = argsOf(args, ["id", "status", "entry_kind", "limit", "offset"]);
  const status = enumArg(a, "status", ROUTE_STATUSES);
  const entryKind = enumArg(a, "entry_kind", ENTRY_KINDS);
  const limit = intArg(a, "limit", OUT.routes, 1, OUT.routes);
  const offset = intArg(a, "offset", 0, 0, 100000);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const matched = d.routes.filter((r) => (!status || r.status === status) && (!entryKind || r.entry_kind === entryKind));
  const page = matched.slice(offset, offset + limit);
  return {
    run_id: d.run.id,
    total: d.routes.length,
    matched: matched.length,
    offset,
    returned: page.length,
    cut: offset + page.length < matched.length,
    routes: page.map((r) => ({
      id: r.id,
      title: r.title,
      entry_kind: r.entry_kind,
      status: r.status,
      proofs: proofsShown(r.proofs),
      hops: r.hops.length,
      changed_hops: r.hops.filter((h) => h.changed).length,
      tests: r.tests.length,
      issue: r.issue ? r.issue.summary : null,
      issue_card: r.issue_card ? r.issue_card.card_id : null,
    })),
    page_hint: pageHint(d.run.id),
  };
}

export function toolRoute(args: any, _context: any): unknown {
  const a = argsOf(args, ["id", "route_id"]);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const r = routeOf(d.routes, d.run.id, a.route_id);
  return {
    run_id: d.run.id,
    route: {
      id: r.id,
      key: r.key,
      title: r.title,
      entry_kind: r.entry_kind,
      status: r.status,
      proofs: r.proofs,
      hops: r.hops,
      tests: r.tests,
      issue: r.issue,
      issue_card: r.issue_card ?? null,
    },
    planner_action: plannerAction(r),
    page_hint: pageHint(d.run.id),
  };
}

export function toolPaths(args: any, _context: any): unknown {
  const a = argsOf(args, ["id", "route_id", "limit", "offset"]);
  const limit = intArg(a, "limit", OUT.paths, 1, OUT.pathsMax);
  const offset = intArg(a, "offset", 0, 0, 100000);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const lane = (r: RouteView) => ({
    id: r.id,
    title: r.title,
    entry_kind: r.entry_kind,
    status: r.status,
    hops: r.hops.map((h) => ({ name: h.name, file: h.file, line: h.line, changed: h.changed })),
  });
  if (a.route_id !== undefined) {
    const r = routeOf(d.routes, d.run.id, a.route_id);
    return { run_id: d.run.id, total: d.routes.length, returned: 1, cut: false, paths: [lane(r)], page_hint: pageHint(d.run.id) };
  }
  const page = d.routes.slice(offset, offset + limit);
  return {
    run_id: d.run.id,
    total: d.routes.length,
    offset,
    returned: page.length,
    cut: offset + page.length < d.routes.length,
    paths: page.map(lane),
    page_hint: pageHint(d.run.id),
  };
}

export function toolResults(args: any, _context: any): unknown {
  const a = argsOf(args, ["id", "state", "route_id", "limit", "offset", "evidence_limit"]);
  const state = enumArg(a, "state", TEST_STATES);
  const limit = intArg(a, "limit", OUT.results, 1, OUT.resultsMax);
  const offset = intArg(a, "offset", 0, 0, 100000);
  const evLimit = intArg(a, "evidence_limit", OUT.evidence, 0, OUT.evidenceMax);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const routes = a.route_id !== undefined ? [routeOf(d.routes, d.run.id, a.route_id)] : d.routes;
  const all = routes.flatMap((r) =>
    r.tests.filter((t) => !state || t.state === state).map((t) => ({ r, t })),
  );
  const page = all.slice(offset, offset + limit);
  let evidenceCut = false;
  const results = page.map(({ r, t }) => {
    const ev = clipped(t.evidence ?? "", evLimit);
    if (ev.cut) evidenceCut = true;
    return {
      route_id: r.id,
      route_title: r.title,
      route_status: r.status,
      test_id: t.id,
      name: t.name,
      kind: t.kind,
      state: t.state,
      proofs: t.proofs,
      command: t.command,
      evidence: ev.text,
      evidence_cut: ev.cut,
      evidence_length: (t.evidence ?? "").length,
      commit: t.commit,
      finished_at: t.finished_at,
    };
  });
  const issues = routes
    .filter((r) => r.issue)
    .map((r) => {
      const detail = clipped(r.issue!.detail, evLimit);
      return {
        route_id: r.id,
        route_title: r.title,
        summary: r.issue!.summary,
        file: r.issue!.file,
        line: r.issue!.line,
        detail: detail.text,
        detail_cut: detail.cut,
        card: r.issue_card ? { card_id: r.issue_card.card_id, project_name: r.issue_card.project_name } : null,
      };
    });
  return {
    run_id: d.run.id,
    target_sha: d.run.target_sha,
    total: all.length,
    offset,
    returned: results.length,
    cut: offset + results.length < all.length,
    evidence_limit: evLimit,
    evidence_cut: evidenceCut,
    results,
    issues,
    page_hint: pageHint(d.run.id),
  };
}

const SYMBOL_FILTERS = [...SYMBOL_STATES, "no_route"] as const;

export function toolSymbols(args: any, _context: any): unknown {
  const a = argsOf(args, ["id", "state", "limit", "offset"]);
  const state = enumArg(a, "state", SYMBOL_FILTERS);
  const limit = intArg(a, "limit", OUT.symbols, 1, OUT.symbolsMax);
  const offset = intArg(a, "offset", 0, 0, 100000);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const noRoute = (s: (typeof d.symbols)[number]) => s.state === "done" && !(s.route_ids && s.route_ids.length);
  const matched = d.symbols.filter((s) => !state || (state === "no_route" ? noRoute(s) : s.state === state));
  const page = matched.slice(offset, offset + limit);
  return {
    run_id: d.run.id,
    total: d.symbols.length,
    matched: matched.length,
    offset,
    returned: page.length,
    cut: offset + page.length < matched.length,
    symbols: page.map((s) => ({
      id: s.id,
      name: s.name,
      file: s.file,
      line: s.line,
      side: s.side,
      state: s.state,
      route_ids: s.route_ids ?? [],
      acknowledged: s.acknowledged ?? null,
      needs_acceptance: noRoute(s) && !s.acknowledged,
    })),
    page_hint: pageHint(d.run.id),
  };
}

export function toolActivity(args: any, _context: any): unknown {
  const a = argsOf(args, ["id", "limit"]);
  const limit = intArg(a, "limit", OUT.activity, 1, OUT.activityMax);
  const run = runOf(a.id);
  const all = getActivity(run.id);
  return {
    run_id: run.id,
    total: all.length,
    returned: Math.min(limit, all.length),
    cut: all.length > limit,
    activity: all.slice(0, limit),
    page_hint: pageHint(run.id),
  };
}

// ── Manage ──────────────────────────────────────────────────────────────────

export function toolCancel(args: any, context: any): unknown {
  refusePlanner(context, "cancel runs");
  const a = argsOf(args, ["id"]);
  runOf(a.id);
  const run = cancelRun(a.id, sessionName(context));
  return { ok: true, id: run.id, status: run.status, page_hint: pageHint(run.id) };
}

export function toolDelete(args: any, context: any): unknown {
  refusePlanner(context, "delete runs");
  const a = argsOf(args, ["id"]);
  const run = runOf(a.id);
  if (isLive(run)) {
    throw new Error(`run ${run.id} is ${run.status} (live); cancel it first with release_testing_cancel, then delete it`);
  }
  deleteRun(run.id);
  return { ok: true, id: run.id, deleted: true, page_hint: pageHint() };
}

export function toolMessage(args: any, context: any): unknown {
  refusePlanner(context, "message a planner");
  const a = argsOf(args, ["id", "text"]);
  const run = runOf(a.id);
  messageRun(run.id, a.text, sessionName(context));
  return { ok: true, id: run.id, page_hint: pageHint(run.id) };
}

/// "Ask planner for a test" and "Retest": the page's own message texts and
/// refusals (`plannerBlockReason`, `plannerAction` in page/util.js).
function plannerRequest(args: any, context: any, kind: "ask" | "retest"): unknown {
  refusePlanner(context, "message a planner");
  const a = argsOf(args, ["id", "route_id"]);
  runOf(a.id);
  const d = runDetailChecked(a.id);
  const block = plannerBlockReason(d.run, d.session_gone);
  if (block) throw new Error(`run ${d.run.id}: ${block}`);
  const r = routeOf(d.routes, d.run.id, a.route_id);
  const action = plannerAction(r);
  if (action !== kind) {
    if (kind === "ask") {
      throw new Error(
        `route ${r.id} already has ${r.tests.length === 1 ? "a test" : `${r.tests.length} tests`}; ` +
          (action === "retest" ? "use release_testing_retest to run them again" : "wait until a test has passed or failed"),
      );
    }
    throw new Error(
      action === "ask"
        ? `route ${r.id} has no test yet; use release_testing_request_test`
        : `route ${r.id}'s tests are only planned or running; wait until a test has passed or failed`,
    );
  }
  const text: string = kind === "ask" ? askTestMessage(d.run, r) : retestMessage(d.run, r);
  messageRun(d.run.id, text, sessionName(context));
  return { ok: true, id: d.run.id, route_id: r.id, sent: kind === "ask" ? "test request" : "retest", message: text, page_hint: pageHint(d.run.id) };
}

export function toolRequestTest(args: any, context: any): unknown {
  return plannerRequest(args, context, "ask");
}

export function toolRetest(args: any, context: any): unknown {
  return plannerRequest(args, context, "retest");
}

export function toolAcceptSymbol(args: any, context: any): unknown {
  refusePlanner(context, "accept symbols");
  const a = argsOf(args, ["id", "symbol_id", "reason"]);
  runOf(a.id);
  const who = sessionName(context);
  const r = ackSymbol(a, who.charAt(0).toUpperCase() + who.slice(1));
  return {
    ok: true,
    id: str(a.id),
    symbol_id: r.symbol_id,
    verdict: { ready: r.verdict.ready, text: r.verdict.text, reasons: r.verdict.reasons },
    page_hint: pageHint(str(a.id)),
  };
}

export function toolIssueCard(args: any, context: any): unknown {
  refusePlanner(context, "create cards");
  const a = argsOf(args, ["id", "route_id", "project_id"]);
  runOf(a.id);
  const who = sessionName(context);
  const r = issueCard(a, who.charAt(0).toUpperCase() + who.slice(1));
  return { ok: true, card: r.card, page_hint: pageHint(str(a.id)) };
}

export function toolProjects(args: any, _context: any): unknown {
  argsOf(args, []);
  return { ...pageProjects(), page_hint: pageHint() };
}

export const SESSION_TOOLS: Record<string, Tool> = {
  release_testing_options: toolOptions,
  release_testing_start: toolStart,
  release_testing_list: toolList,
  release_testing_status: toolStatus,
  release_testing_routes: toolRoutes,
  release_testing_route: toolRoute,
  release_testing_paths: toolPaths,
  release_testing_results: toolResults,
  release_testing_symbols: toolSymbols,
  release_testing_activity: toolActivity,
  release_testing_get: toolGet,
  release_testing_cancel: toolCancel,
  release_testing_delete: toolDelete,
  release_testing_message: toolMessage,
  release_testing_request_test: toolRequestTest,
  release_testing_retest: toolRetest,
  release_testing_accept_symbol: toolAcceptSymbol,
  release_testing_issue_card: toolIssueCard,
  release_testing_projects: toolProjects,
};

// ── Schemas ─────────────────────────────────────────────────────────────────

const RUN_ID = { type: "string", description: "Run id (from release_testing_list or release_testing_start)." };
const ROUTE_ID = { type: "string", description: "Route id, e.g. R1 (from release_testing_routes)." };
const NOT_PLANNER = " Not available to a Release Testing planner session.";

function schema(name: string, description: string, properties: Record<string, unknown>, required: string[] = []) {
  return {
    name,
    description,
    input_schema: { type: "object", properties, required, additionalProperties: false },
  };
}

export const SESSION_TOOL_SCHEMAS = [
  schema(
    "release_testing_options",
    "Valid inputs for release_testing_start: the git repositories in a Peckboard folder (default: this " +
      "session's folder), the chosen repository's worktrees, local branches with the default branch marked, the " +
      "newest commits of `ref` (commits) and of the default branch (base_commits), the planner models and the " +
      "default model. Call it again with repo / worktree / ref to narrow. Same data as the page's New Run form.",
    {
      folder_id: { type: "string", description: "Peckboard folder id; defaults to this session's folder." },
      repo: { type: "string", description: "Absolute repository path from `repos`; defaults to the first." },
      worktree: { type: "string", description: "Absolute worktree path from `worktrees`; defaults to the main checkout." },
      ref: { type: "string", description: "Branch whose commits to list; defaults to the worktree's branch." },
      commit_limit: { type: "integer", minimum: 1, maximum: OUT.commitsMax, description: `Commits per list (default ${OUT.commits}).` },
    },
  ),
  schema(
    "release_testing_start",
    "Start a Release Testing run: a planner session maps every code route the change from base to target " +
      "touches and tests each one; the Release Testing page shows it live. mode branch compares the default " +
      "branch (base) with a commit of another branch (target); mode commits compares two commits on the " +
      "default branch (base an ancestor of target). Refs are branch names or commit shas. Call " +
      "release_testing_options first to pick valid values; an invalid value is refused with the valid choices." +
      NOT_PLANNER,
    {
      folder_id: { type: "string", description: "Peckboard folder id; defaults to this session's folder." },
      repo_path: { type: "string", description: "Absolute path of the repository inside the folder; defaults to the first one found." },
      worktree_path: { type: "string", description: "Absolute worktree path; defaults to the main checkout." },
      mode: { type: "string", enum: [...MODES] },
      base: { type: "string", description: "Base commit or branch (on the default branch)." },
      target: { type: "string", description: "Target commit or branch." },
      model: { type: "string", description: "Planner model id (provider:model) from release_testing_options models; defaults to the strongest Claude model." },
    },
    ["mode", "base", "target"],
  ),
  schema(
    "release_testing_list",
    "List Release Testing runs, newest first, with status, verdict and counts.",
    {
      status: { type: "string", enum: [...RUN_STATUSES] },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 20." },
    },
  ),
  schema(
    "release_testing_status",
    "Compact status of one run, small enough to poll: run status (mapping, testing, idle, failed, cancelled), " +
      "phase, the live line (`now`), the verdict text and what blocks Ready, counts, symbols traced / total, " +
      "route ids grouped by status (untested, planned, running, proven, issue), planner session id, error and " +
      "updated_at.",
    { id: RUN_ID },
    ["id"],
  ),
  schema(
    "release_testing_routes",
    `Every route of a run (at most ${OUT.routes} per call; page with offset): id, title, entry kind, status as ` +
      "the page shows it, proof states (only the kinds a test lists: db, code, grpc, http, browser, manual → " +
      "worst test state), hop and changed-hop counts, test count and the issue summary. Filter by status or " +
      "entry_kind. Use release_testing_route for one route in full.",
    {
      id: RUN_ID,
      status: { type: "string", enum: [...ROUTE_STATUSES] },
      entry_kind: { type: "string", enum: [...ENTRY_KINDS] },
      limit: { type: "integer", minimum: 1, maximum: OUT.routes },
      offset: { type: "integer", minimum: 0 },
    },
    ["id"],
  ),
  schema(
    "release_testing_route",
    "One route in full: its code path (hops from entry point to data, changed ones marked), every test with " +
      "kind, state, proofs, command, evidence, commit and finished_at, the issue and the card made from it, and " +
      "which planner action applies (ask: no test yet → release_testing_request_test; retest: a test passed or " +
      "failed → release_testing_retest; null: tests only planned or running).",
    { id: RUN_ID, route_id: ROUTE_ID },
    ["id", "route_id"],
  ),
  schema(
    "release_testing_paths",
    `The code paths, as on the page's Paths tab: per route the ordered hops {name, file, line, changed} from ` +
      `entry point to data. One route with route_id, else ${OUT.paths} routes per call by default; page with offset.`,
    {
      id: RUN_ID,
      route_id: ROUTE_ID,
      limit: { type: "integer", minimum: 1, maximum: OUT.pathsMax },
      offset: { type: "integer", minimum: 0 },
    },
    ["id"],
  ),
  schema(
    "release_testing_results",
    "Every test across a run: route id and title, test id, name, kind, state, proofs, command, evidence, " +
      `commit and finished_at, plus the issues found. Evidence and issue detail are cut to evidence_limit ` +
      `characters (default ${OUT.evidence}; evidence_cut says so). ${OUT.results} tests per call by default; page ` +
      "with offset. Filter by test state or route_id.",
    {
      id: RUN_ID,
      state: { type: "string", enum: [...TEST_STATES] },
      route_id: ROUTE_ID,
      limit: { type: "integer", minimum: 1, maximum: OUT.resultsMax },
      offset: { type: "integer", minimum: 0 },
      evidence_limit: { type: "integer", minimum: 0, maximum: OUT.evidenceMax },
    },
    ["id"],
  ),
  schema(
    "release_testing_symbols",
    "The changed symbols of a run: id, name, file, line, side (base, target, both), state (queued, tracing, " +
      "done), the routes that reach it, and acceptance. state no_route lists traced symbols with no route; " +
      "needs_acceptance marks those that block Ready until accepted (release_testing_accept_symbol).",
    {
      id: RUN_ID,
      state: { type: "string", enum: [...SYMBOL_FILTERS] },
      limit: { type: "integer", minimum: 1, maximum: OUT.symbolsMax },
      offset: { type: "integer", minimum: 0 },
    },
    ["id"],
  ),
  schema(
    "release_testing_activity",
    `Recent activity lines of a run, newest first (default ${OUT.activity}, at most ${OUT.activityMax}).`,
    { id: RUN_ID, limit: { type: "integer", minimum: 1, maximum: OUT.activityMax } },
    ["id"],
  ),
  schema(
    "release_testing_get",
    "One Release Testing run in full: the run, its changed symbols, routes with status and proofs, the 20 newest " +
      "activity lines and the verdict. Large for big runs; prefer release_testing_status and the list tools.",
    { id: RUN_ID },
    ["id"],
  ),
  schema(
    "release_testing_cancel",
    "Cancel a Release Testing run: its planner session is stopped and the run marked cancelled." + NOT_PLANNER,
    { id: RUN_ID },
    ["id"],
  ),
  schema(
    "release_testing_delete",
    "Delete a run that is not live (idle, failed or cancelled): its documents are removed; the planner " +
      "session's transcript stays. A live run is refused: cancel it first." + NOT_PLANNER,
    { id: RUN_ID },
    ["id"],
  ),
  schema(
    "release_testing_message",
    "Send text to a run's planner session (at most 4000 characters). Refused for a failed or cancelled run." +
      NOT_PLANNER,
    { id: RUN_ID, text: { type: "string", description: "The message for the planner." } },
    ["id", "text"],
  ),
  schema(
    "release_testing_request_test",
    "Ask the planner to plan, run and report a test for a route that has no test yet (the page's \"Ask " +
      "planner for a test\"). Refused when the route already has tests or the planner can take no more " +
      "requests." + NOT_PLANNER,
    { id: RUN_ID, route_id: ROUTE_ID },
    ["id", "route_id"],
  ),
  schema(
    "release_testing_retest",
    "Ask the planner to run a route's passed or failed tests again and report fresh results (the page's " +
      "\"Retest\"). Refused while the route's tests are only planned or running, for a route with no test, or " +
      "when the planner can take no more requests." + NOT_PLANNER,
    { id: RUN_ID, route_id: ROUTE_ID },
    ["id", "route_id"],
  ),
  schema(
    "release_testing_accept_symbol",
    "Accept a traced changed symbol that reaches no route, with a reason (the page's Accept). It is the only " +
      "way such a symbol stops blocking Ready. Refused for a symbol still queued or tracing, one with routes, " +
      "or one already accepted." + NOT_PLANNER,
    {
      id: RUN_ID,
      symbol_id: { type: "string", description: "Symbol id, e.g. S2 (release_testing_symbols state no_route)." },
      reason: { type: "string", description: "Why this change needs no route (at most 300 characters)." },
    },
    ["id", "symbol_id", "reason"],
  ),
  schema(
    "release_testing_issue_card",
    "Create a backlog card from a route's issue (the page's Create card): title the issue summary, description " +
      "the run, the issue, the route, its code path and the failing tests with evidence. Refused when the route " +
      "has no issue or this issue already has a card. Pick project_id from release_testing_projects." + NOT_PLANNER,
    {
      id: RUN_ID,
      route_id: ROUTE_ID,
      project_id: { type: "string", description: "Project id from release_testing_projects." },
    },
    ["id", "route_id", "project_id"],
  ),
  schema(
    "release_testing_projects",
    "Peckboard projects (id, name, folder_id, status) sorted by name: pick project_id for release_testing_issue_card.",
    {},
  ),
];
