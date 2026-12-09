// Views: the runs list and the run view. The run view is built once per open
// run and then patched in place on every refetch: rows, symbols and activity
// lines are keyed by id, an element is rebuilt only when what it shows
// changed, and only those get the one-shot flash. So the selected route,
// the scroll position, focus and running spinners survive a redraw.

import { append, combobox, h, icon, proofIcon, spinner } from "./dom.js";
import {
  BUCKETS,
  ENTRY_LABELS,
  PROOF_KINDS,
  PROOF_LABELS,
  STATUS,
  TEST_STATE,
  activityColor,
  askTestMessage,
  bucketCounts,
  bucketOf,
  canAccept,
  cardPath,
  changedHops,
  clock,
  compareLabel,
  detailSignature,
  followTarget,
  headline,
  isLive,
  keepSelection,
  liveWord,
  modeLabel,
  phaseSteps,
  plannerAction,
  plannerBlockReason,
  proofTitle,
  provenCaption,
  relTime,
  repoName,
  retestMessage,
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

/** `ack`: the accept-with-a-reason state of this symbol, or null.
 * {open, busy, error, draft, onOpen(id), onCancel(), onDraft(text),
 * onSubmit(id, reason)}. */
function symbolRow(s, onSelect, ack) {
  const st = symbolState(s);
  const mark =
    st === "tracing"
      ? spinner("grey")
      : st === "mapped"
        ? h("span", { class: "c-green", "aria-hidden": "true", text: "✓" })
        : st === "unmapped"
          ? h("span", { class: s.acknowledged ? "dim" : "c-red", "aria-hidden": "true", text: s.acknowledged ? "✓" : "!" })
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
  else if (st === "unmapped") {
    if (s.acknowledged)
      right = h("span", { class: "dim", testid: "rt-accepted", text: "no route · accepted: " + s.acknowledged.reason });
    else if (ack && ack.open) right = h("span", { class: "c-red", text: "no route found" });
    else
      right = [
        h("span", { class: "c-red", text: "no route found" }),
        canAccept(s) && ack
          ? h(
              "button",
              {
                class: "btn sm",
                type: "button",
                testid: "rt-accept",
                title: "Accept that this change needs no route, with a reason",
                onclick: () => ack.onOpen(s.id),
              },
              "Accept",
            )
          : null,
      ];
  } else right = h("span", { class: "dim", text: "queued" });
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
    st === "unmapped" && !s.acknowledged && ack && ack.open ? ackForm(s, ack) : null,
  );
}

/** Inline form: the one free-text field on the page, the owner's reason. */
function ackForm(s, ack) {
  const input = h("input", {
    class: "input",
    type: "text",
    maxlength: "300",
    value: ack.draft || "",
    placeholder: "Why does this change need no route?",
    "aria-label": "Reason for accepting " + s.name + " with no route",
    testid: "rt-accept-reason",
  });
  const submit = h(
    "button",
    { class: "btn pri", type: "submit", testid: "rt-accept-submit", disabled: ack.busy || !(ack.draft || "").trim() },
    ack.busy ? "Accepting…" : "Accept",
  );
  input.addEventListener("input", () => {
    ack.onDraft(input.value);
    submit.disabled = ack.busy || !input.value.trim();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      ack.onCancel();
    }
  });
  const form = h(
    "form",
    { class: "ack-form", testid: "rt-accept-form", novalidate: true },
    h("div", { class: "sub", text: "Accepting lets the verdict turn Ready without a route for " + s.name + "." }),
    h(
      "div",
      { class: "ack-row" },
      input,
      submit,
      h("button", { class: "btn", type: "button", testid: "rt-accept-cancel", onclick: () => ack.onCancel() }, "Cancel"),
    ),
    ack.error ? h("div", { class: "err", role: "alert", testid: "rt-accept-error", text: ack.error }) : null,
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (v && !ack.busy) ack.onSubmit(s.id, v);
  });
  return form;
}

/** One line per route on the Paths tab: entry point to data, colored by
 * status, changed steps in purple. */
function laneRow(r, onOpen) {
  const color = (STATUS[r.status] || STATUS.untested).color;
  const chain = h(
    "div",
    { class: "chain mono c-" + color },
    h("span", { class: "node entry", text: ENTRY_LABELS[r.entry_kind] || r.entry_kind }),
  );
  for (const hp of r.hops || []) {
    chain.appendChild(h("span", { class: "seg" + (r.status === "untested" ? " dash" : ""), "aria-hidden": "true" }));
    const where = hp.file ? hp.file + (hp.line ? ":" + hp.line : "") : "";
    chain.appendChild(
      h("span", {
        class: "node" + (hp.changed ? " chg" : ""),
        title: (where ? hp.name + " · " + where : hp.name) + (hp.changed ? " · changed by this commit" : ""),
        text: hp.name,
      }),
    );
  }
  const label = (STATUS[r.status] || { label: r.status }).label;
  return h(
    "div",
    {
      class: "lane st-" + color,
      role: "button",
      tabindex: "0",
      "data-r": r.id,
      "data-status": r.status,
      testid: "rt-lane",
      "aria-label": r.id + " " + r.title + ", " + label + ", open the route",
      onclick: () => onOpen(r.id),
      onkeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(r.id);
        }
      },
    },
    h(
      "div",
      { class: "lane-head" },
      h("div", { class: "t" }, h("i", { class: "dot " + color }), h("span", { text: r.title })),
      h("div", { class: "sub" }, r.id + " · ", h("span", { class: "c-" + color }, r.status === "running" ? spinner() : null, label)),
    ),
    chain,
  );
}

function laneSignature(r) {
  return JSON.stringify([r.status, r.title, r.entry_kind, r.hops]);
}

/** A button that asks once more before it acts: the first click arms it
 * ("Click again to …"), the second acts, leaving it disarms it. It changes in
 * place: a repaint would drop focus and fire blur mid-click. */
function confirmButton({ label, confirmLabel, testid, onConfirm }) {
  let armed = false;
  const btn = h("button", { class: "btn", type: "button", testid, text: label });
  const disarm = () => {
    armed = false;
    btn.textContent = label;
    btn.classList.remove("danger");
  };
  btn.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      btn.textContent = confirmLabel;
      btn.classList.add("danger");
      return;
    }
    disarm();
    onConfirm();
  });
  btn.addEventListener("blur", disarm);
  return btn;
}

/** The app URL of a card, absolute against the page's own URL (the sandboxed
 * frame's origin is opaque, its href is not). */
function cardUrl(card) {
  try {
    return new URL(cardPath(card), window.location.href).href;
  } catch (_e) {
    return cardPath(card);
  }
}

function copyText(text) {
  const ta = h("textarea", { class: "copy-buf", readonly: true, "aria-hidden": "true" });
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_e) {
    ok = false;
  }
  ta.remove();
  return ok;
}

/** The card made from a route's issue: where it went and its link. The link
 * is shown and copied, not opened: this frame is sandboxed without
 * allow-same-origin, a tab it opens inherits that sandbox, and the app then
 * loads blank (core answers its `Origin: null` asset requests with 403), while
 * no host message navigates the app to a card. */
function cardMade(card) {
  const url = cardUrl(card);
  const status = h("span", { class: "sub copy-status", "aria-live": "polite" });
  return h(
    "div",
    { class: "card-made", testid: "rt-card-made" },
    h("span", { class: "c-green", "aria-hidden": "true", text: "✓ " }),
    "Card created in " + card.project_name + ": ",
    h("b", { testid: "rt-card-title", text: card.title }),
    h(
      "div",
      { class: "card-url" },
      h("span", { class: "mono sub", testid: "rt-card-link", title: "Card link: select or copy it, then open it in the app", text: url }),
      h(
        "button",
        {
          class: "linkbtn",
          type: "button",
          testid: "rt-card-copy",
          onclick: () => {
            status.textContent = copyText(url) ? "Link copied" : "Select the link to copy it";
          },
        },
        "Copy link",
      ),
      status,
    ),
    h("div", { class: "sub", text: "Also on the " + card.project_name + " board after its next refresh." }),
  );
}

/** `ctx`: {run, block (why planner actions are off, or null), sent (what was
 * last sent for this route), busy ("<route id>:<kind>" in flight), error,
 * onAsk(r), onRetest(r), onCard(r)}. */
function plannerButton(r, ctx) {
  const kind = plannerAction(r);
  if (!kind) return null;
  const busy = ctx.busy === r.id + ":" + kind;
  return h(
    "button",
    {
      class: "btn",
      type: "button",
      testid: kind === "ask" ? "rt-ask-test" : "rt-retest",
      disabled: !!ctx.block || busy,
      "aria-describedby": ctx.block ? "rt-planner-why" : null,
      onclick: () => (kind === "ask" ? ctx.onAsk(r) : ctx.onRetest(r)),
    },
    busy ? spinner() : null,
    busy ? "Sending…" : kind === "ask" ? "Ask planner for a test" : "Retest",
  );
}

function plannerNotes(r, ctx) {
  const out = [];
  if (ctx.block && plannerAction(r)) out.push(h("div", { class: "why sub", id: "rt-planner-why", testid: "rt-planner-why", text: ctx.block }));
  if (ctx.error) out.push(h("div", { class: "err", role: "alert", testid: "rt-action-error", text: ctx.error }));
  if (ctx.sent)
    out.push(
      h("div", {
        class: "sub sent",
        testid: "rt-sent",
        text: (ctx.sent.kind === "ask" ? "Asked the planner for a test" : "Asked the planner to retest") + " at " + clock(ctx.sent.at) + ".",
      }),
    );
  return out;
}

function detailPanel(r, ctx) {
  if (!r) return [h("div", { class: "dim", text: "Select a route to see its code path and tests." })];
  const color = (STATUS[r.status] || STATUS.untested).color;
  const kind = plannerAction(r);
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
    out.push(
      h(
        "div",
        { class: "d-actions" },
        r.issue_card
          ? null
          : h("button", { class: "btn", type: "button", testid: "rt-create-card", onclick: () => ctx.onCard(r) }, "Create card"),
        kind === "retest" ? plannerButton(r, ctx) : null,
      ),
    );
    if (r.issue_card) out.push(cardMade(r.issue_card));
    if (kind === "retest") out.push(...plannerNotes(r, ctx));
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
  if (!r.tests || !r.tests.length) {
    out.push(h("div", { class: "dim", text: "None yet." }));
    out.push(h("div", { class: "d-actions" }, plannerButton(r, ctx)));
    out.push(...plannerNotes(r, ctx));
  } else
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
  if (!r.issue && kind === "retest") {
    out.push(h("div", { class: "d-actions" }, plannerButton(r, ctx)));
    out.push(...plannerNotes(r, ctx));
  }
  return out;
}

/** The issue-card dialog: a searchable project dropdown, then Create card.
 * `deps`: {route, loadProjects() → Promise<projects>, create(projectId) →
 * Promise, onClose()}. Returns {el, close}. */
function cardDialog(deps) {
  const r = deps.route;
  const st = { projects: null, value: null, error: null, busy: false };
  const opener = document.activeElement;
  const box = h("div", {
    class: "dialog",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "rt-dlg-title",
    testid: "rt-card-dialog",
  });
  const overlay = h("div", { class: "overlay" }, box);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay && !st.busy) close();
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && !st.busy) {
      e.preventDefault();
      close();
    }
  });
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    overlay.remove();
    if (opener && opener.isConnected && opener.focus) opener.focus();
    deps.onClose();
  }
  async function submit() {
    if (!st.value || st.busy) return;
    st.busy = true;
    st.error = null;
    render();
    try {
      await deps.create(st.value);
      close();
    } catch (e) {
      st.busy = false;
      st.error = String((e && e.message) || e);
      render();
    }
  }
  function render() {
    const items = (st.projects || []).map((p) => ({
      value: p.id,
      label: p.name,
      sub: p.status && p.status !== "active" ? p.status : "",
    }));
    const create = h(
      "button",
      { class: "btn pri", type: "button", testid: "rt-card-create", disabled: !st.value || st.busy, onclick: submit },
      st.busy ? "Creating…" : "Create card",
    );
    // append(), not replaceChildren(): it skips the nulls of absent parts.
    box.replaceChildren();
    append(box, [
      h("h2", { id: "rt-dlg-title", text: "Create a card from this issue" }),
      h("div", { class: "sub", text: r.id + " · " + r.title }),
      h("div", { class: "issue dlg-issue" }, h("div", { class: "issue-sum", text: r.issue ? r.issue.summary : "" })),
      h(
        "div",
        { class: "field" },
        h("label", { for: "rt-project", text: "Project" }),
        st.projects === null
          ? h("div", { class: "dim", text: st.error ? "Could not load the projects." : "Loading projects…" })
          : combobox({
              id: "rt-project",
              testid: "rt-project",
              items,
              value: st.value,
              placeholder: "Search projects…",
              empty: "No projects yet",
              disabled: st.busy,
              onChange: (v) => {
                st.value = v;
                render();
                const btn = box.querySelector('[data-testid="rt-card-create"]');
                if (btn) btn.focus();
              },
            }),
      ),
      h("p", {
        class: "sub dlg-note",
        text: "The card's title is the issue summary. Its description holds the route, its code path, the failing test and its evidence.",
      }),
      st.error ? h("div", { class: "err", role: "alert", testid: "rt-card-error", text: st.error }) : null,
      h(
        "div",
        { class: "dlg-actions" },
        create,
        h("button", { class: "btn", type: "button", testid: "rt-card-cancel", disabled: st.busy, onclick: close }, "Cancel"),
      ),
    ]);
  }
  render();
  document.body.appendChild(overlay);
  const cancelBtn = box.querySelector('[data-testid="rt-card-cancel"]');
  if (cancelBtn) cancelBtn.focus();
  deps
    .loadProjects()
    .then((list) => {
      if (closed) return;
      st.projects = Array.isArray(list) ? list : [];
      if (st.projects.length === 1) st.value = st.projects[0].id;
      render();
      const input = box.querySelector('[data-testid="rt-project"]');
      if (input && !st.value) input.focus();
    })
    .catch((e) => {
      if (closed) return;
      st.error = String((e && e.message) || e);
      render();
    });
  return { el: overlay, close };
}

const FEED_SHOWN = 12;

/** The run view. `actions`: onBack, onOpenSession(id), onCancel(id),
 * onDelete(id), onRunAgain(run), and the step 5 actions, each returning a
 * promise that rejects with the server's error: onMessage(runId, text),
 * onAck(runId, symbolId, reason), loadProjects(), onIssueCard(runId,
 * routeId, projectId). Returns {el, update(data), ui, select}. */
export function createRunView(actions) {
  const ui = {
    selected: null,
    filters: { untested: true, planned: true, proven: true, issue: true },
    symbolsOpen: null,
    feedAll: false,
    tab: "routes",
    // Follow: off by default; when on, the side panel selects the route the
    // planner last changed. A route the user picks turns it off.
    follow: false,
    // accept-with-a-reason form: open symbol id, draft text, busy, error
    ack: { open: null, draft: "", busy: false, error: null },
    // planner messages: in flight ("<route id>:<kind>"), last sent per route,
    // last error per route
    busy: null,
    sent: {},
    errors: {},
  };
  let data = null;
  let sessionGone = false;
  let first = true;
  const rows = new Map(); // route id → {sig, el, route}
  const lanes = new Map(); // route id → {sig, el, route}
  const syms = new Map(); // symbol id → {sig, el}
  const seenActivity = new Set();
  let detailKey = null;
  let actionsKey = null;
  let dialog = null;

  /** A route picked by the user (row, lane or symbol tag). */
  const select = (id) => {
    ui.selected = id;
    if (ui.follow) setFollow(false);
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
  const tableWrap = h("div", { class: "table-wrap", role: "tabpanel", id: "rt-panel-routes", "aria-labelledby": "rt-tab-routes" }, table);
  const laneList = h("div", { class: "lanes", testid: "rt-lanes" });
  const laneEmpty = h("div", { class: "dim lane-empty", text: "Paths appear here as the planner finds routes." });
  const laneFiltered = h("div", { class: "dim lane-empty", text: "No route matches the status filter." });
  const pathsWrap = h(
    "div",
    { class: "paths-wrap", role: "tabpanel", id: "rt-panel-paths", "aria-labelledby": "rt-tab-paths", testid: "rt-paths" },
    h(
      "div",
      { class: "sub paths-note" },
      "One line per route, from entry point to data. ",
      h("span", { class: "chg", text: "Purple" }),
      " = code changed by this commit; a dashed line has no test.",
    ),
    laneList,
  );
  const tabBtn = (id, label) =>
    h("button", {
      class: "tab",
      type: "button",
      role: "tab",
      id: "rt-tab-" + id,
      "aria-controls": "rt-panel-" + id,
      testid: "rt-tab-" + id,
      text: label,
      onclick: () => setTab(id),
      onkeydown: (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const next = id === "routes" ? "paths" : "routes";
          setTab(next);
          tabs.querySelector("#rt-tab-" + next).focus();
        }
      },
    });
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Route views" }, tabBtn("routes", "Routes"), tabBtn("paths", "Paths"));
  const feed = h("div", { class: "feed", testid: "rt-activity" });
  const feedMore = h("button", {
    class: "linkbtn",
    type: "button",
    onclick: () => {
      ui.feedAll = !ui.feedAll;
      paintFeed(false);
    },
  });
  const followBtn = h(
    "button",
    {
      class: "toggle",
      type: "button",
      role: "switch",
      "aria-checked": "false",
      testid: "rt-follow",
      title: "When on, the panel shows the route the planner changed last. Picking a route turns it off.",
      onclick: () => setFollow(!ui.follow),
    },
    h("span", { class: "track", "aria-hidden": "true" }, h("span", { class: "knob" })),
    "Follow planner",
  );
  const detailBody = h("div", { class: "detail-body", testid: "rt-detail-body" });
  const detail = h(
    "aside",
    { class: "detail", testid: "rt-detail" },
    h("div", { class: "detail-bar" }, followBtn),
    h("div", { "aria-live": "polite" }, detailBody),
  );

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
        tabs,
        tableWrap,
        pathsWrap,
        h("div", { class: "act" }, h("div", { class: "lbl", text: "Activity" }), feed, feedMore),
      ),
      detail,
    ),
  );

  function setTab(id) {
    ui.tab = id;
    for (const b of tabs.children) {
      const on = b.id === "rt-tab-" + id;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
      b.setAttribute("tabindex", on ? "0" : "-1");
    }
    tableWrap.hidden = id !== "routes";
    pathsWrap.hidden = id !== "paths";
  }
  setTab("routes");

  function setFollow(on) {
    ui.follow = on;
    followBtn.setAttribute("aria-checked", String(on));
    followBtn.classList.toggle("on", on);
    if (on && data) {
      const target = followTarget(data.run, data.routes);
      if (target && target !== ui.selected) {
        ui.selected = target;
        paintSelection();
        paintDetail(true);
      }
    }
  }

  /** Lane click: open the route on the Routes tab, as in the design. */
  function openFromLane(id) {
    select(id);
    setTab("routes");
    const row = rows.get(id);
    if (row && row.el.scrollIntoView) row.el.scrollIntoView({ block: "nearest" });
    // On a narrow screen the side panel sits below the table.
    if (window.innerWidth <= 920 && detail.scrollIntoView) detail.scrollIntoView({ block: "start" });
  }

  // ── actions ──

  async function sendPlanner(r, kind) {
    if (!data || ui.busy) return;
    const text = kind === "ask" ? askTestMessage(data.run, r) : retestMessage(data.run, r);
    ui.busy = r.id + ":" + kind;
    delete ui.errors[r.id];
    paintDetail(true);
    try {
      await actions.onMessage(data.run.id, text);
      ui.sent[r.id] = { kind, at: new Date().toISOString() };
    } catch (e) {
      ui.errors[r.id] = String((e && e.message) || e);
    }
    ui.busy = null;
    paintDetail(true);
  }

  function openCardDialog(r) {
    if (!data || dialog) return;
    const runId = data.run.id;
    dialog = cardDialog({
      route: r,
      loadProjects: () => actions.loadProjects(),
      create: (projectId) => actions.onIssueCard(runId, r.id, projectId),
      onClose: () => {
        dialog = null;
      },
    });
  }

  const ackCtx = {
    onOpen: (id) => {
      if (ui.ack.open !== id) ui.ack = { open: id, draft: "", busy: false, error: null };
      paintSymbols();
      const input = symList.querySelector('[data-s="' + window.CSS.escape(id) + '"] input');
      if (input) input.focus();
    },
    onCancel: () => {
      const id = ui.ack.open;
      ui.ack = { open: null, draft: "", busy: false, error: null };
      paintSymbols();
      const btn = id && symList.querySelector('[data-s="' + window.CSS.escape(id) + '"] [data-testid="rt-accept"]');
      if (btn) btn.focus();
    },
    onDraft: (text) => {
      ui.ack.draft = text;
    },
    onSubmit: async (id, reason) => {
      if (!data) return;
      ui.ack.busy = true;
      ui.ack.error = null;
      paintSymbols();
      try {
        await actions.onAck(data.run.id, id, reason);
        ui.ack = { open: null, draft: "", busy: false, error: null };
      } catch (e) {
        ui.ack.busy = false;
        ui.ack.error = String((e && e.message) || e);
      }
      paintSymbols();
    },
  };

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
        h(
          "button",
          { class: "btn", type: "button", testid: "rt-run-again", title: "Open the New Run form with this run's choices", onclick: () => actions.onRunAgain(data.run) },
          "Run again",
        ),
        live
          ? confirmButton({ label: "Cancel run", confirmLabel: "Click again to cancel", testid: "rt-cancel", onConfirm: () => actions.onCancel(run.id) })
          : confirmButton({ label: "Delete run", confirmLabel: "Click again to delete", testid: "rt-delete", onConfirm: () => actions.onDelete(run.id) }),
      ]);
    }
    const notes = [];
    if (run.status === "failed")
      notes.push(h("div", { class: "err", role: "alert", testid: "rt-run-error" }, h("b", { text: "Run failed. " }), run.error || ""));
    // A cancelled run's live line already names the worktree; say it once.
    if ((run.status === "failed" || run.status === "cancelled") && !(run.now || "").includes("/release-testing-worktrees/"))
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
    // The open form closes when its symbol can no longer be accepted.
    if (ui.ack.open && !symbols.some((s) => s.id === ui.ack.open && canAccept(s))) {
      ui.ack = { open: null, draft: "", busy: false, error: null };
    }
    const keep = new Set();
    const order = [];
    for (const s of symbols) {
      keep.add(s.id);
      const open = ui.ack.open === s.id;
      const ack = { ...ackCtx, open, busy: open && ui.ack.busy, error: open ? ui.ack.error : null, draft: open ? ui.ack.draft : "" };
      // The form's own state is part of the key; typing is not, so a
      // refetch never rebuilds a row under the cursor.
      const sig = symbolSignature(s) + (open ? "|open|" + ui.ack.busy + "|" + (ui.ack.error || "") : "");
      const old = syms.get(s.id);
      if (old && old.sig === sig) {
        order.push(old.el);
        continue;
      }
      const node = symbolRow(s, select, ack);
      // Flash only what the planner changed, not the owner's own form.
      if (!first && !(old && old.sym === symbolSignature(s))) node.classList.add("flash");
      syms.set(s.id, { sig, sym: symbolSignature(s), el: node });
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
    paintLanes();
    paintFilter();
    paintSelection();
  }

  function paintLanes() {
    const keep = new Set();
    const order = [];
    for (const r of data.routes) {
      keep.add(r.id);
      const sig = laneSignature(r);
      const old = lanes.get(r.id);
      if (old && old.sig === sig) {
        old.route = r;
        order.push(old.el);
        continue;
      }
      const node = laneRow(r, openFromLane);
      if (!first) node.classList.add("flash");
      lanes.set(r.id, { sig, el: node, route: r });
      order.push(node);
    }
    for (const id of Array.from(lanes.keys())) if (!keep.has(id)) lanes.delete(id);
    if (!data.routes.length) order.push(laneEmpty);
    reconcile(laneList, order);
  }

  function paintFilter() {
    let shown = 0;
    for (const { el: row, route } of rows.values()) {
      const vis = !!ui.filters[bucketOf(route.status)];
      row.hidden = !vis;
      if (vis) shown++;
    }
    for (const { el: lane, route } of lanes.values()) lane.hidden = !ui.filters[bucketOf(route.status)];
    let msg = tbody.querySelector(".filtered-row");
    if (data.routes.length && !shown) {
      if (!msg) {
        msg = h("tr", { class: "filtered-row" }, h("td", { colspan: "8", class: "dim", text: "No route matches the status filter." }));
        tbody.appendChild(msg);
      }
    } else if (msg) msg.remove();
    if (data.routes.length && !shown) {
      if (!laneFiltered.isConnected) laneList.appendChild(laneFiltered);
    } else laneFiltered.remove();
  }

  function paintSelection() {
    for (const [id, { el: row }] of rows) {
      const on = id === ui.selected;
      row.classList.toggle("sel", on);
      row.setAttribute("aria-selected", String(on));
    }
    for (const [id, { el: lane }] of lanes) {
      const on = id === ui.selected;
      lane.classList.toggle("sel", on);
      lane.setAttribute("aria-current", on ? "true" : "false");
    }
  }

  function detailCtx(r) {
    return {
      run: data.run,
      block: plannerBlockReason(data.run, sessionGone),
      busy: ui.busy,
      sent: r ? ui.sent[r.id] || null : null,
      error: r ? ui.errors[r.id] || null : null,
      onAsk: (x) => sendPlanner(x, "ask"),
      onRetest: (x) => sendPlanner(x, "retest"),
      onCard: (x) => openCardDialog(x),
    };
  }

  function paintDetail(force) {
    const r = data.routes.find((x) => x.id === ui.selected) || null;
    const ctx = detailCtx(r);
    const key = r
      ? r.id + "#" + detailSignature(r) + "#" + JSON.stringify([ctx.block, ctx.busy, ctx.sent, ctx.error])
      : "none";
    if (!force && key === detailKey) return;
    // Keep open evidence blocks open, and focus on the same control, across a
    // rebuild of the same route.
    const openEv = new Set(
      Array.from(detailBody.querySelectorAll(".test")).filter((t) => t.querySelector("details[open]")).map((t) => t.getAttribute("data-t")),
    );
    const focusId =
      document.activeElement && detailBody.contains(document.activeElement) ? document.activeElement.getAttribute("data-testid") : null;
    const sameRoute = detailKey && r && detailKey.startsWith(r.id + "#");
    detailKey = key;
    detailBody.replaceChildren();
    append(detailBody, detailPanel(r, ctx));
    if (sameRoute) {
      for (const t of detailBody.querySelectorAll(".test")) {
        if (openEv.has(t.getAttribute("data-t"))) {
          const d = t.querySelector("details");
          if (d) d.open = true;
        }
      }
      if (focusId) {
        const again = detailBody.querySelector('[data-testid="' + focusId + '"]');
        if (again && !again.disabled) again.focus();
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
    sessionGone = !!next.session_gone;
    // Follow selects the route the planner changed last; with Follow off the
    // selection never moves by itself (a pick by the user turns Follow off).
    if (ui.follow) {
      const target = followTarget(data.run, data.routes);
      if (target) ui.selected = target;
    }
    ui.selected = keepSelection(ui.selected, data.routes);
    paintHead();
    paintVerdict();
    paintSymbols();
    paintRows();
    paintDetail(false);
    paintFeed(true);
    first = false;
  }

  return { el, update, ui, select, setFollow, setTab, runId: () => (data ? data.run.id : null) };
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
