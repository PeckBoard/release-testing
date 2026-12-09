import { describe, expect, it } from "vitest";
import {
  PROOF_ORDER,
  proofStates,
  routeStatus,
  shiftCount,
  statusCounts,
  verdict,
} from "../src/status";
import { type ChangedSymbol, type ProofKind, type Test, type TestState, emptyCounts } from "../src/types";

function t(state: TestState, proofs: ProofKind[] = ["code"], id = "R1.T1"): Test {
  return { id, kind: "unit", name: id, command: null, proofs, state, evidence: "", commit: null, finished_at: null };
}

function sym(id: string, state: ChangedSymbol["state"], routeIds: string[], acked = false): ChangedSymbol {
  return {
    id,
    name: id,
    file: "f.rs",
    line: null,
    side: "both",
    state,
    route_ids: routeIds,
    acknowledged: acked ? { reason: "config only", at: "2026-12-09T00:00:00Z" } : null,
  };
}

describe("route status (Status Rules table)", () => {
  it("untested (red): no tests", () => {
    expect(routeStatus({ tests: [] })).toBe("untested");
  });

  it("planned (orange): has tests, none running, not all passed, none failed", () => {
    expect(routeStatus({ tests: [t("planned")] })).toBe("planned");
    expect(routeStatus({ tests: [t("planned"), t("passed")] })).toBe("planned");
  });

  it("running (orange, spinner): any test running", () => {
    expect(routeStatus({ tests: [t("running")] })).toBe("running");
    expect(routeStatus({ tests: [t("passed"), t("running"), t("planned")] })).toBe("running");
  });

  it("proven (green): at least one test and all passed", () => {
    expect(routeStatus({ tests: [t("passed")] })).toBe("proven");
    expect(routeStatus({ tests: [t("passed"), t("passed")] })).toBe("proven");
  });

  it("issue (blue): any test failed, even beside running or passed tests", () => {
    expect(routeStatus({ tests: [t("failed")] })).toBe("issue");
    expect(routeStatus({ tests: [t("passed"), t("failed")] })).toBe("issue");
    expect(routeStatus({ tests: [t("running"), t("failed")] })).toBe("issue");
  });
});

describe("proof icon states", () => {
  it("orders failed, running, planned, passed (worst first)", () => {
    expect(PROOF_ORDER).toEqual(["failed", "running", "planned", "passed"]);
  });

  it("takes the worst state among the tests that list the proof", () => {
    const tests = [
      t("passed", ["http", "db"], "R1.T1"),
      t("planned", ["http"], "R1.T2"),
      t("running", ["db", "code"], "R1.T3"),
      t("failed", ["code"], "R1.T4"),
      t("passed", ["browser"], "R1.T5"),
    ];
    expect(proofStates({ tests })).toEqual({
      db: "running", // passed + running → running
      code: "failed", // running + failed → failed
      grpc: null, // no test lists it
      http: "planned", // passed + planned → planned
      browser: "passed",
      manual: null,
    });
  });

  it("every pairing follows the order", () => {
    const states: TestState[] = ["passed", "planned", "running", "failed"];
    for (const a of states) {
      for (const b of states) {
        const worst = PROOF_ORDER.find((s) => s === a || s === b);
        expect(proofStates({ tests: [t(a, ["grpc"]), t(b, ["grpc"])] }).grpc).toBe(worst);
      }
    }
  });
});

describe("counts", () => {
  it("counts routes per status and symbols per state", () => {
    const c = statusCounts(
      [{ tests: [] }, { tests: [t("passed")] }, { tests: [t("failed")] }, { tests: [t("running")] }, { tests: [t("planned")] }],
      [sym("S1", "done", ["R1"]), sym("S2", "done", []), sym("S3", "done", [], true), sym("S4", "queued", []), sym("S5", "tracing", [])],
    );
    expect(c).toEqual({
      routes: 5,
      untested: 1,
      planned: 1,
      running: 1,
      proven: 1,
      issue: 1,
      symbols: 5,
      symbols_pending: 2,
      symbols_unmapped: 2,
      symbols_unacked: 1,
    });
  });

  it("shiftCount moves a route between buckets", () => {
    const c = emptyCounts();
    shiftCount(c, null, "untested");
    expect(c.routes).toBe(1);
    expect(c.untested).toBe(1);
    shiftCount(c, "untested", "planned");
    expect(c).toMatchObject({ routes: 1, untested: 0, planned: 1 });
  });
});

describe("verdict", () => {
  const proven = { tests: [t("passed")] };

  it("Ready when mapped, symbols exist, every route proven, no unaccepted symbol", () => {
    const c = statusCounts([proven, proven], [sym("S1", "done", ["R1", "R2"])]);
    const v = verdict({ mapping_done: true }, c);
    expect(v.ready).toBe(true);
    expect(v.text).toBe("Ready: all 2 routes found are proven");
    expect(v.reasons).toEqual([]);
  });

  it("Not ready while mapping is not finished", () => {
    const c = statusCounts([proven], [sym("S1", "done", ["R1"])]);
    const v = verdict({ mapping_done: false }, c);
    expect(v.ready).toBe(false);
    expect(v.text).toBe("Not ready");
    expect(v.reasons).toContain("mapping is not finished");
  });

  it("Not ready with no symbols", () => {
    const v = verdict({ mapping_done: true }, statusCounts([], []));
    expect(v.ready).toBe(false);
    expect(v.reasons).toContain("no changed symbols reported");
  });

  it("Not ready while any route is not proven", () => {
    for (const route of [{ tests: [] }, { tests: [t("planned")] }, { tests: [t("running")] }, { tests: [t("failed")] }]) {
      const v = verdict({ mapping_done: true }, statusCounts([proven, route], [sym("S1", "done", ["R1", "R2"])]));
      expect(v.ready).toBe(false);
      expect(v.reasons).toContain("1 of 2 routes are not proven");
    }
  });

  it("an unacknowledged symbol with no route blocks Ready; accepting it unblocks", () => {
    const blocked = verdict({ mapping_done: true }, statusCounts([proven], [sym("S1", "done", ["R1"]), sym("S2", "done", [])]));
    expect(blocked.ready).toBe(false);
    expect(blocked.reasons).toEqual(["1 changed symbol has no route and is not accepted"]);
    const accepted = verdict(
      { mapping_done: true },
      statusCounts([proven], [sym("S1", "done", ["R1"]), sym("S2", "done", [], true)]),
    );
    expect(accepted.ready).toBe(true);
  });

  it("symbols still pending block Ready", () => {
    const v = verdict({ mapping_done: true }, statusCounts([proven], [sym("S1", "done", ["R1"]), sym("S2", "tracing", [])]));
    expect(v.ready).toBe(false);
    expect(v.reasons).toContain("1 symbol is not traced yet");
  });
});
