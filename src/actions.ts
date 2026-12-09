// Owner actions from the run page (PLAN.md, Execution Steps step 5):
// `POST ack-symbol` (accept a changed symbol that has no route, with a reason),
// `POST issue-card` (a Peckboard card from a route's issue) and `GET projects`
// (the issue-card project picker). Asking the planner for a test and retesting
// go through `POST message` (runs.ts); the page words those messages.

import { type ProjectInfo, createCard, listProjects } from "./host";
import {
  ISSUE_CARDS,
  SYMBOLS,
  RUNS,
  appendActivity,
  assertFits,
  clip,
  getIssueCards,
  getRoute,
  getSymbols,
  nowIso,
  putIssueCards,
  putRun,
  putSymbols,
} from "./store";
import { requireRun } from "./runs";
import { cardForIssue, symbolCounts, verdict } from "./status";
import { type IssueCard, type Route, type Run, type Verdict, LIMITS, emptyCounts } from "./types";
import { ENTRY_LABELS, PROOF_LABELS } from "./labels";

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function onlyKeys(obj: unknown, allowed: string[]): Record<string, any> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("the request body must be an object");
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`unknown field ${k}; allowed: ${allowed.join(", ")}`);
  }
  return obj as Record<string, any>;
}

// ── POST ack-symbol ─────────────────────────────────────────────────────────

/// Accept a traced symbol that reached no route, with the owner's reason.
/// It is the only thing that clears that blocker from the verdict.
export function ackSymbol(body: unknown, by: string): { ok: true; symbol_id: string; verdict: Verdict } {
  const b = onlyKeys(body, ["id", "symbol_id", "reason"]);
  const run = requireRun(b.id);
  const symbolId = str(b.symbol_id);
  if (!symbolId) throw new Error("symbol_id is required");
  const reason = str(b.reason);
  if (!reason) throw new Error("reason is required: say why this changed symbol needs no route");
  if (reason.length > LIMITS.name) {
    throw new Error(`reason is ${reason.length} characters, over the limit of ${LIMITS.name}`);
  }
  const symbols = getSymbols(run.id) ?? [];
  const sym = symbols.find((s) => s.id === symbolId);
  if (!sym) throw new Error(`symbol ${symbolId} not found in run ${run.id}`);
  if (sym.state !== "done") throw new Error(`symbol ${symbolId} is still ${sym.state}; wait until the planner has traced it`);
  if (Array.isArray(sym.route_ids) && sym.route_ids.length) {
    throw new Error(`symbol ${symbolId} has routes (${sym.route_ids.join(", ")}); only a symbol with no route can be accepted`);
  }
  if (sym.acknowledged) throw new Error(`symbol ${symbolId} is already accepted: ${sym.acknowledged.reason}`);

  sym.acknowledged = { reason, at: nowIso() };
  if (!run.counts) run.counts = emptyCounts();
  run.counts = { ...run.counts, ...symbolCounts(symbols) };
  run.updated_at = nowIso();
  assertFits(SYMBOLS, run.id, { items: symbols });
  assertFits(RUNS, run.id, run);
  putSymbols(run.id, symbols);
  putRun(run);
  appendActivity(run.id, `${by} accepted ${sym.id} ${sym.name} with no route: ${reason}`, "info");
  return { ok: true, symbol_id: sym.id, verdict: verdict(run, run.counts) };
}

// ── GET projects ────────────────────────────────────────────────────────────

export function pageProjects(): { projects: ProjectInfo[] } {
  const projects = listProjects().sort((a, b) => a.name.localeCompare(b.name));
  return { projects };
}

// ── POST issue-card ─────────────────────────────────────────────────────────

function loc(file: string | null | undefined, line: number | null | undefined): string {
  if (!file) return "";
  return line ? `${file}:${line}` : file;
}

function fence(text: string): string {
  // A fence longer than any backtick run inside, so evidence cannot end it.
  const runs = text.match(/`+/g) ?? [];
  const n = Math.max(3, ...runs.map((r) => r.length + 1));
  const f = "`".repeat(n);
  return `${f}\n${text}\n${f}`;
}

/// The card's title and description: the issue summary as the title; the
/// run, the route, its code path, the issue and the failing tests with
/// their evidence in the description.
export function issueCardContent(run: Run, route: Route): { title: string; description: string } {
  const issue = route.issue;
  if (!issue) throw new Error(`route ${route.id} has no issue`);
  const lines: string[] = [];
  lines.push(
    `Found by Release Testing run \`${run.id}\` in \`${run.repo_path}\`: ` +
      `${run.base_ref} (\`${run.base_sha.slice(0, 12)}\`) → ${run.target_ref} (\`${run.target_sha}\`).`,
  );
  lines.push("");
  lines.push("## Issue");
  lines.push("");
  lines.push(issue.summary);
  const at = loc(issue.file, issue.line);
  if (at) lines.push("", `Where: \`${at}\``);
  if (issue.detail) lines.push("", issue.detail);
  lines.push("");
  lines.push("## Route");
  lines.push("");
  lines.push(`${route.id} · ${ENTRY_LABELS[route.entry_kind] ?? route.entry_kind} · ${route.title}`);
  if (route.key && route.key !== route.title) lines.push("", `Key: \`${route.key}\``);
  lines.push("");
  lines.push("## Code Path");
  lines.push("");
  (route.hops ?? []).forEach((h, i) => {
    const where = loc(h.file, h.line);
    lines.push(`${i + 1}. \`${h.name}\`${where ? ` in \`${where}\`` : ""}${h.changed ? " (changed by this commit)" : ""}`);
  });
  const failing = (route.tests ?? []).filter((t) => t.state === "failed");
  lines.push("");
  lines.push(failing.length === 1 ? "## Failing Test" : "## Failing Tests");
  for (const t of failing) {
    lines.push("");
    lines.push(
      `${t.id} · ${t.kind} · \`${t.name}\` · proves ${(t.proofs ?? []).map((p) => PROOF_LABELS[p] ?? p).join(", ")}` +
        (t.commit ? ` · ran at \`${t.commit}\`` : ""),
    );
    if (t.command) lines.push("", "Command:", "", fence(t.command));
    lines.push("", "Evidence:", "", t.evidence ? fence(t.evidence) : "(no evidence recorded)");
  }
  if (!failing.length) lines.push("", "(no failed test is recorded on the route)");
  return { title: clip(issue.summary, LIMITS.name), description: lines.join("\n") };
}

/// Create a card from a route's issue in the chosen project. Refused when the
/// route has no issue or a card already exists for this same issue.
export function issueCard(body: unknown, by: string): { ok: true; card: IssueCard } {
  const b = onlyKeys(body, ["id", "route_id", "project_id"]);
  const run = requireRun(b.id);
  const routeId = str(b.route_id);
  if (!routeId) throw new Error("route_id is required");
  const projectId = str(b.project_id);
  if (!projectId) throw new Error("project_id is required: pick the project for the card");
  const route = (Array.isArray(run.route_ids) && run.route_ids.includes(routeId) ? getRoute(run.id, routeId) : null) as Route | null;
  if (!route) throw new Error(`route ${routeId} not found in run ${run.id}`);
  if (!route.issue) throw new Error(`route ${routeId} has no issue to make a card from`);
  const cards = getIssueCards(run.id);
  const existing = cardForIssue(cards, route);
  if (existing) {
    throw new Error(`a card was already created for this issue of ${routeId}: ${existing.card_id} in ${existing.project_name}`);
  }
  const project = listProjects().find((p) => p.id === projectId);
  if (!project) throw new Error(`project ${projectId} not found`);
  const { title, description } = issueCardContent(run, route);
  // Size-check the record before the card exists, so a refused write cannot
  // leave a card the page does not know about.
  const draft: IssueCard = {
    route_id: route.id,
    summary: route.issue.summary,
    card_id: "x".repeat(36),
    project_id: project.id,
    project_name: project.name,
    title,
    at: nowIso(),
  };
  assertFits(ISSUE_CARDS, run.id, { items: [...cards, draft] });
  const cardId = createCard({ project_id: project.id, title, description });
  const card: IssueCard = { ...draft, card_id: cardId };
  putIssueCards(run.id, [...cards, card]);
  appendActivity(run.id, `${by} created card "${title}" in ${project.name} from the issue on ${route.id}`, "info");
  return { ok: true, card };
}
