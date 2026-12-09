import { beforeEach, describe, expect, it } from "vitest";
import { BASE_SHA, TARGET_SHA, callTool, get, ok, refused, seedRun, seedSymbolAndRoute, startTracing } from "./seed";
import { hostCalls } from "./fakeHost";
import { manifestObject } from "../src/manifest";
import { PLANNER_TOOLS } from "../src/tools";
import { SESSION_TOOLS } from "../src/sessionTools";
import { appendActivity, DOC_BUDGET_BYTES, utf8Bytes } from "../src/store";
import { LIMITS } from "../src/types";

let docs: Record<string, any>;
const run = () => docs["runs/run1"];
const route = (id: string) => docs[`routes/run1:${id}`];
const symbols = () => docs["symbols/run1"].items;
const activity = () => docs["activity/run1"].items;

beforeEach(() => {
  docs = seedRun().docs;
});

const SYMS = {
  base_sha: BASE_SHA,
  target_sha: TARGET_SHA,
  symbols: [
    { name: "refund", file: "src/orders.rs", line: 10, side: "both" },
    { name: "old_refund", file: "src/legacy.rs", side: "base" },
  ],
};

function httpRoute(key = "POST /orders/:id/refund", extraHop?: any) {
  const hops: any[] = [{ name: "refund_handler", file: "src/routes.rs", line: 5 }];
  if (extraHop) hops.push(extraHop);
  return { key, entry_kind: "http", title: "Refund an order", hops };
}

describe("manifest tools", () => {
  it("declares the six planner tools and the any-session tools with object schemas", () => {
    const tools: any[] = (manifestObject() as any).mcp_tools;
    expect(tools.map((t) => t.name).sort()).toEqual(
      [...Object.keys(PLANNER_TOOLS), ...Object.keys(SESSION_TOOLS)].sort(),
    );
    expect(tools).toHaveLength(6 + 19);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(60);
      expect(t.input_schema.type).toBe("object");
      expect(t.input_schema.additionalProperties).toBe(false);
    }
  });
});

describe("caller resolution", () => {
  it("refuses every planner tool from another session, no session, or an unknown session", () => {
    docs["session_index/other"] = { run_id: "run1" }; // index forged/stale for a session that is not the run's
    for (const tool of Object.keys(PLANNER_TOOLS)) {
      expect(refused(tool, {}, "stranger")).toMatch(/not the planner of any release-testing run/);
      expect(refused(tool, {}, "other")).toMatch(/not the planner/);
      expect(refused(tool, {}, null)).toMatch(/no calling session/);
    }
    expect(run().progress_seq).toBe(0);
  });

  it("refuses calls on a cancelled or failed run", () => {
    docs["runs/run1"] = { ...run(), status: "cancelled" };
    expect(refused("release_testing_phase", { phase: "trace" })).toMatch(/run run1 is cancelled/);
  });

  it("rejects unknown arguments", () => {
    expect(refused("release_testing_phase", { phase: "trace", bogus: 1 })).toMatch(/unknown argument bogus/);
  });
});

describe("bookkeeping", () => {
  it("every accepted call bumps progress_seq, now, updated_at and appends one activity line", () => {
    ok("release_testing_phase", { phase: "diff", note: "reading" });
    expect(run().progress_seq).toBe(1);
    expect(run().now).toBe("Reading the diff. reading");
    expect(run().updated_at).not.toBe("2026-12-09T10:00:00.000Z");
    expect(activity()).toHaveLength(1);
    ok("release_testing_set_symbols", SYMS);
    expect(run().progress_seq).toBe(2);
    expect(activity()).toHaveLength(2);
    expect(activity()[0].text).toBe("Read the diff: 2 changed symbols");
    // a refused call changes nothing
    refused("release_testing_trace", { symbol_id: "S9", state: "tracing" });
    expect(run().progress_seq).toBe(2);
    expect(activity()).toHaveLength(2);
  });

  it("activity keeps only the newest 200 lines", () => {
    for (let i = 0; i < 205; i++) appendActivity("run1", `line ${i}`, "info");
    expect(activity()).toHaveLength(LIMITS.activity);
    expect(activity()[0].text).toBe("line 204");
    expect(activity()[199].text).toBe("line 5");
  });

  it("activity lines are clipped to 300 characters and stay under the document budget", () => {
    for (let i = 0; i < 205; i++) appendActivity("run1", "😀".repeat(400), "info");
    expect(activity()[0].text.length).toBeLessThanOrEqual(LIMITS.activityLine);
    expect(utf8Bytes(JSON.stringify(docs["activity/run1"]))).toBeLessThanOrEqual(DOC_BUDGET_BYTES);
  });
});

describe("release_testing_phase", () => {
  it("refuses phase test before symbols are reported and while any is queued or tracing", () => {
    expect(refused("release_testing_phase", { phase: "test" })).toMatch(/release_testing_set_symbols first/);
    ok("release_testing_set_symbols", SYMS);
    expect(refused("release_testing_phase", { phase: "test" })).toMatch(/2 symbol\(s\) still queued or tracing \(S1, S2\)/);
    ok("release_testing_trace", { symbol_id: "S1", state: "tracing" });
    ok("release_testing_trace", { symbol_id: "S2", state: "tracing" });
    ok("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
    expect(refused("release_testing_phase", { phase: "test" })).toMatch(/S1/);
    ok("release_testing_trace", { symbol_id: "S1", state: "done", routes: [httpRoute()] });
    const r = ok("release_testing_phase", { phase: "test" });
    expect(r.mapping_done).toBe(true);
    expect(run()).toMatchObject({ phase: "test", mapping_done: true, status: "testing" });
  });

  it("a note in the current phase is the live line on its own", () => {
    ok("release_testing_set_symbols", SYMS);
    startTracing("S1", "S2");
    ok("release_testing_trace", { symbol_id: "S1", state: "done", routes: [] });
    ok("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
    ok("release_testing_phase", { phase: "test", note: "2 symbols, no routes" });
    expect(run().now).toBe("Mapping done: 0 routes. 2 symbols, no routes");
    ok("release_testing_phase", { phase: "test", note: "Waiting for the owner to approve node --test" });
    expect(run().now).toBe("Waiting for the owner to approve node --test");
    expect(activity()[0].text).toBe("Waiting for the owner to approve node --test");
  });

  it("abort_reason fails the run", () => {
    ok("release_testing_phase", { phase: "diff", abort_reason: "target commit missing" });
    expect(run()).toMatchObject({ status: "failed", error: "target commit missing" });
    expect(activity()[0]).toMatchObject({ status: "failed" });
    expect(refused("release_testing_phase", { phase: "trace" })).toMatch(/is failed/);
  });

  it("rejects an unknown phase", () => {
    expect(refused("release_testing_phase", { phase: "deploy" })).toMatch(/phase must be one of diff, trace, test/);
  });
});

describe("release_testing_set_symbols", () => {
  it("records symbols as queued with ids, including removed ones", () => {
    const r = ok("release_testing_set_symbols", SYMS);
    expect(r.symbols).toEqual([
      { id: "S1", name: "refund", file: "src/orders.rs", side: "both", state: "queued" },
      { id: "S2", name: "old_refund", file: "src/legacy.rs", side: "base", state: "queued" },
    ]);
    expect(run().counts).toMatchObject({ symbols: 2, symbols_pending: 2 });
  });

  it("rejects shas that differ from the run's", () => {
    expect(refused("release_testing_set_symbols", { ...SYMS, base_sha: "abc" })).toMatch(
      new RegExp(`base_sha abc does not match this run's base_sha ${BASE_SHA}`),
    );
    expect(refused("release_testing_set_symbols", { ...SYMS, target_sha: BASE_SHA })).toMatch(/target_sha/);
  });

  it("dedupes on name + file when called again", () => {
    ok("release_testing_set_symbols", SYMS);
    const r = ok("release_testing_set_symbols", {
      ...SYMS,
      symbols: [SYMS.symbols[0], { name: "new_fn", file: "src/x.rs", side: "target" }],
    });
    expect(r.added).toBe(1);
    expect(symbols().map((s: any) => s.id)).toEqual(["S1", "S2", "S3"]);
  });

  it("enforces the symbol limit and field rules", () => {
    const many = Array.from({ length: LIMITS.symbols + 1 }, (_, i) => ({ name: `f${i}`, file: "a.rs", side: "target" }));
    expect(refused("release_testing_set_symbols", { ...SYMS, symbols: many })).toMatch(/limit of 400 per run/);
    expect(
      refused("release_testing_set_symbols", { ...SYMS, symbols: [{ name: "x", file: "a.rs", side: "left" }] }),
    ).toMatch(/symbols\[0\]\.side must be one of base, target, both/);
    expect(
      refused("release_testing_set_symbols", { ...SYMS, symbols: [{ name: "x".repeat(301), file: "a.rs", side: "base" }] }),
    ).toMatch(/symbols\[0\]\.name is 301 characters, over the limit of 300/);
  });
});

describe("release_testing_trace", () => {
  beforeEach(() => {
    ok("release_testing_set_symbols", SYMS);
  });

  it("errors on an unknown symbol id, naming it", () => {
    expect(refused("release_testing_trace", { symbol_id: "S9", state: "tracing" })).toMatch(/unknown symbol_id 'S9'/);
  });

  it("tracing marks the symbol and moves the run out of phase diff", () => {
    ok("release_testing_trace", { symbol_id: "S1", state: "tracing" });
    expect(symbols()[0].state).toBe("tracing");
    expect(run().phase).toBe("trace");
  });

  it("refuses done for a symbol never reported as tracing, writing nothing", () => {
    expect(refused("release_testing_trace", { symbol_id: "S1", state: "done", routes: [httpRoute()] })).toMatch(
      /symbol S1 \(refund\) is still queued: call release_testing_trace with state tracing/,
    );
    expect(symbols()[0].state).toBe("queued");
    expect(docs["routes/run1:R1"]).toBeUndefined();
    startTracing("S1");
    ok("release_testing_trace", { symbol_id: "S1", state: "done", routes: [httpRoute()] });
    // a symbol already done may be reported done again (more routes)
    ok("release_testing_trace", { symbol_id: "S1", state: "done", routes: [] });
  });

  it("done upserts routes, deduped on key, and links them to the symbol", () => {
    startTracing("S1", "S2");
    const a = ok("release_testing_trace", {
      symbol_id: "S1",
      state: "done",
      routes: [httpRoute(), { key: "grpc Pay.Refund", entry_kind: "grpc", title: "gRPC refund", hops: [{ name: "Refund" }] }],
    });
    expect(a.route_ids).toEqual(["R1", "R2"]);
    expect(a.routes.every((r: any) => r.created)).toBe(true);
    const b = ok("release_testing_trace", {
      symbol_id: "S2",
      state: "done",
      routes: [httpRoute("POST /orders/:id/refund", { name: "old_refund", file: "src/legacy.rs", changed: true })],
    });
    expect(b.routes).toEqual([{ key: "POST /orders/:id/refund", id: "R1", created: false }]);
    expect(run().route_ids).toEqual(["R1", "R2"]);
    expect(run().counts).toMatchObject({ routes: 2, untested: 2 });
    expect(route("R1").hops.map((h: any) => h.name)).toEqual(["refund_handler", "old_refund"]);
    expect(symbols()[1].route_ids).toEqual(["R1"]);
    expect(docs["route_keys/run1"].keys).toEqual({ "POST /orders/:id/refund": "R1", "grpc Pay.Refund": "R2" });
    // the same key twice in one call is one route
    const c = ok("release_testing_trace", { symbol_id: "S1", state: "done", routes: [httpRoute(), httpRoute()] });
    expect(c.route_ids).toEqual(["R1"]);
  });

  it("empty routes records a symbol with no route", () => {
    startTracing("S2");
    ok("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
    expect(symbols()[1]).toMatchObject({ state: "done", route_ids: [] });
    expect(run().counts).toMatchObject({ symbols_unmapped: 1, symbols_unacked: 1 });
    expect(activity()[0].text).toBe("No route found for old_refund");
  });

  it("validates routes and enforces the hop limit", () => {
    startTracing("S1");
    expect(
      refused("release_testing_trace", { symbol_id: "S1", state: "done", routes: [{ ...httpRoute(), entry_kind: "ftp" }] }),
    ).toMatch(/routes\[0\]\.entry_kind must be one of/);
    const hops = Array.from({ length: 31 }, (_, i) => ({ name: `h${i}` }));
    expect(refused("release_testing_trace", { symbol_id: "S1", state: "done", routes: [{ ...httpRoute(), hops }] })).toMatch(
      /31 hops, over the limit of 30 per route/,
    );
    expect(docs["routes/run1:R1"]).toBeUndefined();
  });

  it("refuses tracing once mapping is finished", () => {
    startTracing("S1", "S2");
    ok("release_testing_trace", { symbol_id: "S1", state: "done", routes: [] });
    ok("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
    ok("release_testing_phase", { phase: "test" });
    expect(refused("release_testing_trace", { symbol_id: "S1", state: "tracing" })).toMatch(/mapping is finished/);
  });
});

describe("tests and results", () => {
  beforeEach(() => {
    seedSymbolAndRoute();
  });

  it("plan_test errors on an unknown route id, naming it", () => {
    expect(
      refused("release_testing_plan_test", { route_id: "R9", kind: "unit", name: "x", proofs: ["code"] }),
    ).toMatch(/unknown route_id 'R9'; this run's routes are R1/);
  });

  it("plan_test validates kind and proofs and adds a planned test", () => {
    expect(refused("release_testing_plan_test", { route_id: "R1", kind: "smoke", name: "x", proofs: ["code"] })).toMatch(
      /kind must be one of unit, integration, e2e, browser, api, manual/,
    );
    expect(refused("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "x", proofs: [] })).toMatch(
      /proofs must list at least one/,
    );
    expect(refused("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "x", proofs: ["ftp"] })).toMatch(
      /proofs\[0\] must be one of db, code, grpc, http, browser, manual/,
    );
    const r = ok("release_testing_plan_test", { route_id: "R1", kind: "api", name: "refund over HTTP", proofs: ["http", "db", "http"] });
    expect(r).toMatchObject({ test_id: "R1.T1", route_id: "R1", route_status: "planned" });
    expect(route("R1").tests[0]).toMatchObject({ state: "planned", proofs: ["http", "db"] });
    expect(run().counts).toMatchObject({ untested: 0, planned: 1 });
    expect(activity()[0].text).toBe("Planned an api test for R1: refund over HTTP");
    ok("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "refund unit", proofs: ["code"] });
    expect(activity()[0].text).toBe("Planned a unit test for R1: refund unit");
  });

  it("enforces the per-route test limit", () => {
    for (let i = 0; i < LIMITS.tests; i++) {
      ok("release_testing_plan_test", { route_id: "R1", kind: "unit", name: `t${i}`, proofs: ["code"] });
    }
    expect(refused("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "x", proofs: ["code"] })).toMatch(
      /limit of 20 per route/,
    );
  });

  describe("test_result", () => {
    beforeEach(() => {
      ok("release_testing_plan_test", { route_id: "R1", kind: "api", name: "refund over HTTP", proofs: ["http"] });
    });

    it("errors on an unknown test id, naming it", () => {
      expect(refused("release_testing_test_result", { test_id: "R1.T9", state: "running" })).toMatch(/unknown test_id 'R1.T9'/);
      expect(refused("release_testing_test_result", { test_id: "nope", state: "running" })).toMatch(/unknown test_id 'nope'/);
    });

    it("passed needs non-empty evidence", () => {
      expect(
        refused("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: TARGET_SHA }),
      ).toMatch(/passed needs evidence/);
      expect(
        refused("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: TARGET_SHA, evidence: "   " }),
      ).toMatch(/passed needs evidence/);
      expect(route("R1").tests[0].state).toBe("planned");
    });

    it("evidence over 4,000 characters is rejected, naming the limit", () => {
      expect(
        refused("release_testing_test_result", {
          test_id: "R1.T1",
          state: "passed",
          commit: TARGET_SHA,
          evidence: "x".repeat(4001),
        }),
      ).toMatch(/evidence is 4001 characters, over the limit of 4000/);
    });

    it("failed needs an issue summary", () => {
      expect(refused("release_testing_test_result", { test_id: "R1.T1", state: "failed", commit: TARGET_SHA })).toMatch(
        /failed needs issue/,
      );
      expect(
        refused("release_testing_test_result", { test_id: "R1.T1", state: "failed", commit: TARGET_SHA, issue: { detail: "x" } }),
      ).toMatch(/failed needs issue.summary/);
    });

    it("a result must name the run's target sha", () => {
      expect(
        refused("release_testing_test_result", { test_id: "R1.T1", state: "passed", evidence: "ok" }),
      ).toMatch(/passed needs commit/);
      expect(
        refused("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: BASE_SHA, evidence: "ok" }),
      ).toMatch(new RegExp(`commit ${BASE_SHA} is not this run's target_sha ${TARGET_SHA}`));
    });

    it("running → passed proves the route; a failed retest raises an issue; a passing retest clears it", () => {
      ok("release_testing_test_result", { test_id: "R1.T1", state: "running" });
      expect(run().counts).toMatchObject({ planned: 0, running: 1 });
      const p = ok("release_testing_test_result", {
        test_id: "R1.T1",
        state: "passed",
        commit: TARGET_SHA.toUpperCase(),
        evidence: "cargo test refund: 1 passed",
      });
      expect(p.route_status).toBe("proven");
      expect(route("R1").tests[0]).toMatchObject({ state: "passed", commit: TARGET_SHA, evidence: "cargo test refund: 1 passed" });
      expect(run().counts).toMatchObject({ running: 0, proven: 1 });
      expect(activity()[0]).toMatchObject({ text: "R1 proven: refund over HTTP", status: "proven" });

      ok("release_testing_test_result", { test_id: "R1.T1", state: "running" });
      expect(route("R1").tests[0]).toMatchObject({ evidence: "", commit: null, finished_at: null });
      ok("release_testing_test_result", {
        test_id: "R1.T1",
        state: "failed",
        commit: TARGET_SHA,
        issue: { summary: "duplicate ledger row", detail: "two rows", file: "src/ledger.rs", line: 4 },
      });
      expect(route("R1").issue).toEqual({ summary: "duplicate ledger row", detail: "two rows", file: "src/ledger.rs", line: 4 });
      expect(run().counts).toMatchObject({ proven: 0, issue: 1 });

      ok("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: TARGET_SHA, evidence: "fixed" });
      expect(route("R1").issue).toBeNull();
      expect(run().counts).toMatchObject({ issue: 0, proven: 1, routes: 1 });
    });

    it("running refuses evidence and issue", () => {
      expect(refused("release_testing_test_result", { test_id: "R1.T1", state: "running", evidence: "x" })).toMatch(
        /only accepted with state passed or failed/,
      );
    });
  });
});

describe("release_testing_finish", () => {
  it("makes the run idle without changing the verdict; later work revives it", () => {
    seedSymbolAndRoute();
    ok("release_testing_phase", { phase: "test" });
    const before = get("run", "id=run1").json.verdict;
    const r = ok("release_testing_finish", { summary: "R1 left untested: no test environment" });
    expect(r.status).toBe("idle");
    expect(r.verdict).toBe("Not ready");
    expect(run()).toMatchObject({ status: "idle", summary: "R1 left untested: no test environment" });
    expect(run().now).toBe("Planner finished; its summary is below");
    expect(activity()[0].text).toBe("Finished: R1 left untested: no test environment");
    expect(get("run", "id=run1").json.verdict).toEqual(before);
    ok("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "t", proofs: ["code"] });
    expect(run().status).toBe("testing");
  });

  it("requires a summary", () => {
    expect(refused("release_testing_finish", {})).toMatch(/summary is required/);
  });
});

describe("GET run and GET state", () => {
  it("GET run returns the run, symbols, routes with derived status and proofs, activity and the verdict", () => {
    seedSymbolAndRoute();
    ok("release_testing_plan_test", { route_id: "R1", kind: "api", name: "refund", proofs: ["http", "db"] });
    ok("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: TARGET_SHA, evidence: "200 OK" });
    ok("release_testing_phase", { phase: "test" });
    const r = get("run", "id=run1");
    expect(r.status).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual(["activity", "routes", "run", "session_gone", "symbols", "verdict"]);
    expect(r.json.session_gone).toBe(false);
    expect(r.json.run).toMatchObject({ id: "run1", phase: "test", mapping_done: true, route_ids: ["R1"], last_route_id: "R1" });
    expect(r.json.run.counts).toMatchObject({ routes: 1, proven: 1, symbols: 1, symbols_unacked: 0 });
    expect(r.json.symbols).toEqual([
      expect.objectContaining({ id: "S1", state: "done", route_ids: ["R1"], acknowledged: null }),
    ]);
    expect(r.json.routes).toHaveLength(1);
    expect(r.json.routes[0]).toMatchObject({
      id: "R1",
      key: "POST /orders/:id/refund",
      entry_kind: "http",
      status: "proven",
      proofs: { db: "passed", code: null, grpc: null, http: "passed", browser: null, manual: null },
    });
    expect(r.json.activity[0].text).toMatch(/^Mapping done: 1 routes/);
    expect(r.json.activity).toHaveLength(6);
    expect(r.json.verdict).toEqual({
      ready: true,
      text: "Ready: all 1 routes found are proven",
      reasons: [],
      counts: r.json.run.counts,
    });
  });

  it("GET run skips a listed route whose document is missing", () => {
    seedSymbolAndRoute();
    delete docs["routes/run1:R1"];
    expect(get("run", "id=run1").json.routes).toEqual([]);
  });

  it("GET run of an unknown id is a 400 naming it", () => {
    expect(get("run", "id=zzz")).toEqual({ status: 400, json: { error: "run zzz not found" } });
    expect(get("run", "")).toEqual({ status: 400, json: { error: "id is required" } });
  });

  it("GET state lists runs newest first with counts and verdict, never reading routes", () => {
    docs["runs/run0"] = { ...run(), id: "run0", session_id: "s0", created_at: "2026-12-01T00:00:00.000Z" };
    seedSymbolAndRoute();
    hostCalls.length = 0;
    const s = get("state");
    const collections = hostCalls.map((c) => c.input?.collection).filter(Boolean);
    expect(collections).toEqual(["runs"]);
    expect(s.json.runs.map((r: any) => r.id)).toEqual(["run1", "run0"]);
    expect(s.json.runs[0].counts).toMatchObject({ routes: 1, untested: 1 });
    expect(s.json.runs[0].route_ids).toBeUndefined();
    expect(s.json.runs[0].verdict.text).toBe("Not ready");
  });
});

describe("store document sizes", () => {
  it("a route whose tests would overflow the document is refused before any write", () => {
    seedSymbolAndRoute();
    for (let i = 0; i < LIMITS.tests; i++) {
      ok("release_testing_plan_test", { route_id: "R1", kind: "unit", name: "ü".repeat(300), proofs: ["code"], command: "€".repeat(2000) });
    }
    // 20 tests × (2000 three-byte chars + …) ≈ 132 KB; 12 KB of evidence each pushes it over.
    let lastError = "";
    let failedAt = 0;
    let seqBefore = 0;
    for (let i = 1; i <= LIMITS.tests; i++) {
      seqBefore = run().progress_seq;
      const r = callTool("release_testing_test_result", {
        test_id: `R1.T${i}`,
        state: "passed",
        commit: TARGET_SHA,
        evidence: "€".repeat(4000),
      });
      if (r.error) {
        lastError = r.error;
        failedAt = i;
        break;
      }
    }
    expect(lastError).toMatch(/routes document run1:R1 would be \d+ bytes, over the 250000-byte document limit/);
    expect(run().progress_seq).toBe(seqBefore);
    expect(route("R1").tests[failedAt - 1].state).toBe("planned");
    expect(run().counts.planned).toBe(1);
    expect(utf8Bytes(JSON.stringify(route("R1")))).toBeLessThanOrEqual(DOC_BUDGET_BYTES);
  });

  it("utf8Bytes counts multi-byte characters", () => {
    expect(utf8Bytes("aé€😀")).toBe(1 + 2 + 3 + 4);
  });
});

