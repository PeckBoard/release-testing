// Pure helpers for the Release Testing page: labels, headline, phase steps,
// symbol summary, list captions, form rules and the refresh throttle. No DOM,
// no host calls, so test/page.test.ts covers them directly.

// ── labels ───────────────────────────────────────────────────────────────────

/** Route status → label and color (PLAN.md, Status Rules). Every status has a
 * text label as well as a color. */
export const STATUS = {
  untested: { label: "No test", color: "red" },
  planned: { label: "Test planned", color: "orange" },
  running: { label: "Running", color: "orange" },
  proven: { label: "Proven", color: "green" },
  issue: { label: "Issue found", color: "blue" },
};

/** The four filter buckets on the headline (running counts as planned). */
export const BUCKETS = ["untested", "planned", "proven", "issue"];

export function bucketOf(status) {
  return status === "running" ? "planned" : status;
}

export const TEST_STATE = {
  planned: { label: "planned", color: "orange" },
  running: { label: "running", color: "orange" },
  passed: { label: "passed", color: "green" },
  failed: { label: "failed", color: "blue" },
};

export const PROOF_KINDS = ["db", "code", "grpc", "http", "browser", "manual"];
export const PROOF_LABELS = {
  db: "DB",
  code: "Code",
  grpc: "gRPC",
  http: "HTTP",
  browser: "Browser",
  manual: "Manual",
};

export const ENTRY_LABELS = {
  http: "HTTP",
  grpc: "gRPC",
  browser: "Browser",
  job: "Job",
  webhook: "Webhook",
  cli: "CLI",
  migration: "Migration",
  event: "Event",
  other: "Other",
};

/** Activity line status → color name. */
export function activityColor(status) {
  if (STATUS[status]) return STATUS[status].color;
  if (status === "change") return "chg";
  if (status === "failed") return "red";
  return "dim";
}

/** Title of a proof icon: names the proof kind and its state. */
export function proofTitle(kind, state) {
  return (PROOF_LABELS[kind] || kind) + ": " + (state ? (TEST_STATE[state] || { label: state }).label : "not covered");
}

// ── run ──────────────────────────────────────────────────────────────────────

export function isLive(run) {
  return !!run && (run.status === "mapping" || run.status === "testing");
}

/** Live strip word. */
export function liveWord(run) {
  if (isLive(run)) return "Live";
  if (run && run.status === "failed") return "Failed";
  if (run && run.status === "cancelled") return "Cancelled";
  return "Idle";
}

export const PHASES = [
  { id: "diff", label: "Read diff" },
  { id: "trace", label: "Trace routes" },
  { id: "test", label: "Test" },
];

/** Per phase: "done" (ticked), "on" (current, bold) or "pending". A finished
 * run (idle with a summary) has every phase done. */
export function phaseSteps(run) {
  const cur = Math.max(0, PHASES.findIndex((p) => p.id === (run && run.phase)));
  const finished = !!run && run.status === "idle" && !!run.summary;
  return PHASES.map((p, i) => ({
    id: p.id,
    label: p.label,
    state: finished || i < cur ? "done" : i === cur ? "on" : "pending",
  }));
}

/** Headline: "Mapping · N routes found so far" while mapping, then
 * "Not ready · N of M routes proven" or "Ready · all N routes found are
 * proven" (the plan's wording: never claim more than the routes found). */
export function headline(run, verdict, routeCount) {
  const n = routeCount;
  if (run && !run.mapping_done && isLive(run)) {
    return { word: "Mapping", detail: n + " route" + (n === 1 ? "" : "s") + " found so far", tone: "" };
  }
  if (verdict && verdict.ready) {
    return { word: "Ready", detail: "all " + n + " route" + (n === 1 ? "" : "s") + " found are proven", tone: "green" };
  }
  const proven = verdict && verdict.counts ? verdict.counts.proven : 0;
  return { word: "Not ready", detail: proven + " of " + n + " routes proven", tone: "" };
}

/** Counts per filter bucket from run counts. */
export function bucketCounts(counts) {
  const c = counts || {};
  return {
    untested: c.untested || 0,
    planned: (c.planned || 0) + (c.running || 0),
    proven: c.proven || 0,
    issue: c.issue || 0,
  };
}

/** One-line summary of the changed code. */
export function symbolSummary(symbols, routeCount) {
  const list = symbols || [];
  if (!list.length) return "";
  const done = list.filter((s) => s.state === "done");
  const noneList = done.filter((s) => !s.route_ids || !s.route_ids.length);
  const none = noneList.length;
  const accepted = noneList.filter((s) => s.acknowledged).length;
  let out = done.length + " of " + list.length + " symbols traced · " + routeCount + " route" + (routeCount === 1 ? "" : "s");
  if (none) out += " · " + none + " with no route" + (accepted ? " (" + (accepted === none ? "all" : accepted) + " accepted)" : "");
  return out;
}

/** Symbol icon state: queued | tracing | mapped | unmapped. */
export function symbolState(s) {
  if (s.state === "tracing") return "tracing";
  if (s.state !== "done") return "queued";
  return s.route_ids && s.route_ids.length ? "mapped" : "unmapped";
}

/** A route's identity for change detection: anything the row shows. */
export function routeSignature(r) {
  const tests = (r.tests || []).map((t) => t.id + ":" + t.state).join(",");
  const proofs = PROOF_KINDS.map((k) => (r.proofs && r.proofs[k]) || "-").join("");
  return [r.status, r.title, r.entry_kind, (r.hops || []).length, changedHops(r), proofs, tests].join("|");
}

/** Full signature for the side panel (also covers issue, evidence, hops). */
export function detailSignature(r) {
  return JSON.stringify([r.status, r.title, r.key, r.hops, r.tests, r.issue, r.issue_card || null]);
}

export function changedHops(r) {
  return (r.hops || []).filter((h) => h.changed).length;
}

export function symbolSignature(s) {
  return [s.state, s.name, s.file, s.side, (s.route_ids || []).join(","), s.acknowledged ? "ack:" + s.acknowledged.reason : ""].join("|");
}

/** Keep the user's selected route; when nothing (valid) is selected, pick
 * the first route so the side panel is never empty while routes exist. */
export function keepSelection(selected, routes) {
  const list = routes || [];
  if (selected && list.some((r) => r.id === selected)) return selected;
  return list.length ? list[0].id : null;
}

export function shortSha(sha) {
  return typeof sha === "string" ? sha.slice(0, 7) : "";
}

export function repoName(path) {
  if (!path) return "";
  const parts = String(path).replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

export function modeLabel(mode) {
  return mode === "branch" ? "branch against default" : "two commits";
}

/** "main 4be21c7 → feature/refunds 9f3a1d2". A ref the server stored as
 * "<branch> @ <short sha>" (or a bare sha) already names its commit. */
export function compareLabel(run) {
  const side = (ref, sha) => {
    const s = shortSha(sha);
    if (!ref) return s;
    if (s && ref.toLowerCase().startsWith(s.toLowerCase())) return s;
    if (s && ref.toLowerCase().includes(s.toLowerCase())) return ref;
    return s ? ref + " " + s : ref;
  };
  return side(run.base_ref, run.base_sha) + " → " + side(run.target_ref, run.target_sha);
}

/** The run's title: the target ref without the " @ <sha>" a sha target
 * carries (the sha shows beside it). */
export function targetTitle(run) {
  const ref = String(run.target_ref || "");
  const at = ref.indexOf(" @ ");
  return (at > 0 ? ref.slice(0, at) : ref) || shortSha(run.target_sha);
}

/** "N of M routes proven". */
export function provenCaption(counts) {
  const c = counts || {};
  return (c.proven || 0) + " of " + (c.routes || 0) + " routes proven";
}

/** Status word for a run on the list. */
export function runStatusLabel(run) {
  switch (run.status) {
    case "mapping":
      return "Mapping";
    case "testing":
      return "Testing";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return run.verdict && run.verdict.ready ? "Ready" : "Not ready";
  }
}

/** Stripe color of a run on the list. */
export function runTone(run) {
  const c = run.counts || {};
  if (run.verdict && run.verdict.ready) return "green";
  if (c.issue) return "blue";
  if (isLive(run) || c.planned || c.running) return "orange";
  return "red";
}

/** Runs newest first. */
export function sortRuns(runs) {
  return (runs || []).slice().sort((a, b) => (toMs(b.created_at) || 0) - (toMs(a.created_at) || 0));
}

// ── time ─────────────────────────────────────────────────────────────────────

export function toMs(t) {
  if (t === null || t === undefined || t === "") return null;
  if (typeof t === "number") return t < 1e12 ? t * 1000 : t;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function relTime(ms, now) {
  if (ms === null || ms === undefined) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m ago";
  const h = Math.round(m / 60);
  if (h < 24) return h + "h ago";
  const d = Math.round(h / 24);
  if (d < 7) return d + "d ago";
  const dt = new Date(ms);
  return MONTHS[dt.getMonth()] + " " + dt.getDate();
}

/** Clock time of an activity line, "14:03:27". */
export function clock(t) {
  const ms = toMs(t);
  if (ms === null) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

// ── New Run form ─────────────────────────────────────────────────────────────

/** Items matching every whitespace-separated token in label, sub or value.
 * Ranked: label starts with the query, label contains the whole query, label
 * starts with the first token, the rest (stable). Items are {value, label,
 * sub?}. */
export function filterItems(items, query) {
  const list = items || [];
  const tokens = String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return list.slice();
  const hits = list.filter((it) => {
    const hay = (String(it.label || "") + " " + String(it.sub || "") + " " + String(it.value || "")).toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
  const first = tokens[0];
  const whole = tokens.join(" ");
  const rank = (it) => {
    const l = String(it.label || "").toLowerCase();
    if (l.startsWith(whole)) return 0;
    if (l.includes(whole)) return 1;
    if (l.startsWith(first)) return 2;
    return 3;
  };
  return hits.sort((a, b) => rank(a) - rank(b));
}

export function commitItem(c, ref) {
  return {
    value: c.sha,
    label: (ref ? ref + " @ " : "") + (c.short || shortSha(c.sha)) + (c.subject ? " — " + c.subject : ""),
    sub: c.date ? String(c.date).slice(0, 10) : "",
  };
}

export function modelItems(models) {
  return (models || []).map((m) => ({
    value: m.id,
    label: m.display_name || m.id,
    sub: m.id + (m.account_id ? " · account " + m.account_id : ""),
  }));
}

/** Default planner model: an account-less Claude Opus, else the first. */
export function defaultModel(models) {
  const list = models || [];
  const pick =
    list.find((m) => m.provider === "claude" && !m.account_id && /opus/i.test(m.id)) ||
    list.find((m) => m.provider === "claude" && !m.account_id) ||
    list[0];
  return pick ? pick.id : null;
}

/** Why Start is disabled, or null when the form may be sent. `opts` is the
 * last `GET options` answer; base and target are commit shas. In commits mode
 * both come from the default branch's list, newest first, so the base must
 * sit lower in it than the target. */
export function startBlockReason(form, opts, busy) {
  if (busy) return "Starting…";
  if (!form.folder_id) return "Pick a folder.";
  if (form.loading) return "Loading the folder's repositories…";
  if (!opts) return "Loading the folder's repositories…";
  if (!opts.repos || !opts.repos.length) return "This folder holds no git repository.";
  if (!form.repo_path) return "Pick a repository.";
  if (!form.worktree_path) return "Pick a worktree.";
  if (!opts.default_branch) return "The repository has no default branch.";
  if (form.mode === "branch" && !form.target_branch) return "Pick the branch to test.";
  if (!form.base) return "Pick the base commit.";
  if (!form.target) return "Pick the target commit.";
  if (form.base === form.target) return "Base and target are the same commit.";
  if (form.mode === "commits") {
    const list = (opts.base_commits || []).map((c) => c.sha);
    const bi = list.indexOf(form.base);
    const ti = list.indexOf(form.target);
    if (bi >= 0 && ti >= 0 && bi < ti) return "The base must be older than the target.";
  }
  if (!form.model) return "Pick a planner model.";
  return null;
}

// ── actions (step 5) ─────────────────────────────────────────────────────────

/** Longest text `POST message` accepts. */
export const MAX_MESSAGE = 4000;

function clipText(s, max) {
  const t = String(s || "");
  return t.length <= max ? t : t.slice(0, max - 1) + "…";
}

function routeName(r) {
  return r.id + ' "' + clipText(r.title, 200) + '" (' + (ENTRY_LABELS[r.entry_kind] || r.entry_kind || "route") + ")";
}

/** Which planner action a route offers: "ask" (no test yet), "retest" (a
 * test has passed or failed), or null (tests are only planned or running). */
export function plannerAction(r) {
  const tests = (r && r.tests) || [];
  if (!tests.length) return "ask";
  if (tests.some((t) => t.state === "passed" || t.state === "failed")) return "retest";
  return null;
}

/** Why the actions that message the planner are disabled, or null. */
export function plannerBlockReason(run, sessionGone) {
  if (!run) return "Loading…";
  if (run.status === "failed") return "The run failed, so its planner takes no more requests. Start a new run (Run again).";
  if (run.status === "cancelled") return "The run is cancelled, so its planner takes no more requests. Start a new run (Run again).";
  if (!run.session_id || sessionGone) return "The planner session no longer exists. Start a new run (Run again).";
  return null;
}

/** "Ask planner for a test": the message for a route with no test. */
export function askTestMessage(run, r) {
  return clipText(
    "Route " +
      routeName(r) +
      " has no test yet" +
      (r.key && r.key !== r.title ? " (key: " + clipText(r.key, 200) + ")" : "") +
      ". Plan a test for it with release_testing_plan_test (route_id " +
      r.id +
      "), run it in this session at the target commit " +
      (run.target_sha || "") +
      ", and report the result with release_testing_test_result. If it cannot be tested, say why.",
    MAX_MESSAGE,
  );
}

/** "Retest": the message for a route whose tests have passed or failed. */
export function retestMessage(run, r) {
  const tests = (r.tests || []).filter((t) => t.state === "passed" || t.state === "failed");
  const shown = tests.slice(0, 10).map((t) => t.id + " " + clipText(t.name, 80) + " (" + t.state + ")");
  if (tests.length > shown.length) shown.push("and " + (tests.length - shown.length) + " more");
  return clipText(
    "Retest route " +
      routeName(r) +
      " at the target commit " +
      (run.target_sha || "") +
      ". Tests to run again: " +
      shown.join(", ") +
      ". For each, report state running with release_testing_test_result, run it again in this session, then report passed with fresh evidence or failed with the issue." +
      (r.issue && r.issue.summary ? " Current issue: " + clipText(r.issue.summary, 300) : ""),
    MAX_MESSAGE,
  );
}

/** The route the Follow toggle selects: the one the planner last changed,
 * when it is on the page. */
export function followTarget(run, routes) {
  const id = run && run.last_route_id;
  return id && (routes || []).some((r) => r.id === id) ? id : null;
}

/** New Run form values for "Run again": the run's own choices. In branch
 * mode the branch to test is the target ref without its " @ <sha>". */
export function runAgainValues(run) {
  return {
    folder_id: run.folder_id || null,
    repo_path: run.repo_path || null,
    worktree_path: run.worktree_path || null,
    mode: run.mode === "commits" ? "commits" : "branch",
    target_branch: run.mode === "commits" ? null : targetTitle(run) || null,
    base: run.base_sha || null,
    target: run.target_sha || null,
    model: run.model || null,
  };
}

/** Can this symbol be accepted with a reason? Traced, no route, not yet. */
export function canAccept(s) {
  return !!s && s.state === "done" && !(s.route_ids && s.route_ids.length) && !s.acknowledged;
}

/** The app path of a card: `/projects/<project>?card=<card>`. */
export function cardPath(card) {
  return "/projects/" + encodeURIComponent(card.project_id) + "?card=" + encodeURIComponent(card.card_id);
}

// ── refresh throttle ─────────────────────────────────────────────────────────

/** At most one call per `wait` ms during a burst, with a final call after the
 * burst ends (PLAN.md, Live Updates). `fn` may return a promise; a trigger
 * while a call is in flight queues one more call after it. `timers` is
 * injectable for tests: {now, setTimeout, clearTimeout}. */
export function createThrottle(fn, wait, timers) {
  const t = timers || { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h) };
  let last = -Infinity;
  let timer = null;
  let inflight = false;
  let again = false;
  function run() {
    timer = null;
    if (inflight) {
      again = true;
      return;
    }
    last = t.now();
    inflight = true;
    let p;
    try {
      p = Promise.resolve(fn());
    } catch (_e) {
      p = Promise.resolve();
    }
    p.catch(() => {}).then(() => {
      inflight = false;
      if (again) {
        again = false;
        trigger();
      }
    });
  }
  function trigger() {
    if (timer !== null) return;
    if (inflight) {
      again = true;
      return;
    }
    timer = t.setTimeout(run, Math.max(0, last + wait - t.now()));
  }
  function cancel() {
    if (timer !== null) t.clearTimeout(timer);
    timer = null;
    again = false;
  }
  return { trigger, cancel };
}
