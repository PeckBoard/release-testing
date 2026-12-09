// Any-session MCP tools (sessionTools.ts): read tools against a seeded run
// driven through the planner tools, compared with what `GET run` (the page)
// shows; filters, paging and truncation flags; management tools with the
// page's own messages and refusals.

import { beforeEach, describe, expect, it } from "vitest";
import { BASE_SHA, PLANNER, TARGET_SHA, get, ok, refused, seedRun } from "./seed";
import { askTestMessage, retestMessage } from "../page/util.js";
import { OUT } from "../src/sessionTools";

const USER = "sess-user";
let docs: Record<string, any>;
let sent: { session_id: string; text: string }[];
let terminated: string[];
let alive: Set<string>;
let cards: any[];

const LONG_EVIDENCE = "$ npm test -- quote\n" + "ok ".repeat(1000).trim(); // 3,019 characters

function install(): void {
  sent = [];
  terminated = [];
  cards = [];
  alive = new Set([PLANNER]);
  docs = seedRun(
    {},
    {
      peckboard_orchestrate_send: (input: any) => {
        sent.push(input);
        return { ok: true };
      },
      peckboard_orchestrate_terminate: ({ session_id }: any) => {
        terminated.push(session_id);
        return { ok: true };
      },
      peckboard_orchestrate_session_state: ({ session_id }: any) => ({ exists: alive.has(session_id) }),
      peckboard_list_projects: () => ({
        projects: [
          { id: "p2", name: "Shop", folder_id: "f1", status: "active" },
          { id: "p1", name: "Backend", folder_id: "f1", status: "active" },
        ],
      }),
      peckboard_create_card: (input: any) => {
        cards.push(input);
        return { card: { id: `card-${cards.length}` } };
      },
    },
  ).docs;

  // The planner maps two symbols: S1 reaches three routes, S2 none.
  ok("release_testing_set_symbols", {
    base_sha: BASE_SHA,
    target_sha: TARGET_SHA,
    symbols: [
      { name: "computeTotal", file: "src/total.ts", line: 3, side: "both" },
      { name: "features.giftWrap", file: "config.json", side: "both" },
    ],
  });
  ok("release_testing_trace", { symbol_id: "S1", state: "tracing" });
  ok("release_testing_trace", {
    symbol_id: "S1",
    state: "done",
    routes: [
      {
        key: "POST /quote",
        entry_kind: "http",
        title: "Quote a cart",
        hops: [
          { name: "handleQuote", file: "src/http.ts", line: 10 },
          { name: "computeTotal", file: "src/total.ts", line: 3, changed: true },
        ],
      },
      {
        key: "job nightly_invoices",
        entry_kind: "job",
        title: "Nightly invoices",
        hops: [
          { name: "scheduledJobs", file: "src/jobs.ts", line: 1 },
          { name: "runNightlyInvoices", file: "src/jobs.ts", line: 8 },
          { name: "computeTotal", file: "src/total.ts", line: 3, changed: true },
        ],
      },
      {
        key: "cli totals",
        entry_kind: "cli",
        title: "Print totals",
        hops: [{ name: "main", file: "bin/totals.ts", line: 1 }],
      },
    ],
  });
  ok("release_testing_trace", { symbol_id: "S2", state: "tracing" });
  ok("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
  ok("release_testing_phase", { phase: "test" });
  ok("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "quote handler", proofs: ["code", "http"], command: "npm test -- quote" });
  ok("release_testing_test_result", { test_id: "R1.T1", state: "running" });
  ok("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: TARGET_SHA, evidence: LONG_EVIDENCE });
  ok("release_testing_plan_test", { route_id: "R2", kind: "integration", name: "nightly job", proofs: ["db"] });
  ok("release_testing_test_result", { test_id: "R2.T1", state: "running" });
  ok("release_testing_test_result", {
    test_id: "R2.T1",
    state: "failed",
    commit: TARGET_SHA,
    evidence: "amount: NaN",
    issue: { summary: "Invoices total NaN for lines without qty", detail: "qty default removed", file: "src/total.ts", line: 4 },
  });
}

beforeEach(install);

/// A tool call from an ordinary session (not a planner).
const tool = (name: string, args: unknown, sid: string = USER) => ok(name, args, sid);
const page = () => get("run", "id=run1").json;

describe("read tools match the page", () => {
  it("release_testing_status is compact and agrees with GET run", () => {
    const s = tool("release_testing_status", { id: "run1" });
    const g = page();
    expect(s).toMatchObject({
      id: "run1",
      status: "testing",
      live: true,
      phase: "test",
      mapping_done: true,
      now: g.run.now,
      session_id: PLANNER,
      session_gone: false,
      run_error: null,
      updated_at: g.run.updated_at,
    });
    expect(s.verdict).toEqual({ ready: false, text: g.verdict.text, reasons: g.verdict.reasons });
    expect(s.counts).toEqual(g.run.counts);
    expect(s.symbols).toEqual({ traced: 2, total: 2 });
    expect(s.routes_by_status).toEqual({ untested: ["R3"], planned: [], running: [], proven: ["R1"], issue: ["R2"] });
    expect(s.page_hint).toMatch(/Release Testing in the Peckboard sidebar.*run1/);
    expect(JSON.stringify(s).length).toBeLessThan(2000);
  });

  it("release_testing_routes lists every route with the page's status and proofs, filterable", () => {
    const r = tool("release_testing_routes", { id: "run1" });
    const g = page();
    expect(r).toMatchObject({ total: 3, matched: 3, returned: 3, cut: false });
    expect(r.routes.map((x: any) => [x.id, x.status])).toEqual(g.routes.map((x: any) => [x.id, x.status]));
    for (const x of r.routes) {
      const want = g.routes.find((y: any) => y.id === x.id);
      const shown = Object.fromEntries(Object.entries(want.proofs).filter(([, v]) => v !== null));
      expect(x.proofs).toEqual(shown);
    }
    expect(r.routes[0]).toEqual({
      id: "R1",
      title: "Quote a cart",
      entry_kind: "http",
      status: "proven",
      proofs: { code: "passed", http: "passed" },
      hops: 2,
      changed_hops: 1,
      tests: 1,
      issue: null,
      issue_card: null,
    });
    expect(r.routes[1]).toMatchObject({ id: "R2", status: "issue", hops: 3, changed_hops: 1, issue: "Invoices total NaN for lines without qty" });
    expect(tool("release_testing_routes", { id: "run1", status: "issue" }).routes.map((x: any) => x.id)).toEqual(["R2"]);
    expect(tool("release_testing_routes", { id: "run1", entry_kind: "cli" }).routes.map((x: any) => x.id)).toEqual(["R3"]);
    const p = tool("release_testing_routes", { id: "run1", limit: 1, offset: 1 });
    expect(p).toMatchObject({ matched: 3, offset: 1, returned: 1, cut: true });
    expect(p.routes[0].id).toBe("R2");
  });

  it("release_testing_route returns one route in full with the planner action", () => {
    const r = tool("release_testing_route", { id: "run1", route_id: "R2" });
    const want = page().routes.find((x: any) => x.id === "R2");
    expect(r.route.status).toBe(want.status);
    expect(r.route.hops).toEqual(want.hops);
    expect(r.route.tests).toEqual(want.tests);
    expect(r.route.issue).toEqual(want.issue);
    expect(r.route.proofs).toEqual(want.proofs);
    expect(r.planner_action).toBe("retest");
    expect(tool("release_testing_route", { id: "run1", route_id: "R3" }).planner_action).toBe("ask");
  });

  it("release_testing_paths gives the ordered hops per route, one route or a page", () => {
    const p = tool("release_testing_paths", { id: "run1" });
    expect(p).toMatchObject({ total: 3, returned: 3, cut: false });
    expect(p.paths[1]).toEqual({
      id: "R2",
      title: "Nightly invoices",
      entry_kind: "job",
      status: "issue",
      hops: [
        { name: "scheduledJobs", file: "src/jobs.ts", line: 1, changed: false },
        { name: "runNightlyInvoices", file: "src/jobs.ts", line: 8, changed: false },
        { name: "computeTotal", file: "src/total.ts", line: 3, changed: true },
      ],
    });
    const one = tool("release_testing_paths", { id: "run1", route_id: "R1" });
    expect(one.paths.map((x: any) => x.id)).toEqual(["R1"]);
    expect(tool("release_testing_paths", { id: "run1", limit: 2 })).toMatchObject({ returned: 2, cut: true });
  });

  it("release_testing_results lists every test, cuts evidence at the limit and says so", () => {
    const r = tool("release_testing_results", { id: "run1" });
    expect(r).toMatchObject({ total: 2, returned: 2, cut: false, evidence_limit: OUT.evidence, evidence_cut: true, target_sha: TARGET_SHA });
    const t1 = r.results[0];
    expect(t1).toMatchObject({
      route_id: "R1",
      route_title: "Quote a cart",
      route_status: "proven",
      test_id: "R1.T1",
      name: "quote handler",
      kind: "unit",
      state: "passed",
      proofs: ["code", "http"],
      command: "npm test -- quote",
      commit: TARGET_SHA,
      evidence_cut: true,
      evidence_length: LONG_EVIDENCE.length,
    });
    expect(t1.evidence).toBe(LONG_EVIDENCE.slice(0, OUT.evidence));
    expect(typeof t1.finished_at).toBe("string");
    expect(r.results[1]).toMatchObject({ test_id: "R2.T1", state: "failed", evidence: "amount: NaN", evidence_cut: false });
    expect(r.issues).toEqual([
      {
        route_id: "R2",
        route_title: "Nightly invoices",
        summary: "Invoices total NaN for lines without qty",
        file: "src/total.ts",
        line: 4,
        detail: "qty default removed",
        detail_cut: false,
        card: null,
      },
    ]);
    const full = tool("release_testing_results", { id: "run1", evidence_limit: 4000 });
    expect(full.results[0].evidence).toBe(LONG_EVIDENCE);
    expect(full.evidence_cut).toBe(false);
    expect(tool("release_testing_results", { id: "run1", state: "failed" }).results.map((x: any) => x.test_id)).toEqual(["R2.T1"]);
    expect(tool("release_testing_results", { id: "run1", route_id: "R1" }).results.map((x: any) => x.test_id)).toEqual(["R1.T1"]);
    expect(tool("release_testing_results", { id: "run1", limit: 1 })).toMatchObject({ returned: 1, cut: true });
  });

  it("release_testing_symbols lists symbols with routes and acceptance, filterable", () => {
    const s = tool("release_testing_symbols", { id: "run1" });
    expect(s).toMatchObject({ total: 2, matched: 2, cut: false });
    expect(s.symbols[0]).toMatchObject({ id: "S1", state: "done", side: "both", route_ids: ["R1", "R2", "R3"], needs_acceptance: false });
    const nr = tool("release_testing_symbols", { id: "run1", state: "no_route" });
    expect(nr.symbols).toEqual([
      { id: "S2", name: "features.giftWrap", file: "config.json", line: null, side: "both", state: "done", route_ids: [], acknowledged: null, needs_acceptance: true },
    ]);
    expect(tool("release_testing_symbols", { id: "run1", state: "queued" }).symbols).toEqual([]);
  });

  it("release_testing_activity returns the newest lines, bounded", () => {
    const a = tool("release_testing_activity", { id: "run1", limit: 3 });
    expect(a.activity).toEqual(page().activity.slice(0, 3));
    expect(a).toMatchObject({ returned: 3, cut: true });
    expect(tool("release_testing_activity", { id: "run1" }).activity.length).toBeLessThanOrEqual(OUT.activity);
  });

  it("release_testing_get still returns the full detail; list states the page", () => {
    const g = tool("release_testing_get", { id: "run1" });
    expect(g.routes.map((r: any) => r.status)).toEqual(["proven", "issue", "untested"]);
    expect(g.session_gone).toBe(false);
    const l = tool("release_testing_list", {});
    expect(l).toMatchObject({ total: 1, cut: false });
    expect(l.page_hint).toMatch(/sidebar/);
  });

  it("read tools refuse unknown runs, routes, filters and arguments", () => {
    expect(refused("release_testing_status", { id: "nope" }, USER)).toBe("run nope not found; call release_testing_list for run ids");
    expect(refused("release_testing_status", {}, USER)).toMatch(/id is required/);
    expect(refused("release_testing_route", { id: "run1", route_id: "R9" }, USER)).toBe("route R9 not found in run run1; routes: R1, R2, R3");
    expect(refused("release_testing_paths", { id: "run1", route_id: "R9" }, USER)).toMatch(/route R9 not found/);
    expect(refused("release_testing_results", { id: "run1", route_id: "R9" }, USER)).toMatch(/route R9 not found/);
    expect(refused("release_testing_routes", { id: "run1", status: "green" }, USER)).toBe(
      "status must be one of untested, planned, running, proven, issue",
    );
    expect(refused("release_testing_routes", { id: "run1", entry_kind: "ftp" }, USER)).toMatch(/entry_kind must be one of http/);
    expect(refused("release_testing_results", { id: "run1", state: "ok" }, USER)).toMatch(/state must be one of planned, running, passed, failed/);
    expect(refused("release_testing_results", { id: "run1", evidence_limit: 5000 }, USER)).toMatch(/from 0 to 4000/);
    expect(refused("release_testing_symbols", { id: "run1", state: "x" }, USER)).toMatch(/no_route/);
    expect(refused("release_testing_routes", { id: "run1", limit: 301 }, USER)).toMatch(/limit must be an integer from 1 to 300/);
    expect(refused("release_testing_status", { id: "run1", extra: 1 }, USER)).toBe("unknown argument extra; allowed: id");
  });

  it("a live run whose planner session is gone reads as failed, as on the page", () => {
    alive.delete(PLANNER);
    const s = tool("release_testing_status", { id: "run1" });
    expect(s.status).toBe("failed");
    expect(s.session_gone).toBe(true);
    expect(s.run_error).toMatch(/planner session sess-planner no longer exists/);
  });

  it("route lists are bounded at 300 per call", () => {
    const g = tool("release_testing_routes", { id: "run1" });
    expect(g.routes.length).toBeLessThanOrEqual(OUT.routes);
    expect(OUT.routes).toBe(300);
    expect(OUT.evidence).toBe(2000);
  });
});

describe("management tools", () => {
  const MANAGE: [string, unknown][] = [
    ["release_testing_start", { mode: "commits", base: "a", target: "b" }],
    ["release_testing_cancel", { id: "run1" }],
    ["release_testing_delete", { id: "run1" }],
    ["release_testing_message", { id: "run1", text: "hi" }],
    ["release_testing_request_test", { id: "run1", route_id: "R3" }],
    ["release_testing_retest", { id: "run1", route_id: "R1" }],
    ["release_testing_accept_symbol", { id: "run1", symbol_id: "S2", reason: "unused flag" }],
    ["release_testing_issue_card", { id: "run1", route_id: "R2", project_id: "p1" }],
  ];

  it("refuses every management tool to a planner session, writing nothing", () => {
    docs["runs/other"] = { ...docs["runs/run1"], id: "other", session_id: "sess-other" };
    docs["session_index/sess-other"] = { run_id: "other" };
    const before = JSON.stringify(docs);
    for (const [name, args] of MANAGE) {
      expect(refused(name, args, PLANNER)).toMatch(/a Release Testing planner session cannot/);
      expect(refused(name, args, "sess-other")).toMatch(/a Release Testing planner session cannot/);
    }
    expect(JSON.stringify(docs)).toBe(before);
    expect(sent).toEqual([]);
    expect(terminated).toEqual([]);
    expect(cards).toEqual([]);
    // reading stays open to a planner
    expect(ok("release_testing_status", { id: "run1" }, PLANNER).id).toBe("run1");
  });

  it("delete refuses a live run; after cancel it removes the run", () => {
    expect(refused("release_testing_delete", { id: "run1" }, USER)).toBe(
      "run run1 is testing (live); cancel it first with release_testing_cancel, then delete it",
    );
    expect(docs["runs/run1"]).toBeDefined();
    expect(tool("release_testing_cancel", { id: "run1" })).toMatchObject({ ok: true, status: "cancelled" });
    expect(terminated).toEqual([PLANNER]);
    expect(docs["activity/run1"].items[0].text).toBe(`Cancelled by session ${USER}`);
    expect(tool("release_testing_delete", { id: "run1" })).toMatchObject({ ok: true, id: "run1", deleted: true });
    expect(Object.keys(docs).filter((k) => k.includes("run1"))).toEqual([]);
    expect(refused("release_testing_delete", { id: "run1" }, USER)).toMatch(/run run1 not found/);
  });

  it("message sends text to the planner, naming the session", () => {
    expect(tool("release_testing_message", { id: "run1", text: "Also test the CSV export" })).toMatchObject({ ok: true });
    expect(sent).toEqual([
      { session_id: PLANNER, text: `Message from session ${USER} about Release Testing run run1:\n\nAlso test the CSV export` },
    ]);
    expect(docs["activity/run1"].items[0].text).toBe(`Session ${USER}: Also test the CSV export`);
    expect(refused("release_testing_message", { id: "run1", text: "x".repeat(4001) }, USER)).toMatch(/limit of 4000/);
  });

  it("request_test and retest send the page's own messages", () => {
    const g = page();
    const r3 = g.routes.find((r: any) => r.id === "R3");
    const r1 = g.routes.find((r: any) => r.id === "R1");
    const ask = tool("release_testing_request_test", { id: "run1", route_id: "R3" });
    expect(ask).toMatchObject({ ok: true, route_id: "R3", sent: "test request" });
    expect(ask.message).toBe(askTestMessage(g.run, r3));
    const re = tool("release_testing_retest", { id: "run1", route_id: "R1" });
    expect(re.message).toBe(retestMessage(page().run, r1));
    expect(sent.map((m) => m.text)).toEqual([
      `Message from session ${USER} about Release Testing run run1:\n\n${askTestMessage(g.run, r3)}`,
      `Message from session ${USER} about Release Testing run run1:\n\n${retestMessage(page().run, r1)}`,
    ]);
  });

  it("request_test and retest have the page's refusals", () => {
    expect(refused("release_testing_request_test", { id: "run1", route_id: "R1" }, USER)).toBe(
      "route R1 already has a test; use release_testing_retest to run them again",
    );
    expect(refused("release_testing_retest", { id: "run1", route_id: "R3" }, USER)).toBe(
      "route R3 has no test yet; use release_testing_request_test",
    );
    ok("release_testing_plan_test", { route_id: "R3", kind: "manual", name: "run the CLI", proofs: ["manual"] });
    expect(refused("release_testing_retest", { id: "run1", route_id: "R3" }, USER)).toMatch(/only planned or running/);
    expect(refused("release_testing_request_test", { id: "run1", route_id: "R3" }, USER)).toMatch(/wait until a test has passed or failed/);
    expect(refused("release_testing_retest", { id: "run1", route_id: "R9" }, USER)).toMatch(/route R9 not found/);
    expect(sent).toEqual([]);
    alive.delete(PLANNER);
    expect(refused("release_testing_retest", { id: "run1", route_id: "R1" }, USER)).toMatch(/run run1: The run failed/);
    install();
    tool("release_testing_cancel", { id: "run1" });
    expect(refused("release_testing_retest", { id: "run1", route_id: "R1" }, USER)).toMatch(/The run is cancelled/);
    expect(sent).toEqual([]);
  });

  it("accept_symbol accepts a symbol with no route and clears that blocker", () => {
    const before = tool("release_testing_status", { id: "run1" }).verdict.reasons;
    expect(before.some((r: string) => /changed symbol has no route/.test(r))).toBe(true);
    const a = tool("release_testing_accept_symbol", { id: "run1", symbol_id: "S2", reason: "flag is unused" });
    expect(a).toMatchObject({ ok: true, symbol_id: "S2" });
    expect(a.verdict.reasons.some((r: string) => /no route/.test(r))).toBe(false);
    expect(docs["symbols/run1"].items[1].acknowledged.reason).toBe("flag is unused");
    expect(docs["activity/run1"].items[0].text).toBe(`Session ${USER} accepted S2 features.giftWrap with no route: flag is unused`);
    expect(refused("release_testing_accept_symbol", { id: "run1", symbol_id: "S1", reason: "x" }, USER)).toMatch(/has routes/);
    expect(refused("release_testing_accept_symbol", { id: "run1", symbol_id: "S2", reason: "x" }, USER)).toMatch(/already accepted/);
    expect(refused("release_testing_accept_symbol", { id: "run1", symbol_id: "S9", reason: "x" }, USER)).toMatch(/symbol S9 not found/);
  });

  it("projects and issue_card create one card per issue", () => {
    expect(tool("release_testing_projects", {}).projects.map((p: any) => p.name)).toEqual(["Backend", "Shop"]);
    const c = tool("release_testing_issue_card", { id: "run1", route_id: "R2", project_id: "p1" });
    expect(c.card).toMatchObject({ route_id: "R2", card_id: "card-1", project_id: "p1", project_name: "Backend", title: "Invoices total NaN for lines without qty" });
    expect(cards[0].description).toContain("## Failing Test");
    expect(tool("release_testing_results", { id: "run1" }).issues[0].card).toEqual({ card_id: "card-1", project_name: "Backend" });
    expect(tool("release_testing_routes", { id: "run1", status: "issue" }).routes[0].issue_card).toBe("card-1");
    expect(refused("release_testing_issue_card", { id: "run1", route_id: "R2", project_id: "p1" }, USER)).toMatch(/already created/);
    expect(refused("release_testing_issue_card", { id: "run1", route_id: "R1", project_id: "p1" }, USER)).toMatch(/has no issue/);
    expect(refused("release_testing_issue_card", { id: "run1", route_id: "R2x", project_id: "p1" }, USER)).toMatch(/not found/);
    expect(cards).toHaveLength(1);
  });
});
