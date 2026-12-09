// Release Testing stylesheet, injected by main.js. Tokens mirror Peckboard's
// own design system (web/src/index.css), as PR Review's page does, so the page
// reads as part of the app. Two themes via html[data-theme]; the host passes
// ?theme=light|dark and main.js stamps it (falls back to prefers-color-scheme).
// Status colors follow PLAN.md: red no test, orange planned, green proven,
// blue issue found.

export const CSS = `
:root {
  --bg: #f8f9fb;
  --surface: #ffffff;
  --surface2: #f3f4f6;
  --text: #1a1d23;
  --text2: #4b5563;
  --text3: #616875;
  --accent: hsl(220, 72%, 50%);
  --ring: hsl(220, 72%, 30%);
  --border: #e5e7eb;
  --border-strong: #d1d5db;
  --danger: #dc2626;
  --danger-bg: #fef2f2;
  --danger-border: #fecaca;
  --st-red: #dc2626;
  --st-orange: #c2410c;
  --st-green: #059669;
  --st-blue: #1d4ed8;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.05);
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
  --accent: hsl(220, 65%, 62%);
  --ring: hsl(220, 65%, 68%);
  --border: #2a2d38;
  --border-strong: #3a3d48;
  --danger: #f87171;
  --danger-bg: rgba(239, 68, 68, 0.1);
  --danger-border: rgba(239, 68, 68, 0.3);
  --st-red: #ef5350;
  --st-orange: #ff9800;
  --st-green: #4caf50;
  --st-blue: #42a5f5;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3);
}

* { box-sizing: border-box; }
html, body { min-height: 100%; }
body {
  margin: 0;
  font: 14px/1.5 var(--font);
  color: var(--text);
  background: var(--bg);
  -webkit-font-smoothing: antialiased;
}
[hidden] { display: none !important; }
svg.ic { width: 16px; height: 16px; flex: none; }

.page { max-width: 1120px; margin: 0 auto; padding: 24px 24px 64px; }
@media (max-width: 640px) { .page { padding: 16px 12px 48px; } }

.head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 20px; }
.head h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.01em; }
.head .sub { color: var(--text3); font-size: 13px; }

.empty {
  border: 1px dashed var(--border-strong);
  border-radius: 12px;
  background: var(--surface);
  padding: 48px 20px;
  text-align: center;
}
.empty svg.big { width: 36px; height: 36px; color: var(--text3); margin-bottom: 8px; }
.empty h2 { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
.empty p { margin: 0 auto; max-width: 440px; color: var(--text2); font-size: 13px; }
.legend { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px 16px; margin-top: 16px; font-size: 12px; color: var(--text2); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.dot.red { background: var(--st-red); }
.dot.orange { background: var(--st-orange); }
.dot.green { background: var(--st-green); }
.dot.blue { background: var(--st-blue); }

.err {
  border: 1px solid var(--danger-border);
  background: var(--danger-bg);
  color: var(--danger);
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 16px;
  font-size: 13px;
}
.loading { color: var(--text3); padding: 24px 0; }
`;
