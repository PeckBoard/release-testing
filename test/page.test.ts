// @vitest-environment happy-dom
//
// Page tests (PLAN.md step 4): the pure helpers, the run view rendered in
// every route status, and a redraw that keeps the user's selection while only
// changed rows flash.

import { describe, expect, it, vi } from "vitest";
import { routeView, statusCounts, verdict } from "../src/status";
import { emptyCounts, type ChangedSymbol, type Route, type Run, type Test } from "../src/types";
import { makeRun } from "./seed";
// @ts-expect-error plain JS page module
import { createRunView, runsList } from "../page/view.js";
import {
  compareLabel,
  createThrottle,
  filterItems,
  headline,
  keepSelection,
  phaseSteps,
  proofTitle,
  startBlockReason,
  symbolSummary,
  targetTitle,
  // @ts-expect-error plain JS page module
} from "../page/util.js";

const TARGET = "2222222222222222222222222222222222222222";

function test(id: string, state: Test["state"], proofs: Test["proofs"]): Test {
  const done = state === "passed" || state === "failed";
  return {
    id,
    kind: "integration",
    name: "test " + id,
    command: "cargo test " + id,
    proofs,
    state,
    evidence: state === "passed" ? "ok: 1 passed" : "",
    commit: done ? TARGET : null,
    finished_at: done ? "2026-12-09T10:05:00.000Z" : null,
  };
}

function route(id: string, tests: Test[], extra: Partial<Route> = {}): Route {
  return {
    id,
    key: "key " + id,
    entry_kind: "http",
    title: "Route " + id,
    hops: [
      { name: "handler_" + id, file: "src/routes.rs", line: 3, changed: false },
      { name: "service_" + id, file: "src/service.rs", line: 9, changed: true },
    ],
    tests,
    issue: null,
    ...extra,
  };
}

function sym(id: string, state: ChangedSymbol["state"], routeIds: string[] = []): ChangedSymbol {
  return { id, name: "fn_" + id, file: "src/x.rs", line: 1, side: "both", state, route_ids: routeIds, acknowledged: null };
}

function detail(routes: Route[], symbols: ChangedSymbol[], runOver: Partial<Run> = {}) {
  const counts = statusCounts(routes, symbols);
  const run = makeRun({ status: "testing", phase: "test", mapping_done: true, ...runOver, counts });
  return {
    run,
    symbols,
    routes: routes.map(routeView),
    activity: [{ at: "2026-12-09T10:01:00.000Z", text: "Mapped", status: "change" }],
    verdict: verdict(run, counts),
  };
}

const actions = () => ({ onBack: vi.fn(), onOpenSession: vi.fn(), onCancel: vi.fn(), onDelete: vi.fn() });

function rowsOf(el: HTMLElement): HTMLTableRowElement[] {
  return Array.from(el.querySelectorAll<HTMLTableRowElement>("tr.row"));
}
function row(el: HTMLElement, id: string): HTMLTableRowElement {
  const r = el.querySelector<HTMLTableRowElement>(`tr.row[data-r="${id}"]`);
  if (!r) throw new Error("no row " + id);
  return r;
}

const ALL_STATUSES = () => [
  route("R1", []),
  route("R2", [test("R2.T1", "planned", ["http"])]),
  route("R3", [test("R3.T1", "running", ["db", "code"])]),
  route("R4", [test("R4.T1", "passed", ["http", "db"]), test("R4.T2", "passed", ["browser"])]),
  route("R5", [test("R5.T1", "failed", ["grpc", "manual"])], {
    issue: { summary: "Duplicate ledger row", detail: "second call writes twice", file: "src/ledger.rs", line: 142 },
  }),
];

describe("run view", () => {
  it("renders a route in each status with label, stripe color and proof icons", () => {
    const v = createRunView(actions());
    document.body.replaceChildren(v.el);
    v.update(detail(ALL_STATUSES(), [sym("S1", "done", ["R1", "R2", "R3", "R4", "R5"])]));

    const expectRow = (id: string, status: string, label: string, stripe: string) => {
      const r = row(v.el, id);
      expect(r.dataset.status).toBe(status);
      expect(r.classList.contains("st-" + stripe)).toBe(true);
      expect(r.querySelector("td.st")!.textContent).toBe(label);
    };
    expectRow("R1", "untested", "No test", "red");
    expectRow("R2", "planned", "Test planned", "orange");
    expectRow("R3", "running", "Running", "orange");
    expectRow("R4", "proven", "Proven", "green");
    expectRow("R5", "issue", "Issue found", "blue");

    // running shows a spinner beside its label
    expect(row(v.el, "R3").querySelector("td.st .spin")).not.toBeNull();
    // one fixed cell per proof kind; icons carry a title naming kind + state
    expect(row(v.el, "R1").querySelectorAll("td.pk").length).toBe(6);
    expect(row(v.el, "R1").querySelectorAll("td.pk .ic").length).toBe(0);
    const r4 = Array.from(row(v.el, "R4").querySelectorAll<HTMLElement>("td.pk .ic")).map((i) => i.title);
    expect(r4).toEqual(["DB: passed", "HTTP: passed", "Browser: passed"]);
    const r5 = row(v.el, "R5").querySelector<HTMLElement>('td.pk .ic[data-kind="grpc"]')!;
    expect(r5.classList.contains("p-failed")).toBe(true);
    expect(r5.getAttribute("aria-label")).toBe("gRPC: failed");

    // headline and filter counts follow the run
    expect(v.el.querySelector('[data-testid="rt-headline"]')!.textContent).toBe("Not ready · 1 of 5 routes proven");
    expect(v.el.querySelector('[data-testid="rt-filter-planned"]')!.textContent).toBe("2 Test planned");
    expect(v.el.querySelector('[data-testid="rt-filter-issue"]')!.textContent).toBe("1 Issue found");

    // the issue shows in the side panel when that route is selected
    v.select("R5");
    const panel = v.el.querySelector('[data-testid="rt-detail"]')!;
    expect(panel.querySelector('[data-testid="rt-detail-issue"]')!.textContent).toContain("Duplicate ledger row");
    expect(panel.querySelector('[data-testid="rt-detail-status"]')!.textContent).toBe("Issue found");
    expect(panel.querySelectorAll(".step.changed").length).toBe(1);
    // optional parts left out never render as text (e.g. "null")
    expect(v.el.textContent).not.toMatch(/null|undefined/);

    // a stopped run offers Delete, which asks for a second click first
    const onDelete = vi.fn();
    const s = createRunView({ ...actions(), onDelete });
    document.body.replaceChildren(s.el);
    s.update(detail([], [], { status: "cancelled", session_id: null }));
    expect(s.el.querySelector('[data-testid="rt-open-session"]')).toBeNull();
    expect(s.el.querySelector(".live")!.textContent).not.toContain("null");
    const del = s.el.querySelector<HTMLButtonElement>('[data-testid="rt-delete"]')!;
    del.click();
    expect(onDelete).not.toHaveBeenCalled();
    expect(del.textContent).toBe("Click again to delete");
    del.click();
    expect(onDelete).toHaveBeenCalledWith("run1");
  });

  it("says Mapping while mapping, shows tracing symbols, and folds the symbols when mapping ends", () => {
    const v = createRunView(actions());
    document.body.replaceChildren(v.el);
    v.update(detail([route("R1", [])], [sym("S1", "done", ["R1"]), sym("S2", "tracing"), sym("S3", "queued")], {
      status: "mapping",
      phase: "trace",
      mapping_done: false,
    }));
    expect(v.el.querySelector('[data-testid="rt-headline"]')!.textContent).toBe("Mapping · 1 route found so far");
    const box = v.el.querySelector<HTMLDetailsElement>('[data-testid="rt-symbols"]')!;
    expect(box.open).toBe(true);
    const states = Array.from(v.el.querySelectorAll<HTMLElement>('[data-testid="rt-symbol"]')).map((s) => s.dataset.state);
    expect(states).toEqual(["mapped", "tracing", "queued"]);
    expect(v.el.querySelector('[data-s="S2"] .spin')).not.toBeNull();
    const phases = Array.from(v.el.querySelectorAll<HTMLElement>("[data-phase]")).map((p) => p.dataset.state);
    expect(phases).toEqual(["done", "on", "pending"]);
    expect(v.el.querySelector('[data-testid="rt-live-word"]')!.textContent).toBe("Live");

    v.update(detail([route("R1", [])], [sym("S1", "done", ["R1"]), sym("S2", "done", ["R1"]), sym("S3", "done")]));
    expect(box.open).toBe(false);
    expect(v.el.querySelector('[data-testid="rt-symsum"]')!.textContent).toBe(
      "3 of 3 symbols traced · 1 route · 1 with no route",
    );
    expect(v.el.querySelector('[data-testid="rt-headline"]')!.textContent).toBe("Not ready · 0 of 1 routes proven");
  });

  it("redraws in place: keeps the selection, reuses unchanged rows, flashes only what changed", () => {
    const v = createRunView(actions());
    document.body.replaceChildren(v.el);
    const routes = [route("R1", []), route("R2", [test("R2.T1", "planned", ["http"])])];
    v.update(detail(routes, [sym("S1", "done", ["R1", "R2"])]));
    expect(v.ui.selected).toBe("R1"); // first route when nothing chosen
    v.select("R2");
    const r2Before = row(v.el, "R2");
    const r1Before = row(v.el, "R1");
    const cancelBefore = v.el.querySelector('[data-testid="rt-cancel"]');
    expect(cancelBefore).not.toBeNull();
    expect(rowsOf(v.el).some((r) => r.classList.contains("flash"))).toBe(false);

    // R1 gets a running test, R3 appears; R2 is untouched.
    const next = [
      route("R1", [test("R1.T1", "running", ["code"])]),
      route("R2", [test("R2.T1", "planned", ["http"])]),
      route("R3", []),
    ];
    v.update(detail(next, [sym("S1", "done", ["R1", "R2", "R3"])]));

    expect(v.ui.selected).toBe("R2");
    expect(v.el.querySelector('[data-testid="rt-cancel"]')).toBe(cancelBefore); // buttons kept
    expect(row(v.el, "R2")).toBe(r2Before); // same element, not rebuilt
    expect(row(v.el, "R2").classList.contains("sel")).toBe(true);
    expect(row(v.el, "R2").classList.contains("flash")).toBe(false);
    expect(row(v.el, "R1")).not.toBe(r1Before);
    expect(row(v.el, "R1").classList.contains("flash")).toBe(true);
    expect(row(v.el, "R3").classList.contains("flash")).toBe(true);
    expect(rowsOf(v.el).map((r) => r.dataset.r)).toEqual(["R1", "R2", "R3"]);
    expect(v.el.querySelector('[data-testid="rt-detail"] h3')!.textContent).toBe("Route R2");

    // a planned → passed change on the selected route redraws its panel
    v.update(
      detail(
        [next[0], route("R2", [test("R2.T1", "passed", ["http"])]), next[2]],
        [sym("S1", "done", ["R1", "R2", "R3"])],
      ),
    );
    expect(v.ui.selected).toBe("R2");
    expect(row(v.el, "R2").dataset.status).toBe("proven");
    expect(row(v.el, "R2").classList.contains("st-green")).toBe(true);
    expect(v.el.querySelector('[data-testid="rt-detail-status"]')!.textContent).toBe("Proven");
    expect(v.el.querySelector('[data-testid="rt-test-state"]')!.textContent).toBe("passed");
  });

  it("filters rows by status bucket from the counts", () => {
    const v = createRunView(actions());
    document.body.replaceChildren(v.el);
    v.update(detail(ALL_STATUSES(), [sym("S1", "done", ["R1"])]));
    (v.el.querySelector('[data-testid="rt-filter-planned"]') as HTMLButtonElement).click();
    const visible = rowsOf(v.el).filter((r) => !r.hidden).map((r) => r.dataset.r);
    expect(visible).toEqual(["R1", "R4", "R5"]); // planned and running hidden
    // a redraw keeps the filter
    v.update(detail(ALL_STATUSES(), [sym("S1", "done", ["R1"])]));
    expect(rowsOf(v.el).filter((r) => !r.hidden).map((r) => r.dataset.r)).toEqual(["R1", "R4", "R5"]);
  });

  it("reads Ready only from the verdict, and names failure with the worktree note", () => {
    const v = createRunView(actions());
    document.body.replaceChildren(v.el);
    v.update(detail([route("R1", [test("R1.T1", "passed", ["http"])])], [sym("S1", "done", ["R1"])], { status: "idle", summary: "All done." }));
    expect(v.el.querySelector('[data-testid="rt-headline"]')!.textContent).toBe("Ready · all 1 route found are proven");
    expect(v.el.querySelector('[data-testid="rt-live-word"]')!.textContent).toBe("Idle");

    const f = createRunView(actions());
    f.update(detail([], [], { status: "failed", error: "planner stopped twice", mapping_done: false, phase: "diff" }));
    expect(f.el.querySelector('[data-testid="rt-run-error"]')!.textContent).toContain("planner stopped twice");
    expect(f.el.textContent).toContain("/repo/release-testing-worktrees/run1");
    expect(f.el.querySelector('[data-testid="rt-headline"]')!.textContent).toBe("Not ready · 0 of 0 routes proven");
  });
});

describe("runs list", () => {
  it("lists runs newest first with status and proven count, or an empty state", () => {
    const counts = { ...emptyCounts(), routes: 3, proven: 1 };
    const older = { ...makeRun({ id: "a", target_ref: "old", created_at: "2026-12-08T10:00:00Z", status: "idle", counts }), verdict: { ready: false } };
    const newer = { ...makeRun({ id: "b", target_ref: "new", created_at: "2026-12-09T10:00:00Z", status: "testing", counts }), verdict: { ready: false } };
    const open = vi.fn();
    const el = runsList([older, newer], Date.parse("2026-12-09T10:10:00Z"), open, vi.fn());
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="rt-run-row"]'));
    expect(rows.map((r) => r.dataset.run)).toEqual(["b", "a"]);
    expect(rows[0].textContent).toContain("1 of 3 routes proven");
    expect(rows[0].querySelector('[data-testid="rt-run-status"]')!.textContent).toBe("Testing");
    expect(rows[1].querySelector('[data-testid="rt-run-status"]')!.textContent).toBe("Not ready");
    rows[1].click();
    expect(open).toHaveBeenCalledWith("a");
    expect(runsList([], 0, open, vi.fn()).getAttribute("data-testid")).toBe("rt-empty");
  });
});

describe("page helpers", () => {
  it("headline wording", () => {
    const c = { ...emptyCounts(), routes: 3, proven: 1 };
    expect(headline({ status: "mapping", mapping_done: false }, null, 2)).toMatchObject({ word: "Mapping", detail: "2 routes found so far" });
    expect(headline({ status: "testing", mapping_done: true }, { ready: false, counts: c }, 3).detail).toBe("1 of 3 routes proven");
    expect(headline({ status: "idle", mapping_done: true }, { ready: true, counts: c }, 3)).toMatchObject({ word: "Ready", tone: "green" });
  });

  it("phase steps tick finished phases", () => {
    expect(phaseSteps({ phase: "test", status: "testing" }).map((p: { state: string }) => p.state)).toEqual(["done", "done", "on"]);
    expect(phaseSteps({ phase: "test", status: "idle", summary: "x" }).map((p: { state: string }) => p.state)).toEqual(["done", "done", "done"]);
  });

  it("keeps a valid selection, else the first route", () => {
    expect(keepSelection("R2", [{ id: "R1" }, { id: "R2" }])).toBe("R2");
    expect(keepSelection("R9", [{ id: "R1" }])).toBe("R1");
    expect(keepSelection(null, [])).toBeNull();
  });

  it("labels proof icons and summarises symbols", () => {
    expect(proofTitle("grpc", "running")).toBe("gRPC: running");
    expect(symbolSummary([sym("S1", "done", ["R1"]), sym("S2", "queued")], 1)).toBe("1 of 2 symbols traced · 1 route");
  });

  it("explains a disabled Start", () => {
    const opts = {
      repos: [{ path: "/r", name: "." }],
      default_branch: "main",
      base_commits: [{ sha: "c3" }, { sha: "c2" }, { sha: "c1" }],
    };
    const form = { folder_id: "f", repo_path: "/r", worktree_path: "/r", mode: "commits", base: "c1", target: "c3", model: "m" };
    expect(startBlockReason({ ...form, folder_id: null }, null, false)).toBe("Pick a folder.");
    expect(startBlockReason(form, { ...opts, repos: [] }, false)).toBe("This folder holds no git repository.");
    expect(startBlockReason({ ...form, base: "c3", target: "c1" }, opts, false)).toBe("The base must be older than the target.");
    expect(startBlockReason({ ...form, model: null }, opts, false)).toBe("Pick a planner model.");
    expect(startBlockReason({ ...form, mode: "branch", target_branch: null }, opts, false)).toBe("Pick the branch to test.");
    expect(startBlockReason(form, opts, false)).toBeNull();
  });

  it("searches dropdown items by every token, the whole phrase in the label first", () => {
    const items = [
      { value: "6d37d55", label: "main @ 6d37d55 — commit 2" },
      { value: "270aa3f", label: "main @ 270aa3f — commit 3" },
    ];
    expect(filterItems(items, "commit 3").map((i: { value: string }) => i.value)).toEqual(["270aa3f", "6d37d55"]);
    expect(filterItems(items, "270a").map((i: { value: string }) => i.value)).toEqual(["270aa3f"]);
    expect(filterItems(items, "")).toHaveLength(2);
  });

  it("labels compares whether refs are branch names or '<branch> @ <sha>'", () => {
    const base = "1111111aaaa", target = "2222222bbbb";
    expect(compareLabel({ base_ref: "main", base_sha: base, target_ref: "feature/x", target_sha: target })).toBe(
      "main 1111111 → feature/x 2222222",
    );
    const r = { base_ref: "main @ 1111111", base_sha: base, target_ref: "main @ 2222222", target_sha: target };
    expect(compareLabel(r)).toBe("main @ 1111111 → main @ 2222222");
    expect(targetTitle(r)).toBe("main");
  });

  it("throttles refetches to one per 300 ms with a final call after the burst", async () => {
    let now = 0;
    const queue: { at: number; fn: () => void }[] = [];
    const timers = {
      now: () => now,
      setTimeout: (fn: () => void, ms: number) => {
        const t = { at: now + ms, fn };
        queue.push(t);
        return t;
      },
      clearTimeout: (t: unknown) => {
        const i = queue.indexOf(t as never);
        if (i >= 0) queue.splice(i, 1);
      },
    };
    const calls: number[] = [];
    const th = createThrottle(() => {
      calls.push(now);
    }, 300, timers);
    const advance = async (to: number) => {
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const t = queue[0];
        if (!t || t.at > to) break;
        queue.shift();
        now = t.at;
        t.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = to;
    };
    th.trigger(); // first event: immediately
    await advance(0);
    for (const at of [50, 100, 200, 250]) {
      await advance(at);
      th.trigger();
    }
    await advance(1000);
    expect(calls).toEqual([0, 300]); // burst folded into one trailing call
    await advance(1200);
    th.trigger();
    await advance(1300);
    expect(calls).toEqual([0, 300, 1200]);
  });
});
