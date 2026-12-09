// Release Testing stylesheet, injected by main.js. Tokens mirror Peckboard's
// own design system (web/src/index.css), as PR Review's page does, so the page
// reads as part of the app. Two themes via html[data-theme]; the host passes
// ?theme=light|dark and main.js stamps it (falls back to prefers-color-scheme).
// Status colors follow PLAN.md in both themes: red no test, orange planned or
// running, green proven, blue issue found. Layout follows design/run-live.html:
// one table, no chips or boxed pills.

export const CSS = `
:root {
  --bg: #f8f9fb;
  --surface: #ffffff;
  --surface2: #f3f4f6;
  --text: #1a1d23;
  --text2: #4b5563;
  --text3: #616875;
  --faint: #c4c8cf;
  --accent: hsl(220, 72%, 50%);
  --ring: hsl(220, 72%, 30%);
  --border: #e5e7eb;
  --border-strong: #d1d5db;
  --danger: #dc2626;
  --danger-bg: #fef2f2;
  --danger-border: #fecaca;
  --st-red: #dc2626;
  --st-orange: #ea7a00;
  /* Orange text on a light surface needs a darker tone to stay readable;
     stripes, dots and icons keep the brighter one so orange never reads as
     red. */
  --st-orange-text: #b45309;
  --st-green: #059669;
  --st-blue: #1d4ed8;
  --chg: #7c3aed;
  --flash: rgba(29, 78, 216, 0.12);
  --pulse: rgba(5, 150, 105, 0.5);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.05);
  --shadow-md: 0 8px 24px rgba(0, 0, 0, 0.12);
  --font: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
  --mono: "SF Mono", "Fira Code", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace;
}
html[data-theme="light"] { color-scheme: light; }
html[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0f1117;
  --surface: #1a1d27;
  --surface2: #22252f;
  --text: #e5e7eb;
  --text2: #9ca3af;
  --text3: #8f97a5;
  --faint: #3a3f4d;
  --accent: hsl(220, 65%, 62%);
  --ring: hsl(220, 65%, 68%);
  --border: #2a2d38;
  --border-strong: #3a3d48;
  --danger: #f87171;
  --danger-bg: rgba(239, 68, 68, 0.1);
  --danger-border: rgba(239, 68, 68, 0.3);
  --st-red: #ef5350;
  --st-orange: #ff9800;
  --st-orange-text: #ff9800;
  --st-green: #4caf50;
  --st-blue: #42a5f5;
  --chg: #b39dfa;
  --flash: rgba(255, 255, 255, 0.14);
  --pulse: rgba(76, 175, 80, 0.6);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3);
  --shadow-md: 0 8px 24px rgba(0, 0, 0, 0.45);
}

* { box-sizing: border-box; }
html, body { min-height: 100%; }
body {
  margin: 0;
  font: 14px/1.5 var(--font);
  color: var(--text);
  background: var(--bg);
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
}
button, select, input { font: inherit; color: inherit; }
[hidden] { display: none !important; }
svg.ic { width: 16px; height: 16px; flex: none; vertical-align: -3px; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.dim { color: var(--text3); }
.sub { font-size: 12px; color: var(--text3); }
.nil { color: var(--faint); }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }

.c-red { color: var(--st-red); }
.c-orange { color: var(--st-orange-text); }
.c-green { color: var(--st-green); }
.c-blue { color: var(--st-blue); }
.c-chg { color: var(--chg); }
.bg-red { background: var(--st-red); }
.bg-orange { background: var(--st-orange); }
.bg-green { background: var(--st-green); }
.bg-blue { background: var(--st-blue); }

.page { max-width: 1180px; margin: 0 auto; padding: 20px 24px 64px; }
@media (max-width: 640px) { .page { padding: 14px 12px 48px; } }

.top { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.top h1 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
.top .sub { font-size: 13px; }

.btn {
  display: inline-flex; align-items: center; gap: 6px;
  background: none; border: 1px solid var(--border-strong); border-radius: 6px;
  padding: 4px 11px; cursor: pointer; white-space: nowrap; font-size: 13px;
}
.btn:hover:not(:disabled) { border-color: var(--text3); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn.pri { background: var(--text); color: var(--bg); border-color: var(--text); font-weight: 600; padding: 6px 14px; }
.btn.danger { border-color: var(--danger); color: var(--danger); }
.linkbtn {
  display: inline-flex; align-items: center; gap: 6px; background: none; border: 0; padding: 2px 0;
  color: var(--text2); cursor: pointer; font-size: 13px;
}
.linkbtn:hover { color: var(--text); }

.err {
  border: 1px solid var(--danger-border); background: var(--danger-bg); color: var(--danger);
  border-radius: 8px; padding: 10px 12px; margin-bottom: 16px; font-size: 13px; overflow-wrap: anywhere;
}
.loading { color: var(--text3); padding: 24px 0; }

.dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; flex: none; }
.dot.sm { width: 8px; height: 8px; margin-right: 8px; }
.dot.red { background: var(--st-red); }
.dot.orange { background: var(--st-orange); }
.dot.green { background: var(--st-green); }
.dot.blue { background: var(--st-blue); }
.dot.chg { background: var(--chg); }
.dot.dim { background: var(--text3); }

/* empty state */
.empty {
  border: 1px dashed var(--border-strong); border-radius: 12px; background: var(--surface);
  padding: 48px 20px; text-align: center;
}
.empty svg.big { width: 36px; height: 36px; color: var(--text3); margin-bottom: 8px; }
.empty h2 { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
.empty p { margin: 0 auto 16px; max-width: 440px; color: var(--text2); font-size: 13px; }
.legend { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px 16px; margin-top: 16px; font-size: 12px; color: var(--text2); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend .dot { width: 9px; height: 9px; }

/* runs list */
.list-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.list-head h2 { margin: 0; font-size: 15px; font-weight: 600; flex: 1; }
.runs-head, .run-row {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1.6fr) 120px 150px 80px;
  gap: 12px; align-items: center;
}
.runs-head { font-size: 11px; color: var(--text3); padding: 0 10px 8px 15px; }
.run-row {
  padding: 11px 10px 11px 12px; border-top: 1px solid var(--border); border-left: 3px solid transparent;
  cursor: pointer; font-size: 13px;
}
.run-row:hover { background: var(--surface2); }
.run-row > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.run-row.st-red { border-left-color: var(--st-red); }
.run-row.st-orange { border-left-color: var(--st-orange); }
.run-row.st-green { border-left-color: var(--st-green); }
.run-row.st-blue { border-left-color: var(--st-blue); }
.rr-status { display: inline-flex; align-items: center; gap: 6px; font-weight: 500; }
.rr-age { text-align: right; }
@media (max-width: 760px) {
  .runs-head { display: none; }
  .run-row { grid-template-columns: minmax(0, 1fr) auto; gap: 2px 10px; }
  .rr-target { grid-column: 1; }
  .rr-status { grid-column: 2; grid-row: 1; justify-self: end; }
  .rr-repo, .rr-compare { grid-column: 1 / -1; font-size: 12px; }
  .rr-proven { grid-column: 1; font-size: 12px; color: var(--text2); }
  .rr-age { grid-column: 2; font-size: 12px; }
}

/* run view */
.crumbs { margin-bottom: 8px; }
.head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.head h1 { margin: 0; font-size: 18px; font-weight: 650; overflow-wrap: anywhere; }
.head-meta { font-size: 13px; overflow-wrap: anywhere; }
.live {
  display: flex; align-items: center; gap: 10px; margin: 14px 0 18px; padding: 9px 12px;
  background: var(--surface2); border-radius: 8px; flex-wrap: wrap;
}
.live .now { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--st-green); flex: none; animation: pulse 1.4s infinite; }
.pulse.idle { background: var(--text3); animation: none; }
.pulse.failed { background: var(--st-red); animation: none; }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 var(--pulse); } 100% { box-shadow: 0 0 0 8px transparent; } }
.phases { display: flex; gap: 6px; align-items: center; font-size: 13px; color: var(--text3); flex-wrap: wrap; }
.phases b { font-weight: 400; }
.phases b.on { color: var(--text); font-weight: 650; }
.phases b.done { color: var(--st-green); }
.live-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.notice-wrap .note { font-size: 13px; margin: -6px 0 14px; overflow-wrap: anywhere; }
.summary { margin: -4px 0 16px; }
.summary .lbl { margin-top: 0; }
.summary-text { white-space: pre-wrap; font-size: 13px; color: var(--text2); overflow-wrap: anywhere; }

.verdict { display: flex; align-items: center; gap: 12px 20px; flex-wrap: wrap; margin-bottom: 6px; }
.big { font-size: 22px; font-weight: 700; }
.big-detail { font-weight: 400; font-size: 15px; color: var(--text3); }
.bar { flex: 1; min-width: 160px; height: 8px; border-radius: 4px; overflow: hidden; display: flex; gap: 2px; background: var(--surface2); }
.bar i { height: 100%; flex: 0 1 0; min-width: 0; transition: flex-grow 0.6s ease; }
.filters { display: flex; gap: 4px 14px; flex-wrap: wrap; }
.f { display: inline-flex; gap: 6px; align-items: center; background: none; border: 0; padding: 2px 0; cursor: pointer; font-size: 13px; }
.f.off { opacity: 0.35; }
.reasons { font-size: 12.5px; margin-bottom: 18px; min-height: 1em; }

.grid { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 24px; align-items: start; }
@media (max-width: 920px) { .grid { grid-template-columns: minmax(0, 1fr); } }
.main { min-width: 0; }

/* changed code */
.symbox { margin-bottom: 20px; }
.symbox summary { cursor: pointer; list-style: none; display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.symbox summary::-webkit-details-marker { display: none; }
.symbox .car { color: var(--text3); display: inline-block; transition: transform 0.2s; }
.symbox[open] .car { transform: rotate(90deg); }
.syms { margin-top: 8px; }
.sym {
  /* The name keeps at least 12em; a long accept reason on the right wraps instead. */
  display: grid; grid-template-columns: 18px minmax(12em, 1fr) minmax(0, auto); gap: 10px; align-items: center;
  padding: 7px 0 7px 12px; border-top: 1px solid var(--border);
}
.sym.queued { opacity: 0.5; }
.sym-name { min-width: 0; overflow-wrap: anywhere; }
.sym-right { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; font-size: 13px; }
.sym-empty { padding: 8px 12px; }
.tagr {
  border: 0; padding: 0 7px; border-radius: 4px; background: var(--surface2); font-size: 12px; cursor: pointer;
  animation: pop 0.5s ease-out;
}
.tagr:hover { background: var(--border); }
@media (max-width: 640px) {
  .sym { grid-template-columns: 18px minmax(0, 1fr); }
  .sym-right { grid-column: 2; justify-content: flex-start; }
}

/* routes table */
.table-wrap { max-width: 100%; }
table.routes { width: 100%; border-collapse: collapse; table-layout: auto; }
.routes th { font-size: 11px; font-weight: 500; color: var(--text3); text-align: center; padding: 0 0 8px; white-space: nowrap; }
.routes th.route { text-align: left; padding-left: 15px; }
.routes th.st { text-align: right; padding-right: 10px; }
.routes th.pk { width: 54px; }
.routes td { padding: 11px 0; border-top: 1px solid var(--border); text-align: center; vertical-align: middle; }
.routes td.route { text-align: left; padding-left: 12px; border-left: 3px solid transparent; transition: border-color 0.5s; min-width: 0; overflow-wrap: anywhere; }
.routes td.st { text-align: right; padding-right: 10px; white-space: nowrap; font-size: 13px; }
.routes tr.st-red td.route { border-left-color: var(--st-red); }
.routes tr.st-orange td.route { border-left-color: var(--st-orange); }
.routes tr.st-green td.route { border-left-color: var(--st-green); }
.routes tr.st-blue td.route { border-left-color: var(--st-blue); }
.routes tr.row { cursor: pointer; }
.routes tr.row:hover td { background: color-mix(in srgb, var(--surface2) 60%, transparent); }
.routes tr.sel td { background: var(--surface2); }
.routes tr.empty-row td, .routes tr.filtered-row td { text-align: left; border-left: 0; padding-left: 0; }
.t { font-weight: 600; }
.ic { width: 18px; height: 18px; display: inline-block; vertical-align: middle; }
.ic svg.pi { width: 18px; height: 18px; display: block; }
.ic.p-passed { color: var(--st-green); }
.ic.p-planned { color: var(--st-orange); }
.ic.p-failed { color: var(--st-blue); }
.ic.p-running { color: var(--st-orange); animation: blink 1s infinite; }
.ic.pop { animation: pop 0.5s ease-out; }
.pinline { display: none; gap: 6px; margin-top: 4px; }
@media (max-width: 640px) {
  .routes th.pk, .routes td.pk { display: none; }
  .pinline { display: flex; flex-wrap: wrap; }
  .routes td.route { padding-right: 8px; }
}
@keyframes blink { 50% { opacity: 0.3; } }
@keyframes pop { 0% { transform: scale(1.6); } 100% { transform: scale(1); } }
.spin {
  display: inline-block; width: 11px; height: 11px; border: 2px solid var(--st-orange); border-top-color: transparent;
  border-radius: 50%; animation: spin 0.8s linear infinite; vertical-align: -1px; margin-right: 6px;
}
.spin.grey { border-color: var(--text3); border-top-color: transparent; margin-right: 0; }
@keyframes spin { to { transform: rotate(360deg); } }
tr.flash td, .sym.flash, .ev.flash { animation: flash 1.2s ease-out; }
@keyframes flash { 0% { background: var(--flash); } 100% { background: transparent; } }
@media (prefers-reduced-motion: reduce) {
  .pulse, .ic.p-running, .ic.pop, .tagr, tr.flash td, .sym.flash, .ev.flash, .spin { animation: none !important; }
}

/* side panel */
.detail {
  background: var(--surface2); border-radius: 10px; padding: 18px; position: sticky; top: 16px;
  min-width: 0; overflow-wrap: anywhere;
}
.detail h3 { margin: 0; font-size: 15px; }
.d-status { margin-top: 4px; font-weight: 500; }
.lbl { font-size: 11px; color: var(--text3); margin: 18px 0 8px; text-transform: uppercase; letter-spacing: 0.06em; }
.step { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 10px; }
.rail { display: flex; flex-direction: column; align-items: center; }
.rail b { width: 8px; height: 8px; border-radius: 50%; background: currentColor; margin-top: 7px; }
.rail i { flex: 1; width: 2px; background: currentColor; opacity: 0.35; }
.step:last-child .rail i { display: none; }
.step .x { padding-bottom: 10px; color: var(--text); min-width: 0; }
.chg { color: var(--chg); }
.issue { border-left: 3px solid var(--st-blue); padding: 2px 0 2px 12px; }
.issue-sum { font-weight: 500; }
.issue-detail { white-space: pre-wrap; font-size: 13px; color: var(--text2); margin-top: 4px; }
.test { padding: 8px 0; border-top: 1px solid var(--border); }
.test:first-child { border-top: 0; padding-top: 0; }
.test-top { display: flex; gap: 10px; align-items: baseline; }
.test-name { flex: 1; min-width: 0; }
.cmd { margin-top: 2px; }
.evidence summary { cursor: pointer; font-size: 12px; color: var(--text2); margin-top: 4px; }
.evidence pre {
  white-space: pre-wrap; margin: 6px 0 0; padding: 8px; border-radius: 6px; background: var(--surface);
  max-height: 240px; overflow: auto; font-size: 12px;
}
@media (max-width: 920px) { .detail { position: static; } }

/* activity */
.act { margin-top: 22px; }
.act .lbl { margin-top: 0; }
.ev { display: grid; grid-template-columns: 70px minmax(0, 1fr); gap: 10px; padding: 5px 0; font-size: 13px; }
.ev > span:last-child { overflow-wrap: anywhere; }

/* form */
.form { max-width: 640px; }
.form-head h2 { margin: 10px 0 2px; font-size: 16px; font-weight: 600; }
.form-head p { margin: 0 0 4px; font-size: 13px; }
.field label { display: block; font-size: 12px; color: var(--text2); margin: 16px 0 5px; }
.field .hint { font-size: 12px; color: var(--text3); margin-top: 4px; }
.two { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; }
@media (max-width: 640px) { .two { grid-template-columns: minmax(0, 1fr); gap: 0; } }
.input {
  width: 100%; background: var(--surface); border: 1px solid var(--border-strong); border-radius: 6px;
  padding: 8px 10px; min-width: 0;
}
.input:disabled { opacity: 0.6; }
.combo { position: relative; }
.combo-field { position: relative; }
.combo-field .input { padding-right: 34px; text-overflow: ellipsis; }
.combo-toggle {
  position: absolute; right: 4px; top: 50%; transform: translateY(-50%); background: none; border: 0;
  padding: 4px; cursor: pointer; color: var(--text3); display: flex;
}
.combo-list {
  position: absolute; z-index: 10; left: 0; right: 0; margin: 4px 0 0; padding: 4px; list-style: none;
  background: var(--surface); border: 1px solid var(--border-strong); border-radius: 8px; box-shadow: var(--shadow-md);
  max-height: 280px; overflow: auto;
}
.combo-option { padding: 6px 8px; border-radius: 6px; cursor: pointer; display: flex; flex-direction: column; min-width: 0; }
.combo-option.active { background: var(--surface2); }
.combo-option[aria-selected="true"] .co-label { font-weight: 600; }
.co-label { overflow-wrap: anywhere; }
.co-sub { font-size: 11.5px; color: var(--text3); font-family: var(--mono); overflow-wrap: anywhere; }
.combo-empty { padding: 6px 8px; color: var(--text3); font-size: 13px; }
.combo-sub { font-size: 11.5px; color: var(--text3); font-family: var(--mono); margin-top: 4px; overflow-wrap: anywhere; }
.form-actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 22px; }
.why { font-size: 13px; }
.form .err { margin: 16px 0 0; }
.form .prefilled { margin: 8px 0 0; font-size: 13px; color: var(--text2); border-left: 3px solid var(--accent); padding-left: 10px; }

/* step 5: small buttons, tabs, paths, follow, actions, accept, dialog */
.btn.sm { padding: 1px 9px; font-size: 12px; }
.tabs { display: flex; gap: 18px; border-bottom: 1px solid var(--border); margin-bottom: 12px; }
.tab {
  background: none; border: 0; border-bottom: 2px solid transparent; padding: 6px 0; margin-bottom: -1px;
  cursor: pointer; color: var(--text3); font-size: 13px; font-weight: 500;
}
.tab:hover { color: var(--text2); }
.tab.on { color: var(--text); border-bottom-color: var(--text); }

.paths-note { margin-bottom: 4px; }
.lane {
  display: grid; grid-template-columns: minmax(0, 230px) minmax(0, 1fr); gap: 16px; align-items: center;
  padding: 12px 8px 12px 12px; border-top: 1px solid var(--border); border-left: 3px solid transparent; cursor: pointer;
}
.lane:first-child { border-top: 0; }
.lane:hover { background: color-mix(in srgb, var(--surface2) 60%, transparent); }
.lane.sel { background: var(--surface2); }
.lane.st-red { border-left-color: var(--st-red); }
.lane.st-orange { border-left-color: var(--st-orange); }
.lane.st-green { border-left-color: var(--st-green); }
.lane.st-blue { border-left-color: var(--st-blue); }
.lane.flash { animation: flash 1.2s ease-out; }
.lane-head { min-width: 0; overflow-wrap: anywhere; }
.lane-head .t { display: flex; gap: 8px; align-items: baseline; }
.lane-head .t .dot { position: relative; top: 1px; }
.lane-head .sub { margin-left: 18px; }
.lane-empty { padding: 10px 0; }
.chain { display: flex; align-items: center; flex-wrap: wrap; row-gap: 6px; min-width: 0; }
.chain .node { color: var(--text); white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.chain .node.entry { color: var(--text3); }
.chain .node.chg { color: var(--chg); font-weight: 600; }
.chain .seg { width: 24px; height: 2px; margin: 0 7px; flex: none; background: currentColor; }
.chain.c-orange .seg { background: var(--st-orange); }
.chain .seg.dash { background: repeating-linear-gradient(90deg, currentColor 0 5px, transparent 5px 9px) !important; }
@media (max-width: 640px) {
  .lane { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .chain .seg { width: 14px; margin: 0 5px; }
}

.detail-bar { display: flex; justify-content: flex-end; margin: -6px -6px 8px 0; }
.toggle {
  display: inline-flex; align-items: center; gap: 8px; background: none; border: 0; padding: 2px 4px;
  cursor: pointer; font-size: 12.5px; color: var(--text2);
}
.toggle .track {
  width: 28px; height: 16px; border-radius: 8px; background: var(--border-strong); position: relative; flex: none;
  transition: background 0.2s;
}
.toggle .knob {
  position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--surface);
  box-shadow: var(--shadow-sm); transition: left 0.2s;
}
.toggle.on { color: var(--text); }
.toggle.on .track { background: var(--st-green); }
.toggle.on .knob { left: 14px; }

.d-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.d-actions:empty { display: none; }
.detail .why { margin-top: 6px; }
.detail .err { margin: 8px 0 0; }
.sent { margin-top: 6px; color: var(--st-green); }
.card-made { margin-top: 10px; font-size: 13px; overflow-wrap: anywhere; }
.card-made a { color: var(--accent); }
.card-url { margin-top: 2px; display: flex; gap: 6px; flex-wrap: wrap; align-items: baseline; }
.card-url .mono { user-select: all; }
.card-url .linkbtn { font-size: 12px; text-decoration: underline; }
.copy-buf { position: fixed; left: -9999px; top: 0; opacity: 0; }

.ack-form { grid-column: 2 / -1; display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.ack-row { display: flex; gap: 8px; align-items: center; }
.ack-row .input { flex: 1; padding: 5px 8px; }
.ack-form .err { margin: 0; }
@media (max-width: 640px) {
  .ack-row { flex-wrap: wrap; }
  .ack-row .input { flex-basis: 100%; }
}

.overlay {
  position: fixed; inset: 0; z-index: 50; background: rgba(0, 0, 0, 0.45); display: flex; align-items: flex-start;
  justify-content: center; padding: 10vh 12px 12px; overflow: auto;
}
.dialog {
  width: min(480px, 100%); background: var(--surface); color: var(--text); border: 1px solid var(--border);
  border-radius: 12px; box-shadow: var(--shadow-md); padding: 18px; overflow-wrap: anywhere;
}
.dialog h2 { margin: 0 0 2px; font-size: 16px; font-weight: 600; }
.dlg-issue { margin: 12px 0 4px; }
.dialog .field label { display: block; font-size: 12px; color: var(--text2); margin: 14px 0 5px; }
.dlg-note { margin: 10px 0 0; }
.dialog .err { margin: 12px 0 0; }
.dlg-actions { display: flex; gap: 8px; margin-top: 16px; flex-wrap: wrap; }
@media (prefers-reduced-motion: reduce) {
  .lane.flash, .toggle .track, .toggle .knob { animation: none !important; transition: none !important; }
}
`;
