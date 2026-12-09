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

// ── step 5: actions in the run view ──────────────────────────────────────────

const actions5 = () => ({
  ...actions(),
  onRunAgain: vi.fn(),
  onMessage: vi.fn(() => Promise.resolve({ ok: true })),
  onAck: vi.fn(() => Promise.resolve({ ok: true })),
  onIssueCard: vi.fn(() => Promise.resolve({ ok: true })),
  loadProjects: vi.fn(() => Promise.resolve([{ id: "p1", name: "Shop", status: "active" }])),
});

const q = <T extends Element = HTMLElement>(root: ParentNode, tid: string) => root.querySelector<T>(`[data-testid="${tid}"]`);
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("run view actions (step 5)", () => {
  it("Paths tab: one lane per route, colored by status, changed steps marked; a lane opens the route", () => {
    const v = createRunView(actions5());
    document.body.replaceChildren(v.el);
    v.update(detail(ALL_STATUSES(), [sym("S1", "done", ["R1", "R2", "R3", "R4", "R5"])]));
    expect(q(v.el, "rt-paths")!.hidden).toBe(true);
    q(v.el, "rt-tab-paths")!.click();
    expect(q(v.el, "rt-paths")!.hidden).toBe(false);
    expect(q(v.el, "rt-routes")!.closest<HTMLElement>(".table-wrap")!.hidden).toBe(true);
    const lanes = Array.from(v.el.querySelectorAll<HTMLElement>('[data-testid="rt-lane"]'));
    expect(lanes.map((l) => l.dataset.r)).toEqual(["R1", "R2", "R3", "R4", "R5"]);
    expect(lanes[0].classList.contains("st-red")).toBe(true);
    expect(lanes[4].classList.contains("st-blue")).toBe(true);
    // entry point, then every hop; the changed one is marked; untested is dashed
    expect(Array.from(lanes[0].querySelectorAll(".node")).map((n) => n.textContent)).toEqual(["HTTP", "handler_R1", "service_R1"]);
    expect(lanes[0].querySelectorAll(".node.chg").length).toBe(1);
    expect(lanes[0].querySelectorAll(".seg.dash").length).toBe(2);
    expect(lanes[3].querySelectorAll(".seg.dash").length).toBe(0);

    lanes[2].click();
    expect(q(v.el, "rt-paths")!.hidden).toBe(true);
    expect(v.ui.selected).toBe("R3");
    expect(q(v.el, "rt-detail-body")!.querySelector("h3")!.textContent).toBe("Route R3");

    // live: a status change rebuilds and flashes only that lane
    const before = v.el.querySelector('[data-testid="rt-lane"][data-r="R1"]');
    const keep = v.el.querySelector('[data-testid="rt-lane"][data-r="R2"]');
    const next = ALL_STATUSES();
    next[0] = route("R1", [test("R1.T1", "planned", ["code"])]);
    v.update(detail(next, [sym("S1", "done", ["R1", "R2", "R3", "R4", "R5"])]));
    const after = v.el.querySelector<HTMLElement>('[data-testid="rt-lane"][data-r="R1"]')!;
    expect(after).not.toBe(before);
    expect(after.classList.contains("st-orange")).toBe(true);
    expect(after.classList.contains("flash")).toBe(true);
    expect(v.el.querySelector('[data-testid="rt-lane"][data-r="R2"]')).toBe(keep);
  });

  it("Follow is off by default; on, it selects the route the planner changed last; a pick turns it off", () => {
    const v = createRunView(actions5());
    document.body.replaceChildren(v.el);
    const routes = ALL_STATUSES();
    v.update(detail(routes, [], { last_route_id: "R4" }));
    expect(q(v.el, "rt-follow")!.getAttribute("aria-checked")).toBe("false");
    expect(v.ui.selected).toBe("R1");
    v.update(detail(routes, [], { last_route_id: "R5" }));
    expect(v.ui.selected).toBe("R1"); // off: never moves by itself

    q(v.el, "rt-follow")!.click();
    expect(q(v.el, "rt-follow")!.getAttribute("aria-checked")).toBe("true");
    expect(v.ui.selected).toBe("R5");
    v.update(detail(routes, [], { last_route_id: "R2" }));
    expect(v.ui.selected).toBe("R2");
    expect(row(v.el, "R2").classList.contains("sel")).toBe(true);

    row(v.el, "R4").click();
    expect(v.ui.selected).toBe("R4");
    expect(q(v.el, "rt-follow")!.getAttribute("aria-checked")).toBe("false");
    v.update(detail(routes, [], { last_route_id: "R3" }));
    expect(v.ui.selected).toBe("R4");
  });

  it("asks the planner for a test, retests, and states why both are off", async () => {
    const acts = actions5();
    const v = createRunView(acts);
    document.body.replaceChildren(v.el);
    v.update(detail(ALL_STATUSES(), []));
    v.select("R1");
    const ask = q<HTMLButtonElement>(v.el, "rt-ask-test")!;
    expect(ask.disabled).toBe(false);
    ask.click();
    await flush();
    expect(acts.onMessage).toHaveBeenCalledWith("run1", expect.stringMatching(/^Route R1 "Route R1" \(HTTP\) has no test yet/));
    expect(q(v.el, "rt-sent")!.textContent).toMatch(/^Asked the planner for a test at /);

    v.select("R5");
    expect(q(v.el, "rt-ask-test")).toBeNull();
    q<HTMLButtonElement>(v.el, "rt-retest")!.click();
    await flush();
    expect(acts.onMessage).toHaveBeenLastCalledWith("run1", expect.stringMatching(/^Retest route R5 /));

    // planned-only route: neither action
    v.select("R2");
    expect(q(v.el, "rt-ask-test")).toBeNull();
    expect(q(v.el, "rt-retest")).toBeNull();

    // cancelled run: disabled with the reason
    v.update(detail(ALL_STATUSES(), [], { status: "cancelled" }));
    v.select("R4");
    expect(q<HTMLButtonElement>(v.el, "rt-retest")!.disabled).toBe(true);
    expect(q(v.el, "rt-planner-why")!.textContent).toMatch(/cancelled/);
    // session gone on a live run's page answer
    v.update({ ...detail(ALL_STATUSES(), [], { status: "idle" }), session_gone: true });
    expect(q<HTMLButtonElement>(v.el, "rt-retest")!.disabled).toBe(true);
    expect(q(v.el, "rt-planner-why")!.textContent).toMatch(/session no longer exists/);
  });

  it("shows a server error beside the button that failed", async () => {
    const acts = actions5();
    acts.onMessage = vi.fn(() => Promise.reject(new Error("run run1 is cancelled; start a new run instead")));
    const v = createRunView(acts);
    document.body.replaceChildren(v.el);
    v.update(detail(ALL_STATUSES(), []));
    v.select("R1");
    q<HTMLButtonElement>(v.el, "rt-ask-test")!.click();
    await flush();
    expect(q(v.el, "rt-action-error")!.textContent).toBe("run run1 is cancelled; start a new run instead");
  });

  it("Create card opens a project picker, then shows the card and no second button", async () => {
    const acts = actions5();
    const v = createRunView(acts);
    document.body.replaceChildren(v.el);
    v.update(detail(ALL_STATUSES(), []));
    v.select("R5");
    q<HTMLButtonElement>(v.el, "rt-create-card")!.click();
    const dlg = q(document.body, "rt-card-dialog")!;
    expect(dlg.getAttribute("role")).toBe("dialog");
    await flush();
    // one project: picked already; no stray text from absent parts
    expect(q(document.body, "rt-card-dialog")!.textContent).not.toMatch(/null|undefined/);
    const create = q<HTMLButtonElement>(document.body, "rt-card-create")!;
    expect(create.disabled).toBe(false);
    create.click();
    await flush();
    expect(acts.onIssueCard).toHaveBeenCalledWith("run1", "R5", "p1");
    expect(q(document.body, "rt-card-dialog")).toBeNull();

    // the refetch brings the card: link shown, button gone
    const routes = ALL_STATUSES().map(routeView) as any[];
    routes[4].issue_card = { route_id: "R5", summary: "Duplicate ledger row", card_id: "c1", project_id: "p1", project_name: "Shop", title: "Duplicate ledger row", at: "x" };
    const d = detail(ALL_STATUSES(), []);
    v.update({ ...d, routes });
    expect(q(v.el, "rt-create-card")).toBeNull();
    expect(q(v.el, "rt-card-made")!.textContent).toMatch(/Card created in Shop: Duplicate ledger row/);
    expect(q(v.el, "rt-card-link")!.textContent).toMatch(/^http.*\/projects\/p1\?card=c1$/);
    expect(q(v.el, "rt-card-title")!.textContent).toBe("Duplicate ledger row");
  });

  it("accepts a symbol with no route with a reason; the field is the only free text", async () => {
    const acts = actions5();
    const v = createRunView(acts);
    document.body.replaceChildren(v.el);
    v.update(detail([route("R1", [])], [sym("S1", "done", ["R1"]), sym("S2", "done")]));
    expect(v.el.querySelectorAll('[data-testid="rt-accept"]').length).toBe(1);
    q<HTMLButtonElement>(v.el, "rt-accept")!.click();
    const input = q<HTMLInputElement>(v.el, "rt-accept-reason")!;
    const submit = q<HTMLButtonElement>(v.el, "rt-accept-submit")!;
    expect(submit.disabled).toBe(true);
    input.value = "config read only at boot";
    input.dispatchEvent(new Event("input"));
    expect(submit.disabled).toBe(false);
    // a refetch while typing keeps the form and the text
    v.update(detail([route("R1", [])], [sym("S1", "done", ["R1"]), sym("S2", "done")]));
    expect(q<HTMLInputElement>(v.el, "rt-accept-reason")).toBe(input);
    q<HTMLFormElement>(v.el, "rt-accept-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(acts.onAck).toHaveBeenCalledWith("run1", "S2", "config read only at boot");
    expect(q(v.el, "rt-accept-form")).toBeNull();
    const accepted = { ...sym("S2", "done"), acknowledged: { reason: "config read only at boot", at: "x" } };
    v.update(detail([route("R1", [])], [sym("S1", "done", ["R1"]), accepted]));
    expect(q(v.el, "rt-accepted")!.textContent).toBe("no route · accepted: config read only at boot");
    expect(q(v.el, "rt-accept")).toBeNull();
    expect(q(v.el, "rt-symsum")!.textContent).toBe("2 of 2 symbols traced · 1 route · 1 with no route (all accepted)");
  });

  it("Cancel and Delete ask once more; Run again hands over the run", () => {
    const acts = actions5();
    const v = createRunView(acts);
    document.body.replaceChildren(v.el);
    v.update(detail([route("R1", [])], []));
    const cancel = q<HTMLButtonElement>(v.el, "rt-cancel")!;
    cancel.click();
    expect(acts.onCancel).not.toHaveBeenCalled();
    expect(cancel.textContent).toBe("Click again to cancel");
    cancel.click();
    expect(acts.onCancel).toHaveBeenCalledWith("run1");
    q<HTMLButtonElement>(v.el, "rt-run-again")!.click();
    expect(acts.onRunAgain).toHaveBeenCalledWith(expect.objectContaining({ id: "run1" }));

    v.update(detail([route("R1", [])], [], { status: "idle" }));
    expect(q(v.el, "rt-cancel")).toBeNull();
    const del = q<HTMLButtonElement>(v.el, "rt-delete")!;
    del.click();
    expect(acts.onDelete).not.toHaveBeenCalled();
    del.click();
    expect(acts.onDelete).toHaveBeenCalledWith("run1");
  });
});

describe("New Run form filled by Run again", () => {
  it("starts from the run's choices and prints no stray null in commits mode", async () => {
    // @ts-expect-error plain JS page module
    const { createForm } = await import("../page/form.js");
    const api = vi.fn(() => new Promise(() => {}));
    const f = createForm({
      api,
      P: "/p",
      getState: () => ({ folders: [{ id: "f1", name: "shop", path: "/w/shop" }], models: [{ id: "claude:opus", provider: "claude", account_id: null }] }),
      prefill: {
        folder_id: "f1",
        repo_path: "/w/shop",
        worktree_path: "/w/shop",
        mode: "commits",
        target_branch: null,
        base: "a".repeat(40),
        target: "b".repeat(40),
        model: "claude:opus",
      },
      onStarted: vi.fn(),
      onCancel: vi.fn(),
    });
    expect(f.values).toMatchObject({ folder_id: "f1", mode: "commits", base: "a".repeat(40), target: "b".repeat(40), model: "claude:opus" });
    expect(api).toHaveBeenCalledWith("GET", "/p/options?folder_id=f1&repo=%2Fw%2Fshop&worktree=%2Fw%2Fshop");
    expect(f.el.textContent).toContain("Filled in with the choices of the run you started from.");
    expect(f.el.textContent).not.toMatch(/null/);
  });

describe("New Run form defaults", () => {
  it("starts in commits mode when the repository has only the default branch", async () => {
    // @ts-expect-error plain JS page module
    const { createForm } = await import("../page/form.js");
    const commits = ["c3", "c2", "c1"].map((s) => ({ sha: s.repeat(20), short: s, subject: s, date: "2026-12-09" }));
    const api = vi.fn(async () => ({
      folder: { id: "f1", name: "shop", path: "/w/shop" },
      repos: [{ path: "/w/shop", name: "." }],
      repo: "/w/shop",
      default_branch: "main",
      worktrees: [{ path: "/w/shop", branch: "main", head: commits[0].sha, main: true }],
      worktree: "/w/shop",
      branches: [{ name: "main", sha: commits[0].sha, default: true }],
      ref: "main",
      commits,
      base_commits: commits,
    }));
    const f = createForm({
      api,
      P: "/p",
      getState: () => ({ folders: [{ id: "f1", name: "shop", path: "/w/shop" }], models: [{ id: "claude:opus", provider: "claude", account_id: null }] }),
      onStarted: vi.fn(),
      onCancel: vi.fn(),
    });
    await flush();
    expect(f.values).toMatchObject({ mode: "commits", base: commits[1].sha, target: commits[0].sha });
  });
});
});
