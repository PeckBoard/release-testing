// Views: the runs list and the run view. The run view is built once per open
// run and then patched in place on every refetch: rows, symbols and activity
// lines are keyed by id, an element is rebuilt only when what it shows
// changed, and only those get the one-shot flash. So the selected route,
// the scroll position, focus and running spinners survive a redraw.

import { append, h, icon, proofIcon, spinner } from "./dom.js";
import {
  BUCKETS,
  ENTRY_LABELS,
  PROOF_KINDS,
  PROOF_LABELS,
  STATUS,
  TEST_STATE,
  activityColor,
  bucketCounts,
  bucketOf,
  changedHops,
  clock,
  compareLabel,
  detailSignature,
  headline,
  isLive,
  keepSelection,
  liveWord,
  modeLabel,
  phaseSteps,
  proofTitle,
  provenCaption,
  relTime,
  repoName,
  routeSignature,
  runStatusLabel,
  runTone,
  shortSha,
  sortRuns,
  symbolSignature,
  symbolState,
  symbolSummary,
  targetTitle,
  toMs,
} from "./util.js";

// ── runs list ────────────────────────────────────────────────────────────────

function legend() {
  return h(
    "div",
    { class: "legend" },
    BUCKETS.map((b) => h("span", null, h("i", { class: "dot " + STATUS[b].color }), STATUS[b].label)),
  );
}

export function emptyRuns(onNew) {
  return h(
    "div",
    { class: "empty", testid: "rt-empty" },
    icon("shield", "ic big"),
    h("h2", { text: "No runs yet" }),
    h("p", {
      text:
        "A run maps every code route a commit changes and tracks a test for each, " +
        "so you can judge whether the commit may go to production.",
    }),
    h("button", { class: "btn pri", type: "button", onclick: onNew, testid: "rt-empty-new" }, icon("plus"), "New Run"),
    legend(),
  );
}

/** The landing view: runs newest first. */
export function runsList(runs, now, onOpen, onNew) {
  const sorted = sortRuns(runs);
  if (!sorted.length) return emptyRuns(onNew);
  return h(
    "div",
    { class: "runs", role: "list", testid: "rt-runs" },
    h(
      "div",
      { class: "runs-head", "aria-hidden": "true" },
      h("span", { text: "Target" }),
      h("span", { text: "Repository" }),
      h("span", { text: "Compare" }),
      h("span", { text: "Status" }),
      h("span", { text: "Routes" }),
      h("span", { text: "Started" }),
    ),
    sorted.map((run) => {
      const tone = runTone(run);
      const live = isLive(run);
      return h(
        "div",
        {
          class: "run-row st-" + tone,
          role: "listitem",
          tabindex: "0",
          "data-run": run.id,
          testid: "rt-run-row",
          onclick: () => onOpen(run.id),
          onkeydown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpen(run.id);
            }
          },
        },
        h(
          "span",
          { class: "rr-target" },
          h("b", { text: targetTitle(run) }),
          h("span", { class: "mono dim", text: " " + shortSha(run.target_sha) }),
        ),
        h("span", { class: "rr-repo", text: repoName(run.repo_path) }),
        h("span", { class: "rr-compare mono dim", text: compareLabel(run) }),
        h(
          "span",
          { class: "rr-status c-" + tone, testid: "rt-run-status" },
          live ? h("span", { class: "pulse" }) : null,
          runStatusLabel(run),
        ),
        h("span", { class: "rr-proven", text: provenCaption(run.counts) }),
        h("span", { class: "rr-age dim", text: relTime(toMs(run.created_at), now) }),
      );
    }),
  );
}

// ── run view ─────────────────────────────────────────────────────────────────

function statusLabel(status) {
  if (status === "running") return [spinner(), "Running"];
  return [(STATUS[status] || { label: status }).label];
}

function routeRow(r, prev, onSelect) {
  const color = (STATUS[r.status] || STATUS.untested).color;
  const inline = h("span", { class: "pinline" });
  const cells = PROOF_KINDS.map((k) => {
    const st = r.proofs ? r.proofs[k] : null;
    if (!st) return h("td", { class: "pk nil", "data-kind": k }, h("span", { "aria-hidden": "true", text: "·" }));
    const pop = prev && prev.proofs && prev.proofs[k] !== st && st !== "running";
    const mk = () =>
      h(
        "span",
        {
          class: "ic p-" + st + (pop ? " pop" : ""),
          title: proofTitle(k, st),
          role: "img",
          "aria-label": proofTitle(k, st),
          "data-kind": k,
          "data-state": st,
        },
        proofIcon(k),
      );
    inline.appendChild(mk());
    return h("td", { class: "pk", "data-kind": k }, mk());
  });
  const tr = h(
    "tr",
    {
      class: "row st-" + color,
      "data-r": r.id,
      "data-status": r.status,
      tabindex: "0",
      testid: "rt-route-row",
      onclick: () => onSelect(r.id),
      onkeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(r.id);
        }
      },
    },
    h(
      "td",
      { class: "route" },
      h("div", { class: "t", text: r.title }),
      h("div", {
        class: "sub",
        text:
          r.id +
          " · " +
          (ENTRY_LABELS[r.entry_kind] || r.entry_kind) +
          " · " +
          (r.hops || []).length +
          ((r.hops || []).length === 1 ? " step, " : " steps, ") +
          changedHops(r) +
          " changed",
      }),
      inline.childNodes.length ? inline : null,
    ),
    cells,
    h("td", { class: "st c-" + color, testid: "rt-route-status" }, statusLabel(r.status)),
  );
  return tr;
}

function symbolRow(s, onSelect) {
  const st = symbolState(s);
  const mark =
    st === "tracing"
      ? spinner("grey")
      : st === "mapped"
        ? h("span", { class: "c-green", "aria-hidden": "true", text: "✓" })
        : st === "unmapped"
          ? h("span", { class: "c-red", "aria-hidden": "true", text: "!" })
          : h("span", { class: "nil", "aria-hidden": "true", text: "·" });
  let right;
  if (st === "tracing") right = h("span", { class: "dim", text: "tracing callers…" });
  else if (st === "mapped")
    right = (s.route_ids || []).map((id) =>
      h("button", {
        class: "tagr mono",
        type: "button",
        text: id,
        title: "Show " + id,
        onclick: () => onSelect(id),
      }),
    );
  else if (st === "unmapped")
    right = s.acknowledged
      ? h("span", { class: "dim", text: "no route · accepted: " + s.acknowledged.reason })
      : h("span", { text: "no route found" });
  else right = h("span", { class: "dim", text: "queued" });
  return h(
    "div",
    { class: "sym " + st, "data-s": s.id, "data-state": st, testid: "rt-symbol" },
    h("span", { class: "sym-mark" }, mark),
    h(
      "span",
      { class: "sym-name" },
      h("span", { class: "mono chg", text: s.name }),
      " ",
      h("span", { class: "sub mono", text: s.file + (s.line ? ":" + s.line : "") }),
      s.side === "base" ? h("span", { class: "sub", text: " · removed" }) : null,
    ),
    h("span", { class: "sym-right" }, right),
  );
}

function detailPanel(r) {
  if (!r) return [h("div", { class: "dim", text: "Select a route to see its code path and tests." })];
  const color = (STATUS[r.status] || STATUS.untested).color;
  const out = [
    h("div", { class: "sub", text: r.id + " · " + (ENTRY_LABELS[r.entry_kind] || r.entry_kind) }),
    h("h3", { text: r.title }),
    r.key && r.key !== r.title ? h("div", { class: "sub mono", text: r.key }) : null,
    h("div", { class: "d-status c-" + color, testid: "rt-detail-status" }, statusLabel(r.status)),
  ];
  if (r.issue) {
    out.push(h("div", { class: "lbl", text: "Issue" }));
    out.push(
      h(
        "div",
        { class: "issue", testid: "rt-detail-issue" },
        h("div", { class: "issue-sum", text: r.issue.summary }),
        r.issue.file
          ? h("div", { class: "sub mono", text: r.issue.file + (r.issue.line ? ":" + r.issue.line : "") })
          : null,
        r.issue.detail ? h("div", { class: "issue-detail", text: r.issue.detail }) : null,
      ),
    );
  }
  out.push(h("div", { class: "lbl", text: "Code path" }));
  out.push(
    h(
      "div",
      { class: "path c-" + color },
      (r.hops || []).map((hp) =>
        h(
          "div",
          { class: "step" + (hp.changed ? " changed" : "") },
          h("div", { class: "rail" }, h("b"), h("i")),
          h(
            "div",
            { class: "x" },
            h("span", { class: "mono" + (hp.changed ? " chg" : ""), text: hp.name }),
            hp.changed ? h("span", { class: "sub chg", text: " changed" }) : null,
            hp.file ? h("div", { class: "sub mono", text: hp.file + (hp.line ? ":" + hp.line : "") }) : null,
          ),
        ),
      ),
    ),
  );
  out.push(h("div", { class: "lbl", text: "Tests" }));
  if (!r.tests || !r.tests.length) out.push(h("div", { class: "dim", text: "None yet." }));
  else
    out.push(
      h(
        "div",
        { class: "tests" },
        r.tests.map((t) => {
          const ts = TEST_STATE[t.state] || { label: t.state, color: "dim" };
          return h(
            "div",
            { class: "test", "data-t": t.id, testid: "rt-test" },
            h(
              "div",
              { class: "test-top" },
              h("span", { class: "mono test-name", text: t.name }),
              h(
                "span",
                { class: "c-" + ts.color, testid: "rt-test-state" },
                t.state === "running" ? spinner() : null,
                ts.label,
              ),
            ),
            h("div", {
              class: "sub",
              text:
                t.id +
                " · " +
                t.kind +
                " · proves " +
                (t.proofs || []).map((p) => PROOF_LABELS[p] || p).join(", ") +
                (t.commit ? " · at " + shortSha(t.commit) : ""),
            }),
            t.command ? h("div", { class: "sub mono cmd", text: t.command }) : null,
            t.evidence
              ? h(
                  "details",
                  { class: "evidence" },
                  h("summary", { text: "Evidence" }),
                  h("pre", { class: "mono", text: t.evidence }),
                )
              : null,
          );
        }),
      ),
    );
  return out;
}

const FEED_SHOWN = 12;

/** The run view. `actions`: onBack, onOpenSession(id), onCancel(id),
 * onDelete(id). Returns {el, update(data), ui}. */
export function createRunView(actions) {
  const ui = { selected: null, filters: { untested: true, planned: true, proven: true, issue: true }, symbolsOpen: null, feedAll: false };
  let data = null;
  let first = true;
  const rows = new Map(); // route id → {sig, el, route}
  const syms = new Map(); // symbol id → {sig, el}
  const seenActivity = new Set();
  let detailKey = null;
  let confirmDelete = false;
  let actionsKey = null;

  const select = (id) => {
    ui.selected = id;
    paintSelection();
    paintDetail(true);
  };

  // persistent skeleton
  const title = h("h1", { testid: "rt-run-title" });
  const meta = h("span", { class: "dim head-meta" });
  const pulse = h("span", { class: "pulse" });
  const word = h("b", { testid: "rt-live-word" });
  const nowEl = h("span", { class: "dim now", testid: "rt-now" });
  const phases = h("span", { class: "phases", testid: "rt-phases" });
  const liveActions = h("span", { class: "live-actions" });
  const notice = h("div", { class: "notice-wrap" });
  const big = h("div", { class: "big", testid: "rt-headline" });
  const barParts = ["proven", "issue", "planned", "untested"].map((b) => h("i", { class: "bg-" + STATUS[b].color }));
  const bar = h("div", { class: "bar", "aria-hidden": "true" }, barParts);
  const filters = h("div", { class: "filters", role: "group", "aria-label": "Filter routes by status" });
  const reasons = h("div", { class: "reasons dim", testid: "rt-reasons" });
  const symSum = h("span", { class: "dim", testid: "rt-symsum" });
  const symList = h("div", { class: "syms" });
  const symBox = h(
    "details",
    { class: "symbox", testid: "rt-symbols" },
    h("summary", null, h("span", { class: "car", "aria-hidden": "true", text: "›" }), h("b", { text: "Changed code" }), symSum),
    symList,
  );
  symBox.addEventListener("toggle", () => {
    if (!data) return;
    const auto = !data.run.mapping_done;
    // Only a user toggle that differs from the automatic state is remembered.
    if (symBox.open !== (ui.symbolsOpen === null ? auto : ui.symbolsOpen)) ui.symbolsOpen = symBox.open;
  });
  const thead = h(
    "thead",
    null,
    h(
      "tr",
      null,
      h("th", { class: "route", text: "Route" }),
      PROOF_KINDS.map((k) => h("th", { class: "pk", text: PROOF_LABELS[k] })),
      h("th", { class: "st", text: "Status" }),
    ),
  );
  const tbody = h("tbody");
  const emptyRow = h(
    "tr",
    { class: "empty-row" },
    h("td", { colspan: "8", class: "dim", text: "Routes appear here as the planner finds them." }),
  );
  const table = h("table", { class: "routes", testid: "rt-routes" }, thead, tbody);
  const feed = h("div", { class: "feed", testid: "rt-activity" });
  const feedMore = h("button", {
    class: "linkbtn",
    type: "button",
    onclick: () => {
      ui.feedAll = !ui.feedAll;
      paintFeed(false);
    },
  });
  const detail = h("aside", { class: "detail", testid: "rt-detail", "aria-live": "polite" });

  const el = h(
    "div",
    { class: "run", testid: "rt-run" },
    h(
      "div",
      { class: "crumbs" },
      h("button", { class: "linkbtn", type: "button", onclick: actions.onBack, testid: "rt-back" }, icon("back"), "All runs"),
    ),
    h("div", { class: "head" }, title, meta),
    h("div", { class: "live", testid: "rt-live" }, pulse, word, nowEl, phases, liveActions),
    notice,
    h("div", { class: "verdict" }, big, bar, filters),
    reasons,
    h(
      "div",
      { class: "grid" },
      h(
        "div",
        { class: "main" },
        symBox,
        h("div", { class: "table-wrap" }, table),
        h("div", { class: "act" }, h("div", { class: "lbl", text: "Activity" }), feed, feedMore),
      ),
      detail,
    ),
  );

  function paintHead() {
    const run = data.run;
    title.textContent = targetTitle(run);
    meta.replaceChildren(
      repoName(run.repo_path) + " · ",
      h("span", { class: "mono", text: compareLabel(run) }),
      " · " + modeLabel(run.mode),
    );
    const live = isLive(run);
    pulse.className = "pulse" + (live ? "" : run.status === "failed" ? " failed" : " idle");
    word.textContent = liveWord(run);
    nowEl.textContent = run.now || "";
    phases.replaceChildren();
    phaseSteps(run).forEach((p, i) => {
      if (i) phases.appendChild(h("span", { class: "sep", "aria-hidden": "true", text: "›" }));
      phases.appendChild(
        h("b", { class: p.state, "data-phase": p.id, "data-state": p.state }, p.state === "done" ? "✓ " : null, p.label),
      );
    });
    // The buttons are rebuilt only when what they act on changes, so a
    // refetch never swaps a button out from under a click.
    const actKey = run.id + "|" + (run.session_id || "") + "|" + live;
    if (actKey !== actionsKey) {
      actionsKey = actKey;
      confirmDelete = false;
      liveActions.replaceChildren();
      append(liveActions, [
        run.session_id
          ? h(
              "button",
              {
                class: "btn",
                type: "button",
                testid: "rt-open-session",
                onclick: () => actions.onOpenSession(run.session_id),
              },
              icon("session"),
              "Open planner session",
            )
          : null,
        live
          ? h("button", { class: "btn", type: "button", testid: "rt-cancel", onclick: () => actions.onCancel(run.id) }, "Cancel run")
          : h(
              "button",
              {
                class: "btn" + (confirmDelete ? " danger" : ""),
                type: "button",
                testid: "rt-delete",
                // Two clicks delete; the button changes in place (a repaint
                // here would drop focus and fire blur mid-click).
                onclick: (e) => {
                  const btn = e.currentTarget;
                  if (!confirmDelete) {
                    confirmDelete = true;
                    btn.textContent = "Click again to delete";
                    btn.classList.add("danger");
                    return;
                  }
                  actions.onDelete(run.id);
                },
                onblur: (e) => {
                  confirmDelete = false;
                  e.currentTarget.textContent = "Delete run";
                  e.currentTarget.classList.remove("danger");
                },
              },
              confirmDelete ? "Click again to delete" : "Delete run",
            ),
      ]);
    }
    const notes = [];
    if (run.status === "failed")
      notes.push(h("div", { class: "err", role: "alert", testid: "rt-run-error" }, h("b", { text: "Run failed. " }), run.error || ""));
    if (run.status === "failed" || run.status === "cancelled")
      notes.push(
        h("div", {
          class: "note dim",
          text:
            "The planner's worktree may remain at " +
            (run.repo_path || "").replace(/\/+$/, "") +
            "/release-testing-worktrees/" +
            run.id +
            "; the next run's planner removes it.",
        }),
      );
    if (run.summary)
      notes.push(h("div", { class: "summary" }, h("div", { class: "lbl", text: "Planner summary" }), h("div", { class: "summary-text", text: run.summary })));
    notice.replaceChildren(...notes);
  }

  function paintVerdict() {
    const { run, verdict, routes } = data;
    const hl = headline(run, verdict, routes.length);
    big.className = "big" + (hl.tone ? " c-" + hl.tone : "");
    big.replaceChildren(hl.word, h("span", { class: "big-detail", text: " · " + hl.detail }));
    const n = bucketCounts(run.counts);
    ["proven", "issue", "planned", "untested"].forEach((b, i) => {
      barParts[i].style.flexGrow = String(n[b]);
    });
    filters.replaceChildren(
      ...BUCKETS.map((b) =>
        h(
          "button",
          {
            class: "f" + (ui.filters[b] ? "" : " off"),
            type: "button",
            "aria-pressed": String(!!ui.filters[b]),
            "data-f": b,
            testid: "rt-filter-" + b,
            title: (ui.filters[b] ? "Hide " : "Show ") + STATUS[b].label.toLowerCase() + " routes",
            onclick: () => {
              ui.filters[b] = !ui.filters[b];
              paintVerdict();
              paintFilter();
            },
          },
          h("i", { class: "dot " + STATUS[b].color }),
          n[b] + " " + STATUS[b].label,
        ),
      ),
    );
    reasons.textContent = verdict && !verdict.ready && verdict.reasons ? verdict.reasons.join(" · ") : "";
  }

  function paintSymbols() {
    const { run, symbols, routes } = data;
    const open = ui.symbolsOpen === null ? !run.mapping_done : ui.symbolsOpen;
    if (symBox.open !== open) symBox.open = open;
    const reading = run.phase === "diff" && isLive(run);
    const noneText = reading ? "Reading the diff…" : isLive(run) ? "No changed symbols reported yet." : "No changed symbols reported.";
    symSum.textContent = symbols.length ? symbolSummary(symbols, routes.length) : reading ? "Reading the diff…" : "";
    const keep = new Set();
    const order = [];
    for (const s of symbols) {
      keep.add(s.id);
      const sig = symbolSignature(s);
      const old = syms.get(s.id);
      if (old && old.sig === sig) {
        order.push(old.el);
        continue;
      }
      const node = symbolRow(s, select);
      if (!first) node.classList.add("flash");
      syms.set(s.id, { sig, el: node });
      order.push(node);
    }
    for (const id of Array.from(syms.keys())) if (!keep.has(id)) syms.delete(id);
    if (!symbols.length) order.push(h("div", { class: "dim sym-empty", text: noneText }));
    reconcile(symList, order);
  }

  function paintRows() {
    const keep = new Set();
    const order = [];
    for (const r of data.routes) {
      keep.add(r.id);
      const sig = routeSignature(r);
      const old = rows.get(r.id);
      if (old && old.sig === sig) {
        old.route = r;
        order.push(old.el);
        continue;
      }
      const node = routeRow(r, old ? old.route : null, select);
      if (!first) node.classList.add("flash");
      rows.set(r.id, { sig, el: node, route: r });
      order.push(node);
    }
    for (const id of Array.from(rows.keys())) if (!keep.has(id)) rows.delete(id);
    if (!data.routes.length) order.push(emptyRow);
    reconcile(tbody, order);
    paintFilter();
    paintSelection();
  }

  function paintFilter() {
    let shown = 0;
    for (const { el: row, route } of rows.values()) {
      const vis = !!ui.filters[bucketOf(route.status)];
      row.hidden = !vis;
      if (vis) shown++;
    }
    let msg = tbody.querySelector(".filtered-row");
    if (data.routes.length && !shown) {
      if (!msg) {
        msg = h("tr", { class: "filtered-row" }, h("td", { colspan: "8", class: "dim", text: "No route matches the status filter." }));
        tbody.appendChild(msg);
      }
    } else if (msg) msg.remove();
  }

  function paintSelection() {
    for (const [id, { el: row }] of rows) {
      const on = id === ui.selected;
      row.classList.toggle("sel", on);
      row.setAttribute("aria-selected", String(on));
    }
  }

  function paintDetail(force) {
    const r = data.routes.find((x) => x.id === ui.selected) || null;
    const key = r ? r.id + "#" + detailSignature(r) : "none";
    if (!force && key === detailKey) return;
    // Keep open evidence blocks open across a rebuild of the same route.
    const openEv = new Set(
      Array.from(detail.querySelectorAll(".test")).filter((t) => t.querySelector("details[open]")).map((t) => t.getAttribute("data-t")),
    );
    const sameRoute = detailKey && r && detailKey.startsWith(r.id + "#");
    detailKey = key;
    detail.replaceChildren();
    append(detail, detailPanel(r));
    if (sameRoute)
      for (const t of detail.querySelectorAll(".test")) {
        if (openEv.has(t.getAttribute("data-t"))) {
          const d = t.querySelector("details");
          if (d) d.open = true;
        }
      }
  }

  function paintFeed(markNew) {
    const items = data.activity || [];
    const shown = ui.feedAll ? items : items.slice(0, FEED_SHOWN);
    feed.replaceChildren();
    if (!items.length) feed.appendChild(h("div", { class: "dim", text: "Waiting for the first result…" }));
    for (const a of shown) {
      const key = a.at + "|" + a.text;
      const fresh = markNew && !first && !seenActivity.has(key);
      feed.appendChild(
        h(
          "div",
          { class: "ev" + (fresh ? " flash" : ""), testid: "rt-activity-line" },
          h("span", { class: "dim mono", text: clock(a.at) }),
          h("span", null, h("i", { class: "dot sm " + activityColor(a.status) }), a.text),
        ),
      );
    }
    for (const a of items) seenActivity.add(a.at + "|" + a.text);
    feedMore.hidden = items.length <= FEED_SHOWN;
    feedMore.textContent = ui.feedAll ? "Show fewer" : "Show all " + items.length;
  }

  function update(next) {
    data = {
      run: next.run,
      verdict: next.verdict,
      symbols: Array.isArray(next.symbols) ? next.symbols : [],
      routes: Array.isArray(next.routes) ? next.routes : [],
      activity: Array.isArray(next.activity) ? next.activity : [],
    };
    ui.selected = keepSelection(ui.selected, data.routes);
    paintHead();
    paintVerdict();
    paintSymbols();
    paintRows();
    paintDetail(false);
    paintFeed(true);
    first = false;
  }

  return { el, update, ui, select, runId: () => (data ? data.run.id : null) };
}

/** Make `parent`'s children exactly `nodes`, in order, moving only what is
 * out of place (unchanged nodes stay attached, so focus and animations
 * survive). */
export function reconcile(parent, nodes) {
  const want = new Set(nodes);
  for (const c of Array.from(parent.children)) if (!want.has(c) && !c.classList.contains("filtered-row")) c.remove();
  let ref = parent.firstChild;
  for (const n of nodes) {
    if (n === ref) {
      ref = ref.nextSibling;
      continue;
    }
    parent.insertBefore(n, ref);
  }
}
