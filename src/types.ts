// Data model (PLAN.md, Data Model): the run, symbol, route, test and activity
// shapes plus their enums and size bounds. Pure, no host calls.

export const RUN_STATUSES = ["mapping", "testing", "idle", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const PHASES = ["diff", "trace", "test"] as const;
export type Phase = (typeof PHASES)[number];

export const MODES = ["branch", "commits"] as const;
export type Mode = (typeof MODES)[number];

export const SIDES = ["base", "target", "both"] as const;
export type Side = (typeof SIDES)[number];

export const SYMBOL_STATES = ["queued", "tracing", "done"] as const;
export type SymbolState = (typeof SYMBOL_STATES)[number];

export const ENTRY_KINDS = [
  "http",
  "grpc",
  "browser",
  "job",
  "webhook",
  "cli",
  "migration",
  "event",
  "other",
] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const TEST_KINDS = ["unit", "integration", "e2e", "browser", "api", "manual"] as const;
export type TestKind = (typeof TEST_KINDS)[number];

export const TEST_STATES = ["planned", "running", "passed", "failed"] as const;
export type TestState = (typeof TEST_STATES)[number];

/// What a test proved; one icon each on the page.
export const PROOF_KINDS = ["db", "code", "grpc", "http", "browser", "manual"] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

/// Derived by the plugin (status.ts); never set by the planner.
export const ROUTE_STATUSES = ["untested", "planned", "running", "proven", "issue"] as const;
export type RouteStatus = (typeof ROUTE_STATUSES)[number];

/// Activity line colour: a route status, a mapping event ("change"), a
/// failure, or plain information.
export type ActivityStatus = RouteStatus | "change" | "failed" | "info";

/// Bounds (PLAN.md, Data Model), enforced in validation with an error that
/// names the limit.
export const LIMITS = {
  symbols: 400, // per run
  routes: 300, // per run
  hops: 30, // per route
  tests: 20, // per route
  evidence: 4000, // characters
  detail: 4000, // issue detail, abort reason, finish summary
  command: 2000, // a test's command line
  name: 300, // names, titles, keys, file paths, notes, issue summary
  activityLine: 300,
  activity: 200, // newest lines kept per run
} as const;

/// Status counts kept on the run document so `GET state` never reads routes.
export interface Counts {
  routes: number;
  untested: number;
  planned: number;
  running: number;
  proven: number;
  issue: number;
  symbols: number;
  /// queued or tracing
  symbols_pending: number;
  /// done with no route
  symbols_unmapped: number;
  /// done with no route and not acknowledged by the user
  symbols_unacked: number;
}

export interface Run {
  id: string;
  folder_id: string;
  repo_path: string;
  worktree_path: string;
  mode: Mode;
  base_ref: string;
  base_sha: string;
  target_ref: string;
  target_sha: string;
  model: string;
  session_id: string | null;
  /// user id or session id
  started_by: string;
  status: RunStatus;
  phase: Phase;
  mapping_done: boolean;
  /// the live line
  now: string;
  error: string | null;
  /// the planner's closing summary (release_testing_finish)
  summary: string | null;
  progress_seq: number;
  seq_at_last_end: number;
  idle_ends: number;
  route_ids: string[];
  counts: Counts;
  /// the route the planner's last accepted call changed (trace, plan_test,
  /// test_result); the page's Follow toggle selects it. Absent on runs
  /// written before step 5.
  last_route_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Acknowledgement {
  reason: string;
  at: string;
}

/// A changed symbol. Named ChangedSymbol to avoid shadowing JS `Symbol`.
export interface ChangedSymbol {
  id: string; // S1, S2, …
  name: string;
  file: string;
  line: number | null;
  side: Side;
  state: SymbolState;
  route_ids: string[];
  acknowledged: Acknowledgement | null;
}

export interface SymbolsDoc {
  items: ChangedSymbol[];
}

export interface Hop {
  name: string;
  file: string;
  line: number | null;
  changed: boolean;
}

export interface Test {
  id: string; // "<route id>.T<n>", e.g. R3.T1
  kind: TestKind;
  name: string;
  command: string | null;
  proofs: ProofKind[];
  state: TestState;
  evidence: string;
  /// the commit a passed or failed result ran against (always the run's target_sha)
  commit: string | null;
  finished_at: string | null;
}

export interface Issue {
  summary: string;
  detail: string | null;
  file: string | null;
  line: number | null;
}

export interface Route {
  id: string; // R1, R2, …
  key: string;
  entry_kind: EntryKind;
  title: string;
  hops: Hop[];
  tests: Test[];
  issue: Issue | null;
}

export interface ActivityLine {
  at: string;
  text: string;
  status: ActivityStatus;
}

export interface ActivityDoc {
  items: ActivityLine[]; // newest first
}

export interface SessionIndexEntry {
  run_id: string;
}

/// `route_keys/<run id>`: route key → route id, for dedupe without reading
/// every route document.
export interface RouteKeysDoc {
  keys: Record<string, string>;
}

/// A card the owner created from a route's issue (`POST issue-card`).
/// Identity is the route id plus the issue summary: the same issue never
/// gets a second card, a new issue on the route may.
export interface IssueCard {
  route_id: string;
  summary: string;
  card_id: string;
  project_id: string;
  project_name: string;
  title: string;
  at: string;
}

/// `issue_cards/<run id>`
export interface IssueCardsDoc {
  items: IssueCard[];
}

/// A route as returned to the page: the stored route plus derived state.
export type ProofStates = Record<ProofKind, TestState | null>;

export interface RouteView extends Route {
  status: RouteStatus;
  proofs: ProofStates;
  /// the card created from the route's current issue, or null
  issue_card?: IssueCard | null;
}

export interface Verdict {
  ready: boolean;
  /// "Ready: all N routes found are proven" or "Not ready"
  text: string;
  /// why it is not ready (empty when ready)
  reasons: string[];
  counts: Counts;
}

export function emptyCounts(): Counts {
  return {
    routes: 0,
    untested: 0,
    planned: 0,
    running: 0,
    proven: 0,
    issue: 0,
    symbols: 0,
    symbols_pending: 0,
    symbols_unmapped: 0,
    symbols_unacked: 0,
  };
}
