// Document store layout (PLAN.md, Data Model). Every document is size-checked
// before it is written, so a put can never hit core's 256 KiB cap
// (PLUGIN_DOC_MAX_BYTES) half-way through a multi-document change: callers
// build every new document first, call `assertFits` on each, then write.
//
//   runs/<run id>                  Run (counts kept here; GET state reads only this)
//   symbols/<run id>               { items: ChangedSymbol[] }
//   routes/<run id>:<route id>     Route (one document per route)
//   activity/<run id>              { items: ActivityLine[] }, newest first, max 200
//   session_index/<session id>     { run_id }
//   route_keys/<run id>            { keys: { <route key>: <route id> } }
//   issue_cards/<run id>           { items: IssueCard[] } (cards made from issues)

import { storeDelete, storeGet, storeList, storePut } from "./host";
import {
  type ActivityDoc,
  type ActivityLine,
  type ActivityStatus,
  type ChangedSymbol,
  type IssueCard,
  type IssueCardsDoc,
  type Route,
  type RouteKeysDoc,
  type Run,
  LIMITS,
} from "./types";

export const RUNS = "runs";
export const SYMBOLS = "symbols";
export const ROUTES = "routes";
export const ACTIVITY = "activity";
export const SESSION_INDEX = "session_index";
export const ROUTE_KEYS = "route_keys";
export const ISSUE_CARDS = "issue_cards";

/// Core's cap on one serialized document.
export const STORE_DOC_MAX_BYTES = 262144;
/// What this plugin lets itself write: the cap minus headroom for core's own
/// re-serialization.
export const DOC_BUDGET_BYTES = 250000;

/// UTF-8 byte length of a string (no TextEncoder in every Extism runtime).
export function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

export function docBytes(data: unknown): number {
  return utf8Bytes(JSON.stringify(data));
}

/// Throw (naming the limit) when a document would not fit.
export function assertFits(collection: string, key: string, data: unknown): void {
  const bytes = docBytes(data);
  if (bytes > DOC_BUDGET_BYTES) {
    throw new Error(
      `${collection} document ${key} would be ${bytes} bytes, over the ${DOC_BUDGET_BYTES}-byte ` +
        `document limit (store cap ${STORE_DOC_MAX_BYTES} bytes); shorten the text you send`,
    );
  }
}

function put(collection: string, key: string, data: unknown): void {
  assertFits(collection, key, data);
  storePut(collection, key, data);
}

function isObj(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function nowIso(): string {
  return new Date().toISOString();
}

// ── Runs ────────────────────────────────────────────────────────────────────

export function getRun(id: string): Run | null {
  const v = storeGet(RUNS, id);
  return isObj(v) ? (v as Run) : null;
}

export function putRun(run: Run): void {
  put(RUNS, run.id, run);
}

/// All runs, newest first.
export function listRuns(): Run[] {
  return storeList(RUNS)
    .map((item) => item.value)
    .filter(isObj)
    .map((r) => r as Run)
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

// ── Symbols ─────────────────────────────────────────────────────────────────

/// The run's symbols, or null when the planner has not reported any yet.
export function getSymbols(runId: string): ChangedSymbol[] | null {
  const v = storeGet(SYMBOLS, runId);
  return isObj(v) && Array.isArray(v.items) ? (v.items as ChangedSymbol[]) : null;
}

export function putSymbols(runId: string, items: ChangedSymbol[]): void {
  put(SYMBOLS, runId, { items });
}

// ── Routes ──────────────────────────────────────────────────────────────────

export function routeKey(runId: string, routeId: string): string {
  return `${runId}:${routeId}`;
}

export function getRoute(runId: string, routeId: string): Route | null {
  const v = storeGet(ROUTES, routeKey(runId, routeId));
  return isObj(v) ? (v as Route) : null;
}

export function putRoute(runId: string, route: Route): void {
  put(ROUTES, routeKey(runId, route.id), route);
}

/// The run's routes in `route_ids` order. A listed id whose document is
/// missing (a write that failed between route and run) is skipped.
export function listRoutes(run: Pick<Run, "id" | "route_ids">): Route[] {
  const out: Route[] = [];
  for (const id of Array.isArray(run.route_ids) ? run.route_ids : []) {
    const r = getRoute(run.id, id);
    if (r) out.push(r);
  }
  return out;
}

export function getRouteKeys(runId: string): Record<string, string> {
  const v = storeGet(ROUTE_KEYS, runId);
  return isObj(v) && isObj(v.keys) ? (v.keys as Record<string, string>) : {};
}

export function putRouteKeys(runId: string, keys: Record<string, string>): void {
  const doc: RouteKeysDoc = { keys };
  put(ROUTE_KEYS, runId, doc);
}

// ── Issue cards ─────────────────────────────────────────────────────────────────

export function getIssueCards(runId: string): IssueCard[] {
  const v = storeGet(ISSUE_CARDS, runId);
  return isObj(v) && Array.isArray(v.items) ? (v.items as IssueCard[]) : [];
}

export function putIssueCards(runId: string, items: IssueCard[]): void {
  const doc: IssueCardsDoc = { items };
  put(ISSUE_CARDS, runId, doc);
}

// ── Activity ────────────────────────────────────────────────────────────────────

export function getActivity(runId: string): ActivityLine[] {
  const v = storeGet(ACTIVITY, runId);
  return isObj(v) && Array.isArray(v.items) ? (v.items as ActivityLine[]) : [];
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

/// Prepend one line, keep the newest LIMITS.activity, and drop more of the
/// oldest if multi-byte text would push the document over budget.
export function appendActivity(runId: string, text: string, status: ActivityStatus): ActivityLine {
  const line: ActivityLine = { at: nowIso(), text: clip(text, LIMITS.activityLine), status };
  const items = [line, ...getActivity(runId)].slice(0, LIMITS.activity);
  const doc: ActivityDoc = { items };
  while (doc.items.length > 1 && docBytes(doc) > DOC_BUDGET_BYTES) doc.items.pop();
  put(ACTIVITY, runId, doc);
  return line;
}

// ── Session index ───────────────────────────────────────────────────────────

export function getSessionRunId(sessionId: string): string | null {
  const v = storeGet(SESSION_INDEX, sessionId);
  return isObj(v) && typeof v.run_id === "string" && v.run_id ? v.run_id : null;
}

export function putSessionIndex(sessionId: string, runId: string): void {
  put(SESSION_INDEX, sessionId, { run_id: runId });
}

// ── Delete ──────────────────────────────────────────────────────────────────

/// Remove every document of a run: route documents first, the run document
/// last, so a failure part-way never leaves a run pointing at nothing it
/// cannot skip.
export function deleteRunDocs(run: Pick<Run, "id" | "route_ids" | "session_id">): void {
  for (const id of Array.isArray(run.route_ids) ? run.route_ids : []) {
    storeDelete(ROUTES, routeKey(run.id, id));
  }
  storeDelete(ROUTE_KEYS, run.id);
  storeDelete(ISSUE_CARDS, run.id);
  storeDelete(SYMBOLS, run.id);
  storeDelete(ACTIVITY, run.id);
  if (run.session_id) storeDelete(SESSION_INDEX, run.session_id);
  storeDelete(RUNS, run.id);
}
