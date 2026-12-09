// Live check of the any-session MCP tools through core's `/mcp`, against a
// scratch Peckboard started by scratch-peckboard.mjs. Run from the Peckboard
// checkout root while the scratch server is up:
//
//   node peck-plugins/release-testing/scripts/mcp-smoke.mjs [tmp-rt-scratch/info.json] [--status-only]
//
// It creates an ordinary session (mock:block, so its turn stays open and its
// MCP token exists), picks inputs with release_testing_options, starts a run
// with release_testing_start (planner model mock:block), drives the planner
// tools with the planner session's own MCP token, then calls every read and
// management tool and compares the answers with `GET run` (the page's data).
// `--status-only` checks only that the tools are listed and that
// release_testing_status / release_testing_list answer (for a registry
// install). Prints one line per check and exits non-zero on a failure.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const statusOnly = args.includes("--status-only");
const infoPath = args.find((a) => !a.startsWith("--")) || "tmp-rt-scratch/info.json";
const info = JSON.parse(fs.readFileSync(infoPath, "utf8"));
const API = "/api/plugin-ui/release-testing";

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && detail ? ` :: ${detail}` : ""}`);
  if (!cond) failures++;
}
/// Deep equality ignoring key order (core re-serializes tool results with
/// sorted keys).
const canon = (v) =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
      : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

async function api(method, p, body) {
  const r = await fetch(info.base + p, {
    method,
    headers: { "content-type": "application/json", authorization: "Bearer " + info.token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}

let rpc = 0;
async function mcpRaw(token, method, params) {
  const r = await fetch(info.base + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method, params }),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`/mcp ${method} ${r.status}: ${t.slice(0, 300)}`);
  return JSON.parse(t);
}

/// tools/call → the tool's JSON result (an `{error}` object when refused).
async function tool(token, name, a = {}) {
  const res = await mcpRaw(token, "tools/call", { name, arguments: a });
  if (res.error) return { error: `rpc: ${res.error.message}` };
  const text = (res.result?.content ?? []).map((c) => c.text ?? "").join("");
  try {
    return JSON.parse(text);
  } catch (_e) {
    return { error: text || "(empty result)", isError: res.result?.isError };
  }
}

/// A session's MCP token, from the config core writes when a turn starts.
/// A token is valid only while the session's turn runs, so wait until
/// tools/list accepts it (a stale file from an ended turn is retried).
async function tokenOf(sid) {
  const file = path.join(info.data, "worker-mcp", `${sid}.json`);
  for (let i = 0; i < 120; i++) {
    if (fs.existsSync(file)) {
      const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
      const token = cfg.mcpServers.peckboard.headers.Authorization.replace(/^Bearer /, "");
      try {
        await mcpRaw(token, "tools/list", {});
        return token;
      } catch (_e) {
        // not live yet
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no live MCP token for session ${sid}`);
}

async function openSession(name) {
  const s = await api("POST", "/api/sessions", { name, folder_id: info.folder_id, model: "mock:block" });
  const sid = s.id ?? s.session?.id;
  await api("POST", `/api/sessions/${sid}/message`, { text: "wait" });
  return { sid, token: await tokenOf(sid) };
}

const TOOLS = [
  "release_testing_options",
  "release_testing_start",
  "release_testing_list",
  "release_testing_status",
  "release_testing_routes",
  "release_testing_route",
  "release_testing_paths",
  "release_testing_results",
  "release_testing_symbols",
  "release_testing_activity",
  "release_testing_get",
  "release_testing_cancel",
  "release_testing_delete",
  "release_testing_message",
  "release_testing_request_test",
  "release_testing_retest",
  "release_testing_accept_symbol",
  "release_testing_issue_card",
  "release_testing_projects",
];

const user = await openSession("rt-mcp-smoke");
console.log("user session", user.sid);
const listed = await mcpRaw(user.token, "tools/list", {});
const names = new Set((listed.result?.tools ?? []).map((t) => t.name));
const missing = TOOLS.filter((n) => !names.has(n));
check("tools/list has every any-session tool", missing.length === 0, `missing ${missing.join(", ")}`);

if (statusOnly) {
  const l = await tool(user.token, "release_testing_list", {});
  check("release_testing_list answers", Array.isArray(l.runs), JSON.stringify(l).slice(0, 300));
  const s = await tool(user.token, "release_testing_status", { id: "no-such-run" });
  check("release_testing_status answers", /run no-such-run not found/.test(s.error ?? ""), JSON.stringify(s).slice(0, 300));
  const plugins = await api("GET", "/api/plugins");
  const rt = [...(plugins.wasm_plugins ?? []), ...(plugins.plugins ?? [])].find((p) => (p.id ?? p.name) === "release-testing");
  console.log("installed version", rt?.version ?? "(not found)");
  if (process.env.RT_EXPECT_VERSION) {
    check(`installed version is ${process.env.RT_EXPECT_VERSION}`, rt?.version === process.env.RT_EXPECT_VERSION, JSON.stringify(rt ?? null).slice(0, 200));
  }
  process.exit(failures ? 1 : 0);
}

// ── Create ──
const o = await tool(user.token, "release_testing_options", {});
check("options: repository and commits", o.repo === info.repo && o.base_commits?.length >= 3, JSON.stringify(o).slice(0, 300));
const page = await api("GET", `${API}/options?folder_id=${encodeURIComponent(info.folder_id)}`);
const sameOpts = { repos: same(o.repos, page.repos), worktrees: same(o.worktrees, page.worktrees), branches: same(o.branches, page.branches), base_commits: same(o.base_commits, page.base_commits.slice(0, 30)) };
check("options: same data as GET options", Object.values(sameOpts).every(Boolean), JSON.stringify({ sameOpts, tool: o.worktrees, page: page.worktrees }).slice(0, 600));
const badModel = await tool(user.token, "release_testing_start", { mode: "commits", base: o.base_commits[2].sha, target: o.base_commits[0].sha, model: "mock:nope" });
check("start: a bad model names the choices", /available: /.test(badModel.error ?? ""), JSON.stringify(badModel));
const badRef = await tool(user.token, "release_testing_start", { mode: "commits", base: "nosuch", target: o.base_commits[0].sha, model: o.default_model });
check("start: a bad ref names the branches", /branches: main/.test(badRef.error ?? ""), JSON.stringify(badRef));
const st = await tool(user.token, "release_testing_start", {
  repo_path: o.repo,
  worktree_path: o.worktree,
  mode: "commits",
  base: o.base_commits[2].sha,
  target: o.base_commits[0].sha,
  model: o.default_model,
});
check("start: run created", st.run?.status === "mapping" && !!st.run.session_id, JSON.stringify(st).slice(0, 400));
const id = st.run.id;
console.log("run", id, "planner", st.run.session_id);

// ── Planner drives the run with its own token ──
// The scratch planner model (a mock) ends its turn at once, and a session's
// MCP token only works while a turn runs. Switch the planner to mock:block
// (not offered to the plugin as a thinking model) so the watchdog's nudge
// turn stays open, then use that turn's token.
await api("PATCH", `/api/sessions/${st.run.session_id}`, { model: "mock:block" });
const pl = await tokenOf(st.run.session_id);
const P = async (name, a) => {
  const r = await tool(pl, name, a);
  if (r.error) throw new Error(`${name}: ${r.error}`);
  return r;
};
await P("release_testing_set_symbols", {
  base_sha: st.run.base_sha,
  target_sha: st.run.target_sha,
  symbols: [
    { name: "v", file: "app.js", line: 1, side: "both" },
    { name: "features.flag", file: "config.json", side: "target" },
  ],
});
await P("release_testing_trace", { symbol_id: "S1", state: "tracing" });
await P("release_testing_trace", {
  symbol_id: "S1",
  state: "done",
  routes: [
    { key: "GET /v", entry_kind: "http", title: "Read v", hops: [{ name: "handler", file: "server.js", line: 4 }, { name: "v", file: "app.js", line: 1, changed: true }] },
    { key: "job nightly", entry_kind: "job", title: "Nightly v", hops: [{ name: "nightly", file: "jobs.js", line: 2 }, { name: "v", file: "app.js", line: 1, changed: true }] },
    { key: "cli print", entry_kind: "cli", title: "Print v", hops: [{ name: "main", file: "bin.js", line: 1 }] },
  ],
});
await P("release_testing_trace", { symbol_id: "S2", state: "tracing" });
await P("release_testing_trace", { symbol_id: "S2", state: "done", routes: [] });
await P("release_testing_phase", { phase: "test" });
await P("release_testing_plan_test", { route_id: "R1", kind: "api", name: "GET /v", proofs: ["http", "code"], command: "curl /v" });
await P("release_testing_test_result", { test_id: "R1.T1", state: "running" });
await P("release_testing_test_result", { test_id: "R1.T1", state: "passed", commit: st.run.target_sha, evidence: "HTTP 200\n" + "x".repeat(2600) });
await P("release_testing_plan_test", { route_id: "R2", kind: "integration", name: "nightly", proofs: ["db"] });
await P("release_testing_test_result", { test_id: "R2.T1", state: "running" });
await P("release_testing_test_result", { test_id: "R2.T1", state: "failed", commit: st.run.target_sha, evidence: "NaN", issue: { summary: "Nightly totals are NaN", file: "jobs.js", line: 2 } });
check("planner tools accepted through /mcp", true);

// ── Read, compared with GET run ──
const g = await api("GET", `${API}/run?id=${id}`);
const s = await tool(user.token, "release_testing_status", { id });
const byStatus = {};
for (const r of g.routes) (byStatus[r.status] ??= []).push(r.id);
check("status: routes by status = GET run", same(s.routes_by_status.proven, byStatus.proven) && same(s.routes_by_status.issue, byStatus.issue) && same(s.routes_by_status.untested, byStatus.untested), JSON.stringify(s.routes_by_status));
check("status: counts and verdict = GET run", same(s.counts, g.run.counts) && s.verdict.text === g.verdict.text && same(s.verdict.reasons, g.verdict.reasons));
check("status: symbols traced 2/2, compact", s.symbols.traced === 2 && s.symbols.total === 2 && JSON.stringify(s).length < 2000);
const rs = await tool(user.token, "release_testing_routes", { id });
check("routes: statuses = GET run", same(rs.routes.map((r) => [r.id, r.status]), g.routes.map((r) => [r.id, r.status])));
check("routes: filter by status", same((await tool(user.token, "release_testing_routes", { id, status: "issue" })).routes.map((r) => r.id), ["R2"]));
const r2 = await tool(user.token, "release_testing_route", { id, route_id: "R2" });
const g2 = g.routes.find((r) => r.id === "R2");
check("route: full route = GET run", same(r2.route.tests, g2.tests) && same(r2.route.hops, g2.hops) && same(r2.route.issue, g2.issue));
const badRoute = await tool(user.token, "release_testing_route", { id, route_id: "R9" });
check("route: unknown route id refused", /route R9 not found in run .*; routes: R1, R2, R3/.test(badRoute.error ?? ""), JSON.stringify(badRoute));
const paths = await tool(user.token, "release_testing_paths", { id });
check("paths: hops = GET run", same(paths.paths.map((p) => p.hops), g.routes.map((r) => r.hops)));
const res = await tool(user.token, "release_testing_results", { id });
check("results: every test, evidence cut at 2000", res.total === 2 && res.results[0].evidence.length === 2000 && res.results[0].evidence_cut === true && res.issues[0]?.summary === "Nightly totals are NaN", JSON.stringify(res).slice(0, 300));
const sy = await tool(user.token, "release_testing_symbols", { id, state: "no_route" });
check("symbols: no_route lists S2", same(sy.symbols.map((x) => x.id), ["S2"]) && sy.symbols[0].needs_acceptance === true);
const act = await tool(user.token, "release_testing_activity", { id, limit: 5 });
check("activity: newest 5 = GET run", same(act.activity, g.activity.slice(0, 5)) && act.cut === true);
const full = await tool(user.token, "release_testing_get", { id });
check("get: full detail", full.run?.id === id && full.routes?.length === 3);
const list = await tool(user.token, "release_testing_list", {});
check("list: run listed", list.runs.some((r) => r.id === id));

// ── Manage ──
const plannerRefused = await tool(pl, "release_testing_cancel", { id });
check("planner session refused a management tool", /planner session cannot/.test(plannerRefused.error ?? ""), JSON.stringify(plannerRefused));
const ask = await tool(user.token, "release_testing_request_test", { id, route_id: "R3" });
check("request_test: sent", ask.ok === true && /has no test yet/.test(ask.message), JSON.stringify(ask).slice(0, 300));
const askAgain = await tool(user.token, "release_testing_request_test", { id, route_id: "R1" });
check("request_test: refused for a tested route", /already has a test/.test(askAgain.error ?? ""), JSON.stringify(askAgain));
const re = await tool(user.token, "release_testing_retest", { id, route_id: "R2" });
check("retest: sent", re.ok === true && /^Retest route R2/.test(re.message), JSON.stringify(re).slice(0, 300));
const msg = await tool(user.token, "release_testing_message", { id, text: "Also check the CSV export" });
check("message: sent", msg.ok === true, JSON.stringify(msg));
const acc = await tool(user.token, "release_testing_accept_symbol", { id, symbol_id: "S2", reason: "flag not read yet" });
check("accept_symbol: S2 accepted", acc.ok === true && !acc.verdict.reasons.some((x) => /no route/.test(x)), JSON.stringify(acc));
const proj = await api("POST", "/api/projects", { name: "rt-mcp-smoke", folder_id: info.folder_id, workflow: "task" });
const projects = await tool(user.token, "release_testing_projects", {});
const pid = proj.id ?? proj.project?.id;
check("projects: lists the project", projects.projects?.some((p) => p.id === pid), JSON.stringify(projects).slice(0, 300));
const card = await tool(user.token, "release_testing_issue_card", { id, route_id: "R2", project_id: pid });
check("issue_card: card created", !!card.card?.card_id, JSON.stringify(card).slice(0, 300));
const card2 = await tool(user.token, "release_testing_issue_card", { id, route_id: "R2", project_id: pid });
check("issue_card: second card refused", /already created/.test(card2.error ?? ""), JSON.stringify(card2));
const g3 = await api("GET", `${API}/run?id=${id}`);
const owner = g3.activity.map((l) => l.text);
check("page activity shows the session's actions", owner.some((t) => t.startsWith(`Session ${user.sid}: Also check`)) && owner.some((t) => /accepted S2/.test(t)) && owner.some((t) => /created card/.test(t)));
const del = await tool(user.token, "release_testing_delete", { id });
check("delete: refused while live", /cancel it first/.test(del.error ?? ""), JSON.stringify(del));
const can = await tool(user.token, "release_testing_cancel", { id });
check("cancel: cancelled", can.status === "cancelled", JSON.stringify(can));
const reCancelled = await tool(user.token, "release_testing_retest", { id, route_id: "R2" });
check("retest: refused on a cancelled run", /cancelled/.test(reCancelled.error ?? ""), JSON.stringify(reCancelled));
const del2 = await tool(user.token, "release_testing_delete", { id });
check("delete: deleted", del2.deleted === true, JSON.stringify(del2));
const gone = await tool(user.token, "release_testing_status", { id });
check("status after delete: not found", /not found/.test(gone.error ?? ""), JSON.stringify(gone));

console.log(failures ? `${failures} check(s) FAILED` : "all checks passed");
process.exit(failures ? 1 : 0);
