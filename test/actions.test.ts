// Step 5: the owner's actions. POST ack-symbol (and the verdict it unblocks),
// POST issue-card (card content, refusals, no second card for one issue),
// GET projects, GET run's issue_card / session_gone / last_route_id, and the
// texts the page sends the planner through POST message.

import { beforeEach, describe, expect, it } from "vitest";
import { hostCalls } from "./fakeHost";
import { BASE_SHA, TARGET_SHA, PLANNER, get, ok, seedRun, seedSymbolAndRoute, startTracing } from "./seed";
import { dispatch } from "../src/lib";
import { API } from "../src/http";
import { UI_ROUTES } from "../src/http";
import {
  askTestMessage,
  canAccept,
  cardPath,
  followTarget,
  plannerAction,
  plannerBlockReason,
  retestMessage,
  runAgainValues,
  // @ts-expect-error plain JS page module
} from "../page/util.js";

const PROJECTS = [
  { id: "p2", name: "Shop", folder_id: "f1", status: "active", context: "secret context" },
  { id: "p1", name: "Backend", folder_id: "f1", status: "active" },
];

let docs: Record<string, any>;
let cards: any[];
let sessionAlive: boolean;

function post(path: string, body: unknown): { status: number; json: any } {
  const v = JSON.parse(
    dispatch("http.request.authed", {
      method: "POST",
      path: `${API}/${path}`,
      query: "",
      body: JSON.stringify(body),
      user: { id: "u1" },
    }),
  );
  expect(v.verdict).toBe("allow");
  return { status: v.payload.status, json: JSON.parse(v.payload.body) };
}

function seed(overrides: Record<string, unknown> = {}): void {
  cards = [];
  sessionAlive = true;
  docs = seedRun(overrides as any, {
    peckboard_orchestrate_session_state: () => ({ exists: sessionAlive }),
    peckboard_list_projects: () => ({ projects: PROJECTS }),
    peckboard_create_card: (input: any) => {
      if (!PROJECTS.some((p) => p.id === input.project_id)) return { error: "project not found" };
      const card = { id: `card-${cards.length + 1}`, ...input };
      cards.push(card);
      return { card };
    },
  }).docs;
}

/// S1 reaches R1; S2 reaches nothing. R1 gets a passing test, mapping ends.
function seedUnmappedLastBlocker(): void {
  ok("release_testing_set_symbols", {
    base_sha: BASE_SHA,
    target_sha: TARGET_SHA,
    symbols: [
      { name: "refund", file: "src/orders.rs", line: 10, side: "both" },
      { name: "REFUND_LIMIT", file: "src/config.rs", side: "target" },
    ],
  });
  startTracing("S1", "S2");
  ok("release_testing_trace", {
    symbol_id: "S1",
    state: "done",
    routes: [{ key: "POST /refund", entry_kind: "http", title: "Refund", hops: [{ name: "refund", changed: true }] }],
  });
  ok("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
  ok("release_testing_plan_test", { route_id: "R1", kind: "api", name: "refund ok", proofs: ["http"] });
  ok("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: TARGET_SHA, evidence: "200 OK" });
  ok("release_testing_phase", { phase: "test" });
}

/// R1 gets a failing test with an issue.
function seedIssue(summary = "Refund twice writes two ledger rows"): void {
  seedSymbolAndRoute();
  ok("release_testing_plan_test", {
    route_id: "R1",
    kind: "api",
    name: "refund_is_idempotent",
    proofs: ["http", "db"],
    command: "cargo test refund_is_idempotent",
  });
  ok("release_testing_test_result", {
    test_id: "R1.T1",
    state: "failed",
    commit: TARGET_SHA,
    evidence: "assertion failed: rows == 1\n left: 2",
    issue: { summary, detail: "ledger::reverse_entry never checks the key.", file: "src/ledger.rs", line: 142 },
  });
}

beforeEach(() => seed());

describe("routes are declared", () => {
  it("adds GET projects, POST ack-symbol and POST issue-card to the manifest's ui_routes", () => {
    expect(UI_ROUTES).toEqual(
      expect.arrayContaining([`GET ${API}/projects`, `POST ${API}/ack-symbol`, `POST ${API}/issue-card`]),
    );
  });
});

describe("POST ack-symbol", () => {
  it("accepting the last unmapped symbol turns the verdict Ready", () => {
    seedUnmappedLastBlocker();
    const before = get("run", "id=run1").json;
    expect(before.verdict.ready).toBe(false);
    expect(before.verdict.reasons).toEqual(["1 changed symbol has no route and is not accepted"]);
    expect(before.run.counts.symbols_unacked).toBe(1);

    const r = post("ack-symbol", { id: "run1", symbol_id: "S2", reason: "config constant, read only at boot" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, symbol_id: "S2", verdict: { ready: true, text: "Ready: all 1 routes found are proven" } });

    const after = get("run", "id=run1").json;
    expect(after.verdict.ready).toBe(true);
    expect(after.symbols[1].acknowledged).toMatchObject({ reason: "config constant, read only at boot" });
    expect(after.activity[0].text).toBe("The owner accepted S2 REFUND_LIMIT with no route: config constant, read only at boot");
    // The stored counts follow too, so the runs list shows Ready.
    expect(docs["runs/run1"].counts).toMatchObject({ symbols_unmapped: 1, symbols_unacked: 0 });
    const list = get("state").json.runs[0];
    expect(list.verdict.ready).toBe(true);
    // The owner's action is not planner progress.
    expect(docs["runs/run1"].progress_seq).toBe(before.run.progress_seq);
  });

  it("leaves the verdict Not ready while another blocker remains", () => {
    seedUnmappedLastBlocker();
    ok("release_testing_phase", { phase: "trace" });
    const r = post("ack-symbol", { id: "run1", symbol_id: "S2", reason: "dead code" });
    expect(r.json.verdict).toMatchObject({ ready: false, reasons: ["mapping is not finished"] });
  });

  it("refuses what cannot be accepted and writes nothing", () => {
    seedUnmappedLastBlocker();
    const snapshot = JSON.stringify(docs);
    const err = (body: unknown) => {
      const r = post("ack-symbol", body);
      expect(r.status).toBe(400);
      return r.json.error as string;
    };
    expect(err({ id: "run1", symbol_id: "S2", reason: "  " })).toMatch(/reason is required/);
    expect(err({ id: "run1", symbol_id: "S2" })).toMatch(/reason is required/);
    expect(err({ id: "run1", symbol_id: "S2", reason: "x".repeat(301) })).toMatch(/limit of 300/);
    expect(err({ id: "run1", symbol_id: "S1", reason: "no" })).toMatch(/S1 has routes \(R1\)/);
    expect(err({ id: "run1", symbol_id: "S9", reason: "no" })).toMatch(/symbol S9 not found/);
    expect(err({ id: "nope", symbol_id: "S2", reason: "no" })).toMatch(/run nope not found/);
    expect(err({ id: "run1", symbol_id: "S2", reason: "no", extra: 1 })).toMatch(/unknown field extra/);
    expect(JSON.stringify(docs)).toBe(snapshot);
    post("ack-symbol", { id: "run1", symbol_id: "S2", reason: "fine" });
    expect(err({ id: "run1", symbol_id: "S2", reason: "again" })).toMatch(/already accepted: fine/);
  });

  it("refuses a symbol the planner is still tracing", () => {
    ok("release_testing_set_symbols", {
      base_sha: BASE_SHA,
      target_sha: TARGET_SHA,
      symbols: [{ name: "a", file: "a.rs", side: "both" }],
    });
    ok("release_testing_trace", { symbol_id: "S1", state: "tracing" });
    expect(post("ack-symbol", { id: "run1", symbol_id: "S1", reason: "x" }).json.error).toMatch(/still tracing/);
  });
});

describe("POST issue-card", () => {
  it("creates a card titled with the issue summary holding the route, code path, failing test and evidence", () => {
    seedIssue();
    const r = post("issue-card", { id: "run1", route_id: "R1", project_id: "p2" });
    expect(r.status).toBe(200);
    expect(r.json.card).toMatchObject({
      route_id: "R1",
      summary: "Refund twice writes two ledger rows",
      card_id: "card-1",
      project_id: "p2",
      project_name: "Shop",
      title: "Refund twice writes two ledger rows",
    });
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.project_id).toBe("p2");
    expect(card.title).toBe("Refund twice writes two ledger rows");
    const d: string = card.description;
    expect(d).toContain("Release Testing run `run1`");
    expect(d).toContain(TARGET_SHA);
    expect(d).toContain("## Issue");
    expect(d).toContain("Where: `src/ledger.rs:142`");
    expect(d).toContain("ledger::reverse_entry never checks the key.");
    expect(d).toContain("## Route\n\nR1 · HTTP · Refund an order");
    expect(d).toContain("Key: `POST /orders/:id/refund`");
    expect(d).toContain("## Code Path\n\n1. `refund_handler` in `src/routes.rs:5`\n2. `refund` in `src/orders.rs:10` (changed by this commit)");
    expect(d).toContain("## Failing Test\n\nR1.T1 · api · `refund_is_idempotent` · proves HTTP, DB");
    expect(d).toContain("```\ncargo test refund_is_idempotent\n```");
    expect(d).toContain("```\nassertion failed: rows == 1\n left: 2\n```");

    // GET run shows the card on the route; the activity says what happened.
    const run = get("run", "id=run1").json;
    expect(run.routes[0].issue_card).toMatchObject({ card_id: "card-1", project_name: "Shop" });
    expect(run.activity[0].text).toBe('The owner created card "Refund twice writes two ledger rows" in Shop from the issue on R1');
  });

  it("is not created twice for the same issue, but a new issue may get its own card", () => {
    seedIssue();
    expect(post("issue-card", { id: "run1", route_id: "R1", project_id: "p2" }).status).toBe(200);
    const again = post("issue-card", { id: "run1", route_id: "R1", project_id: "p1" });
    expect(again.status).toBe(400);
    expect(again.json.error).toMatch(/already created for this issue of R1: card-1 in Shop/);
    expect(cards).toHaveLength(1);

    // A retest that fails with a different issue is a new issue.
    ok("release_testing_test_result", { test_id: "R1.T1", state: "running" });
    expect(get("run", "id=run1").json.routes[0].issue_card).toBeNull();
    ok("release_testing_test_result", {
      test_id: "R1.T1",
      state: "failed",
      commit: TARGET_SHA,
      issue: { summary: "Refund returns 500 on a closed order" },
    });
    expect(get("run", "id=run1").json.routes[0].issue_card).toBeNull();
    const second = post("issue-card", { id: "run1", route_id: "R1", project_id: "p1" });
    expect(second.status).toBe(200);
    expect(cards).toHaveLength(2);
    expect(cards[1].description).toContain("(no evidence recorded)");
  });

  it("is refused without an issue, a project, or a known route", () => {
    seedSymbolAndRoute();
    const r = post("issue-card", { id: "run1", route_id: "R1", project_id: "p2" });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("route R1 has no issue to make a card from");
    expect(post("issue-card", { id: "run1", route_id: "R7", project_id: "p2" }).json.error).toMatch(/route R7 not found/);
    expect(post("issue-card", { id: "run1", route_id: "R1" }).json.error).toMatch(/project_id is required/);
    expect(cards).toHaveLength(0);
    expect(docs["issue_cards/run1"]).toBeUndefined();
  });

  it("refuses an unknown project before creating anything", () => {
    seedIssue();
    expect(post("issue-card", { id: "run1", route_id: "R1", project_id: "p9" }).json.error).toBe("project p9 not found");
    expect(cards).toHaveLength(0);
    expect(hostCalls.some((c) => c.name === "peckboard_create_card")).toBe(false);
  });

  it("delete removes the run's issue_cards document", () => {
    seedIssue();
    post("issue-card", { id: "run1", route_id: "R1", project_id: "p2" });
    expect(docs["issue_cards/run1"].items).toHaveLength(1);
    expect(post("delete", { id: "run1" }).json).toEqual({ ok: true });
    expect(docs["issue_cards/run1"]).toBeUndefined();
  });
});

describe("GET projects", () => {
  it("lists projects by name with only id, name, folder and status", () => {
    expect(get("projects").json).toEqual({
      projects: [
        { id: "p1", name: "Backend", folder_id: "f1", status: "active" },
        { id: "p2", name: "Shop", folder_id: "f1", status: "active" },
      ],
    });
  });
});

describe("GET run for the page's actions", () => {
  it("records the route the planner last changed", () => {
    seedSymbolAndRoute();
    expect(get("run", "id=run1").json.run.last_route_id).toBe("R1");
    ok("release_testing_trace", {
      symbol_id: "S1",
      state: "done",
      routes: [{ key: "job:reconcile", entry_kind: "job", title: "Reconcile", hops: [{ name: "reconcile" }] }],
    });
    expect(get("run", "id=run1").json.run.last_route_id).toBe("R2");
    ok("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "t", proofs: ["code"] });
    expect(get("run", "id=run1").json.run.last_route_id).toBe("R1");
  });

  it("reports session_gone and fails a live run whose planner session is gone", () => {
    sessionAlive = false;
    const r = get("run", "id=run1").json;
    expect(r.session_gone).toBe(true);
    expect(r.run.status).toBe("failed");
    expect(r.run.error).toBe(`the planner session ${PLANNER} no longer exists`);
  });

  it("an idle run whose session is gone stays idle but says so", () => {
    seed({ status: "idle" });
    sessionAlive = false;
    const r = get("run", "id=run1").json;
    expect(r.session_gone).toBe(true);
    expect(r.run.status).toBe("idle");
  });
});

describe("page action helpers", () => {
  const run = { id: "run1", status: "testing", session_id: "s1", target_sha: TARGET_SHA };
  const untested = { id: "R4", title: "Nightly reconcile_refunds", key: "job:reconcile", entry_kind: "job", tests: [] };
  const failed = {
    id: "R3",
    title: "PaymentService.Refund",
    key: "PaymentService.Refund",
    entry_kind: "grpc",
    tests: [
      { id: "R3.T1", name: "grpcurl Refund twice", state: "failed" },
      { id: "R3.T2", name: "unit refund", state: "passed" },
      { id: "R3.T3", name: "planned one", state: "planned" },
    ],
    issue: { summary: "Second call writes a second ledger row" },
  };

  it("words the ask-for-a-test message with the route id, title and target commit", () => {
    expect(askTestMessage(run, untested)).toBe(
      'Route R4 "Nightly reconcile_refunds" (Job) has no test yet (key: job:reconcile). Plan a test for it with ' +
        "release_testing_plan_test (route_id R4), run it in this session at the target commit " +
        TARGET_SHA +
        ", and report the result with release_testing_test_result. If it cannot be tested, say why.",
    );
  });

  it("words the retest message with the finished tests and the current issue", () => {
    expect(retestMessage(run, failed)).toBe(
      'Retest route R3 "PaymentService.Refund" (gRPC) at the target commit ' +
        TARGET_SHA +
        ". Tests to run again: R3.T1 grpcurl Refund twice (failed), R3.T2 unit refund (passed). For each, report " +
        "state running with release_testing_test_result, run it again in this session, then report passed with " +
        "fresh evidence or failed with the issue. Current issue: Second call writes a second ledger row",
    );
  });

  it("keeps both messages within the 4,000-character limit of POST message", () => {
    const long = {
      ...failed,
      title: "t".repeat(300),
      tests: Array.from({ length: 20 }, (_, i) => ({ id: `R3.T${i + 1}`, name: "n".repeat(300), state: "passed" })),
      issue: { summary: "s".repeat(300) },
    };
    expect(retestMessage(run, long).length).toBeLessThanOrEqual(4000);
    expect(retestMessage(run, long)).toContain("and 10 more");
    expect(askTestMessage(run, { ...untested, title: "t".repeat(300), key: "k".repeat(300) }).length).toBeLessThanOrEqual(4000);
  });

  it("offers ask on an untested route, retest once a test finished, nothing while only planned", () => {
    expect(plannerAction(untested)).toBe("ask");
    expect(plannerAction(failed)).toBe("retest");
    expect(plannerAction({ tests: [{ state: "planned" }, { state: "running" }] })).toBeNull();
  });

  it("states why the planner actions are disabled", () => {
    expect(plannerBlockReason(run, false)).toBeNull();
    expect(plannerBlockReason({ ...run, status: "idle" }, false)).toBeNull();
    expect(plannerBlockReason({ ...run, status: "cancelled" }, false)).toMatch(/cancelled/);
    expect(plannerBlockReason({ ...run, status: "failed" }, false)).toMatch(/failed/);
    expect(plannerBlockReason(run, true)).toMatch(/session no longer exists/);
    expect(plannerBlockReason({ ...run, session_id: null }, false)).toMatch(/session no longer exists/);
  });

  it("follows only a route that is on the page", () => {
    expect(followTarget({ last_route_id: "R2" }, [{ id: "R1" }, { id: "R2" }])).toBe("R2");
    expect(followTarget({ last_route_id: "R9" }, [{ id: "R1" }])).toBeNull();
    expect(followTarget({}, [{ id: "R1" }])).toBeNull();
  });

  it("fills Run again from the run's own choices", () => {
    const base = {
      folder_id: "f1",
      repo_path: "/r",
      worktree_path: "/r/wt",
      base_sha: BASE_SHA,
      target_sha: TARGET_SHA,
      model: "claude:claude-opus-5-5",
    };
    expect(runAgainValues({ ...base, mode: "branch", target_ref: "feature/refunds @ 2222222" })).toEqual({
      folder_id: "f1",
      repo_path: "/r",
      worktree_path: "/r/wt",
      mode: "branch",
      target_branch: "feature/refunds",
      base: BASE_SHA,
      target: TARGET_SHA,
      model: "claude:claude-opus-5-5",
    });
    expect(runAgainValues({ ...base, mode: "commits", target_ref: "main" })).toMatchObject({ mode: "commits", target_branch: null });
  });

  it("accepts only a traced symbol with no route that is not accepted yet", () => {
    expect(canAccept({ state: "done", route_ids: [], acknowledged: null })).toBe(true);
    expect(canAccept({ state: "done", route_ids: ["R1"], acknowledged: null })).toBe(false);
    expect(canAccept({ state: "tracing", route_ids: [], acknowledged: null })).toBe(false);
    expect(canAccept({ state: "done", route_ids: [], acknowledged: { reason: "x" } })).toBe(false);
  });

  it("links a card by its project and id", () => {
    expect(cardPath({ project_id: "p 1", card_id: "c1" })).toBe("/projects/p%201?card=c1");
  });
});
