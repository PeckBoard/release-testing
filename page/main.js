// Release Testing page. Runs inside PeckBoard's sandboxed plugin iframe
// (opaque origin, no auth token): all data flows through the parent-proxied
// postMessage fetch bridge (see peckboard/web/src/components/PluginFullPage.tsx).
//
// Hash routes: `#/` runs list, `#/new` New Run form (`#/new?again=<run id>`
// fills it with that run's choices), `#/run/<id>` run view.
// Live updates (PLAN.md, Live Updates): refetch on every `plugin-data` event,
// at most one request per 300 ms with a final one after a burst; poll every
// 5 s while something is live; refetch when the tab becomes visible again.
// All user and agent strings are rendered with textContent.

import { CSS } from "./style.js";
import { h, icon } from "./dom.js";
import { createForm } from "./form.js";
import { createThrottle, isLive, runAgainValues } from "./util.js";
import { createRunView, runsList } from "./view.js";

const P = "/api/plugin-ui/release-testing";
const LIVE_POLL_MS = 5000;
const IDLE_POLL_MS = 30000;
const RETRY_MS = 1000;
const THROTTLE_MS = 300;
// `?rt_events=off` ignores `plugin-data` events, so the poll fallback can be
// checked in a real browser as if the event stream were blocked (PLAN.md,
// Live Updates). PluginFullPage forwards the app URL's query to the page.
const EVENTS_OFF = new URLSearchParams(window.location.search).get("rt_events") === "off";

// ── theme ────────────────────────────────────────────────────────────────────

const mediaDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
(function stampTheme() {
  const q = new URLSearchParams(window.location.search).get("theme");
  const theme = q === "dark" || q === "light" ? q : mediaDark && mediaDark.matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
})();

// ── parent-proxied fetch bridge ──────────────────────────────────────────────

const pending = new Map();
let seq = 0;
window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m) return;
  if (m.type === "plugin-ui-fetch-result" && pending.has(m.requestId)) {
    const cb = pending.get(m.requestId);
    pending.delete(m.requestId);
    cb(m);
  } else if (m.type === "plugin-ui-event" && m.event === "plugin-data") {
    // "Your data changed" (collection name only): refetch what is on screen.
    if (!EVENTS_OFF) throttle.trigger();
  }
});

// The host can drop a request posted before its listener is attached (seen on
// a direct page load), so a request with no answer fails after a timeout and
// the caller retries: short while the first load is outstanding.
const FIRST_LOAD_TIMEOUT_MS = 2000;
const REQUEST_TIMEOUT_MS = 8000;

function api(method, path, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const requestId = ++seq;
    const timer = setTimeout(() => {
      if (!pending.delete(requestId)) return;
      const err = new Error("Peckboard did not answer; retrying…");
      err.timeout = true;
      reject(err);
    }, timeoutMs || REQUEST_TIMEOUT_MS);
    pending.set(requestId, (m) => {
      clearTimeout(timer);
      let data = null;
      try {
        data = m.body ? JSON.parse(m.body) : null;
      } catch (_e) {
        // non-JSON error body; fall through to the status check
      }
      if (m.status >= 200 && m.status < 300) resolve(data || {});
      else reject(new Error((data && data.error) || "request failed (HTTP " + m.status + ")"));
    });
    parent.postMessage(
      { type: "plugin-ui-fetch", requestId, method, path, body: body === undefined ? undefined : JSON.stringify(body) },
      "*",
    );
  });
}

// Ask the host app to open a session tab (PluginFullPage re-dispatches this
// as `peckboard:open-session`; the iframe cannot navigate the app itself).
function openSession(id) {
  if (id) parent.postMessage({ type: "plugin-ui-open-session", sessionId: String(id) }, "*");
}

// ── routing and state ────────────────────────────────────────────────────────

const style = document.createElement("style");
style.textContent = CSS;
document.head.appendChild(style);

const app = document.getElementById("app");
const errBox = h("div", { class: "err", role: "alert", testid: "rt-error" });
errBox.hidden = true;
const body = h("div", { class: "body" });
const top = h(
  "header",
  { class: "top" },
  h("h1", { text: "Release Testing" }),
  h("span", { class: "sub", text: "Is this commit safe for production?" }),
);
app.replaceChildren(h("div", { class: "page" }, top, errBox, body));

let state = null; // last GET state
let route = parseHash();
let runView = null; // createRunView() for route.run
let form = null;
let pollTimer = null;
let timeouts = 0;
let loaded = false;

function parseHash() {
  const hsh = window.location.hash.replace(/^#\/?/, "");
  const again = /^new\?again=(.+)$/.exec(hsh);
  if (again) return { view: "new", again: decodeURIComponent(again[1]) };
  if (hsh === "new") return { view: "new" };
  const m = /^run\/(.+)$/.exec(hsh);
  if (m) return { view: "run", id: decodeURIComponent(m[1]) };
  return { view: "list" };
}

function go(hash) {
  if (window.location.hash === hash) onRoute();
  else window.location.hash = hash;
}

function setError(msg) {
  errBox.textContent = msg || "";
  errBox.hidden = !msg;
}

function onRoute() {
  route = parseHash();
  runView = null;
  // A dialog of the view being left (the issue-card picker) goes with it.
  for (const o of document.querySelectorAll(".overlay")) o.remove();
  form = null;
  listKey = null;
  top.hidden = route.view !== "list";
  setError(null);
  loaded = false;
  if (route.view === "new") {
    // "Run again" reads the run from a fresh GET state: one started since the
    // last load is not in the old list.
    if (state && !route.again) showForm();
    else body.replaceChildren(h("div", { class: "loading", text: "Loading…" }));
  } else body.replaceChildren(h("div", { class: "loading", text: "Loading…" }));
  throttle.cancel();
  refresh();
}
window.addEventListener("hashchange", onRoute);

function showForm() {
  // "Run again": the run's own choices, when the run is still listed.
  const from = route.again && state && Array.isArray(state.runs) ? state.runs.find((r) => r.id === route.again) : null;
  form = createForm({
    api,
    P,
    getState: () => state,
    prefill: from ? runAgainValues(from) : null,
    onStarted: (id) => go("#/run/" + encodeURIComponent(id)),
    onCancel: () => go("#/"),
  });
  body.replaceChildren(form.el);
}

// What the list last drew (runs plus the minute, for the ages): a refetch
// that changed nothing leaves the DOM alone.
let listKey = null;

function renderList() {
  const focused = document.activeElement && document.activeElement.getAttribute("data-run");
  const runs = state && Array.isArray(state.runs) ? state.runs : [];
  const key = JSON.stringify(runs) + "|" + Math.floor(Date.now() / 60000);
  if (key === listKey) return;
  listKey = key;
  body.replaceChildren(
    h(
      "div",
      { class: "list-head" },
      h("h2", { text: "Runs" }),
      h("button", { class: "btn pri", type: "button", testid: "rt-new", onclick: () => go("#/new") }, icon("plus"), "New Run"),
    ),
    runsList(runs, Date.now(), (id) => go("#/run/" + encodeURIComponent(id)), () => go("#/new")),
  );
  if (focused) {
    const again = body.querySelector('[data-run="' + window.CSS.escape(focused) + '"]');
    if (again) again.focus();
  }
}

/** Is anything on screen still changing? Drives the 5 s poll. */
function anyLive() {
  if (route.view === "run") return !!(runView && runView.live);
  if (route.view === "list") return !!(state && Array.isArray(state.runs) && state.runs.some(isLive));
  return false;
}

async function refresh() {
  clearTimeout(pollTimer);
  const my = route;
  let next = IDLE_POLL_MS;
  try {
    const firstTimeout = loaded ? undefined : FIRST_LOAD_TIMEOUT_MS;
    if (my.view === "run") {
      const data = await api("GET", P + "/run?id=" + encodeURIComponent(my.id), undefined, firstTimeout);
      if (route !== my) return;
      if (!runView) {
        runView = createRunView({
          onBack: () => go("#/"),
          onOpenSession: openSession,
          onCancel: (id) => action("cancel", id),
          onDelete: (id) => action("delete", id).then((ok) => ok && go("#/")),
          onRunAgain: (run) => go("#/new?again=" + encodeURIComponent(run.id)),
          onMessage: (id, text) => post("message", { id, text }),
          onAck: (id, symbolId, reason) => post("ack-symbol", { id, symbol_id: symbolId, reason }),
          onIssueCard: (id, routeId, projectId) => post("issue-card", { id, route_id: routeId, project_id: projectId }),
          loadProjects: () => api("GET", P + "/projects").then((r) => (r && Array.isArray(r.projects) ? r.projects : [])),
        });
        body.replaceChildren(runView.el);
      }
      runView.update(data);
      runView.live = isLive(data.run);
    } else {
      const s = await api("GET", P + "/state", undefined, firstTimeout);
      if (route !== my) return;
      state = s;
      if (my.view === "list") renderList();
      else if (!form) showForm();
    }
    loaded = true;
    timeouts = 0;
    setError(null);
    if (anyLive()) next = LIVE_POLL_MS;
  } catch (e) {
    if (route !== my) return;
    next = RETRY_MS;
    if (e && e.timeout) timeouts++;
    if (!(e && e.timeout) || timeouts >= 3) {
      setError(String((e && e.message) || e));
      if (!(e && e.timeout)) next = LIVE_POLL_MS;
      if (!loaded && my.view === "run") body.replaceChildren(backToList());
    }
  }
  // The form is not refetched: a redraw would wipe what the user picked.
  if (route === my && my.view !== "new") pollTimer = setTimeout(() => throttle.trigger(), next);
}

function backToList() {
  return h("button", { class: "linkbtn", type: "button", onclick: () => go("#/") }, icon("back"), "All runs");
}

async function action(kind, id) {
  try {
    await api("POST", P + "/" + kind, { id });
    throttle.trigger();
    return true;
  } catch (e) {
    setError(String((e && e.message) || e));
    return false;
  }
}

/** A step 5 action: the view shows its own error, so this only refetches
 * after a success and passes a failure on. */
async function post(kind, body) {
  const res = await api("POST", P + "/" + kind, body);
  throttle.trigger();
  return res;
}

const throttle = createThrottle(() => (route.view === "new" && state ? undefined : refresh()), THROTTLE_MS);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") throttle.trigger();
});

onRoute();
