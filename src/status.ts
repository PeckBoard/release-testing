// Status Rules (PLAN.md): route status, proof icon state per kind, status
// counts and the verdict. Pure: no host calls, so every rule is unit-tested.

import {
  type ChangedSymbol,
  type Counts,
  type IssueCard,
  type ProofStates,
  type Route,
  type RouteStatus,
  type RouteView,
  type Run,
  type Test,
  type TestState,
  type Verdict,
  PROOF_KINDS,
  emptyCounts,
} from "./types";

/// Route status from its tests. Precedence when rows overlap: issue (any
/// failed) over running (any running) over planned; proven needs at least one
/// test and all passed; no tests is untested.
export function routeStatus(route: Pick<Route, "tests">): RouteStatus {
  const tests: Test[] = Array.isArray(route.tests) ? route.tests : [];
  if (tests.length === 0) return "untested";
  if (tests.some((t) => t.state === "failed")) return "issue";
  if (tests.some((t) => t.state === "running")) return "running";
  if (tests.every((t) => t.state === "passed")) return "proven";
  return "planned";
}

/// Worst first: a proof icon takes the first of these that any of the route's
/// tests listing that proof is in.
export const PROOF_ORDER: readonly TestState[] = ["failed", "running", "planned", "passed"];

/// Per proof kind, the worst state among the tests that list it, or null when
/// no test lists it (the page shows no icon).
export function proofStates(route: Pick<Route, "tests">): ProofStates {
  const out = {} as ProofStates;
  const tests: Test[] = Array.isArray(route.tests) ? route.tests : [];
  for (const kind of PROOF_KINDS) {
    let worst: TestState | null = null;
    for (const t of tests) {
      if (!Array.isArray(t.proofs) || !t.proofs.includes(kind)) continue;
      if (worst === null || PROOF_ORDER.indexOf(t.state) < PROOF_ORDER.indexOf(worst)) {
        worst = t.state;
      }
    }
    out[kind] = worst;
  }
  return out;
}

export function routeView(route: Route): RouteView {
  return { ...route, status: routeStatus(route), proofs: proofStates(route) };
}

/// The card made from this route's current issue, if any. A card belongs to
/// one issue (route id plus summary): a new issue on the route has none yet.
export function cardForIssue(cards: IssueCard[], route: Pick<Route, "id" | "issue">): IssueCard | null {
  const issue = route.issue;
  if (!issue) return null;
  return cards.find((c) => c.route_id === route.id && c.summary === issue.summary) ?? null;
}

/// Symbol part of the counts.
export function symbolCounts(symbols: ChangedSymbol[]): Pick<
  Counts,
  "symbols" | "symbols_pending" | "symbols_unmapped" | "symbols_unacked"
> {
  let pending = 0;
  let unmapped = 0;
  let unacked = 0;
  for (const s of symbols) {
    if (s.state !== "done") {
      pending++;
      continue;
    }
    if (!s.route_ids || s.route_ids.length === 0) {
      unmapped++;
      if (!s.acknowledged) unacked++;
    }
  }
  return {
    symbols: symbols.length,
    symbols_pending: pending,
    symbols_unmapped: unmapped,
    symbols_unacked: unacked,
  };
}

/// Full counts from the route and symbol documents.
export function statusCounts(routes: Pick<Route, "tests">[], symbols: ChangedSymbol[]): Counts {
  const c = emptyCounts();
  for (const r of routes) {
    c.routes++;
    c[routeStatus(r)]++;
  }
  return { ...c, ...symbolCounts(symbols) };
}

/// Move one route between status buckets (incremental upkeep of run.counts).
export function shiftCount(counts: Counts, from: RouteStatus | null, to: RouteStatus | null): void {
  if (from) counts[from] = Math.max(0, counts[from] - 1);
  if (to) counts[to]++;
  if (from === null && to !== null) counts.routes++;
  if (from !== null && to === null) counts.routes = Math.max(0, counts.routes - 1);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/// The verdict. Ready only when mapping is finished, there is at least one
/// symbol, every route is proven and every symbol with no route has been
/// accepted by the user. Nothing the planner reports (finish included) can
/// turn it Ready on its own.
export function verdict(run: Pick<Run, "mapping_done">, counts: Counts): Verdict {
  const reasons: string[] = [];
  if (!run.mapping_done) reasons.push("mapping is not finished");
  if (counts.symbols === 0) reasons.push("no changed symbols reported");
  if (counts.symbols_pending > 0) {
    reasons.push(`${plural(counts.symbols_pending, "symbol is", "symbols are")} not traced yet`);
  }
  const unproven = counts.routes - counts.proven;
  if (unproven > 0) {
    reasons.push(
      `${unproven} of ${plural(counts.routes, "route is", "routes are")} not proven`,
    );
  }
  if (counts.symbols_unacked > 0) {
    reasons.push(
      `${plural(counts.symbols_unacked, "changed symbol has", "changed symbols have")} no route and ${
        counts.symbols_unacked === 1 ? "is" : "are"
      } not accepted`,
    );
  }
  const ready = reasons.length === 0;
  return {
    ready,
    // The plan's exact wording: the plugin cannot see a route the planner
    // never reported, so it must not claim more than "routes found".
    text: ready ? `Ready: all ${counts.routes} routes found are proven` : "Not ready",
    reasons,
    counts,
  };
}
