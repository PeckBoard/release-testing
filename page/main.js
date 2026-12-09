// Release Testing page. Runs inside PeckBoard's sandboxed plugin iframe
// (opaque origin, no auth token): all data flows through the parent-proxied
// postMessage fetch bridge (see peckboard/web/src/components/PluginFullPage.tsx).
//
// Scaffold: the title and the runs list's empty state. PLAN.md step 4 adds
// the runs list, the New Run form and the run view. All user and agent
// strings are rendered with textContent.

import { CSS } from "./style.js";

const P = "/api/plugin-ui/release-testing";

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
let eventTimer = null;
window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m) return;
  if (m.type === "plugin-ui-fetch-result" && pending.has(m.requestId)) {
    const cb = pending.get(m.requestId);
    pending.delete(m.requestId);
    cb(m);
  } else if (m.type === "plugin-ui-event" && m.event === "plugin-data") {
    // The host forwards "your data changed" pings (collection name only);
    // refetch, debounced because writes arrive in bursts.
    clearTimeout(eventTimer);
    eventTimer = setTimeout(refresh, 250);
  }
});

// The host can drop a request posted before its listener is attached (seen on
// a direct page load), so a request with no answer fails after a timeout and
// the caller retries: short while the first state load is outstanding.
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
      {
        type: "plugin-ui-fetch",
        requestId,
        method,
        path,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      "*",
    );
  });
}

// ── DOM helpers ──────────────────────────────────────────────────────────────

function h(tag, props, ...kids) {
  const n = document.createElement(tag);
  if (props) {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "testid") n.setAttribute("data-testid", v);
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  return n;
}

// Static, trusted markup only (lucide icon paths); data never goes here.
const ICON_SHIELD =
  '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 ' +
  "1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z\"/>" +
  '<path d="m9 12 2 2 4-4"/>';

function icon(paths, cls) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", "2");
  s.setAttribute("stroke-linecap", "round");
  s.setAttribute("stroke-linejoin", "round");
  s.setAttribute("class", cls || "ic");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = paths;
  return s;
}

// ── render ───────────────────────────────────────────────────────────────────

const style = document.createElement("style");
style.textContent = CSS;
document.head.appendChild(style);

const app = document.getElementById("app");
let state = null;
let error = null;

function emptyState() {
  return h(
    "div",
    { class: "empty", testid: "rt-empty" },
    icon(ICON_SHIELD, "big"),
    h("h2", { text: "No runs yet" }),
    h("p", {
      text:
        "A run maps every code route a commit changes and tracks a test for each, " +
        "so you can judge whether the commit may go to production.",
    }),
    h(
      "div",
      { class: "legend" },
      h("span", null, h("i", { class: "dot red" }), "No test"),
      h("span", null, h("i", { class: "dot orange" }), "Test planned"),
      h("span", null, h("i", { class: "dot green" }), "Proven"),
      h("span", null, h("i", { class: "dot blue" }), "Issue found"),
    ),
  );
}

function render() {
  const runs = state && Array.isArray(state.runs) ? state.runs : [];
  const page = h(
    "div",
    { class: "page" },
    h(
      "header",
      { class: "head" },
      h("h1", { text: "Release Testing" }),
      h("span", { class: "sub", text: "Is this commit safe for production?" }),
    ),
    error ? h("div", { class: "err", role: "alert", text: error }) : null,
    state === null
      ? error
        ? null
        : h("div", { class: "loading", text: "Loading…" })
      : runs.length === 0
        ? emptyState()
        : h("p", { class: "sub", text: runs.length + " runs" }),
  );
  app.replaceChildren(page);
}

// Live updates come from `plugin-data` pings; this slow poll only covers a
// missed ping. A failed load retries after a second; an unanswered request is
// only shown as an error once it keeps failing.
const SAFETY_POLL_MS = 30000;
const RETRY_MS = 1000;
const QUIET_TIMEOUTS = 3;
let pollTimer = null;
let timeouts = 0;

async function refresh() {
  clearTimeout(pollTimer);
  let next = SAFETY_POLL_MS;
  try {
    state = await api("GET", P + "/state", undefined, state === null ? FIRST_LOAD_TIMEOUT_MS : undefined);
    error = null;
    timeouts = 0;
  } catch (e) {
    next = RETRY_MS;
    if (e && e.timeout) timeouts++;
    if (!(e && e.timeout) || timeouts >= QUIET_TIMEOUTS) error = String((e && e.message) || e);
  }
  render();
  pollTimer = setTimeout(refresh, next);
}

render();
refresh();
