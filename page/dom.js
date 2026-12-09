// DOM helpers shared by the views: element builder, static icons, the
// searchable combobox. All user and agent strings go through textContent;
// innerHTML only ever receives the static icon markup below.

import { filterItems } from "./util.js";

export function h(tag, props, ...kids) {
  const n = document.createElement(tag);
  if (props) {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "testid") n.setAttribute("data-testid", v);
      else if (k === "value") n.value = v;
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
  }
  append(n, kids);
  return n;
}

export function append(n, kids) {
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  return n;
}

// Static, trusted markup only; data never goes here. Proof icons follow
// design/run-live.html (16 px grid); the rest are lucide paths (24 px grid).
const PROOF_ICONS = {
  db: '<ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',
  code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3 7 13"/>',
  grpc: '<path d="M8 1.5 13.6 4.7v6.6L8 14.5 2.4 11.3V4.7z"/><path d="M5 8h6M9 6l2 2-2 2"/>',
  http: '<path d="M2 5.5h10M9.5 3 12 5.5 9.5 8M14 10.5H4M6.5 8 4 10.5 6.5 13"/>',
  browser: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 5.5h13"/>',
  manual: '<circle cx="8" cy="4.5" r="2.5"/><path d="M3 14c0-2.8 2.2-5 5-5s5 2.2 5 5"/>',
};

const ICONS = {
  shield:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
  chevRight: '<path d="m9 18 6-6-6-6"/>',
  session: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
};

function svg(paths, viewBox, cls, sw) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", sw);
  s.setAttribute("stroke-linecap", "round");
  s.setAttribute("stroke-linejoin", "round");
  s.setAttribute("class", cls || "ic");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = paths;
  return s;
}

export function icon(name, cls) {
  return svg(ICONS[name] || "", "0 0 24 24", cls, "2");
}

export function proofIcon(kind) {
  return svg(PROOF_ICONS[kind] || "", "0 0 16 16", "pi", "1.4");
}

export function spinner(cls) {
  return h("span", { class: "spin" + (cls ? " " + cls : ""), "aria-hidden": "true" });
}

let comboSeq = 0;

/** Searchable dropdown (ARIA combobox). `items` are {value, label, sub?};
 * typing filters by every token, arrows + Enter pick, Escape closes. Picking
 * is the only way to set a value: free text never becomes one. */
export function combobox({ items, value, onChange, placeholder, testid, id, disabled, empty }) {
  const uid = id || "rt-combo-" + ++comboSeq;
  let cur = value || null;
  let open = false;
  let active = -1;
  let matches = [];
  const selected = () => items.find((it) => it.value === cur) || null;

  const input = h("input", {
    class: "input",
    id: uid,
    type: "text",
    role: "combobox",
    autocomplete: "off",
    spellcheck: "false",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    "aria-controls": uid + "-list",
    placeholder: items.length ? placeholder || "Search…" : empty || "Nothing to pick",
    disabled: disabled || !items.length,
    testid,
  });
  const list = h("ul", { class: "combo-list", id: uid + "-list", role: "listbox", testid: testid && testid + "-list" });
  list.hidden = true;
  const toggle = h(
    "button",
    {
      class: "combo-toggle",
      type: "button",
      tabindex: "-1",
      "aria-label": "Show options",
      disabled: disabled || !items.length,
      onmousedown: (e) => {
        e.preventDefault();
        if (open) close();
        else {
          input.focus();
          openList("");
        }
      },
    },
    icon("chevDown"),
  );
  const subEl = h("div", { class: "combo-sub" });

  function sync() {
    const s = selected();
    input.value = s ? s.label : "";
    subEl.textContent = s && s.sub ? s.sub : "";
    subEl.hidden = !(s && s.sub);
  }
  function highlight() {
    Array.from(list.children).forEach((li, i) => li.classList.toggle("active", i === active));
    if (active >= 0 && matches.length && list.children[active]) {
      input.setAttribute("aria-activedescendant", uid + "-opt-" + active);
      if (list.children[active].scrollIntoView) list.children[active].scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  }
  function renderList() {
    list.replaceChildren();
    if (!matches.length) {
      list.appendChild(h("li", { class: "combo-empty", text: "No match for “" + input.value.trim() + "”" }));
      return;
    }
    matches.slice(0, 200).forEach((it, i) => {
      list.appendChild(
        h(
          "li",
          {
            class: "combo-option",
            id: uid + "-opt-" + i,
            role: "option",
            "aria-selected": String(it.value === cur),
            "data-value": it.value,
            onmousedown: (e) => {
              e.preventDefault();
              choose(it);
            },
            onmousemove: () => {
              if (active !== i) {
                active = i;
                highlight();
              }
            },
          },
          h("span", { class: "co-label", text: it.label }),
          it.sub ? h("span", { class: "co-sub", text: it.sub }) : null,
        ),
      );
    });
  }
  function openList(q) {
    matches = filterItems(items, q);
    // Typing ranks the best match first; an empty query keeps the current
    // value highlighted.
    active = String(q || "").trim() ? 0 : matches.findIndex((it) => it.value === cur);
    if (active < 0 && matches.length) active = 0;
    open = true;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    renderList();
    highlight();
  }
  function close() {
    open = false;
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  function choose(it) {
    cur = it.value;
    sync();
    close();
    onChange(it.value);
  }
  input.addEventListener("focus", () => {
    input.select();
    openList("");
  });
  input.addEventListener("input", () => openList(input.value));
  input.addEventListener("blur", () => {
    close();
    sync();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) openList("");
      else if (matches.length) {
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
        highlight();
      }
    } else if (e.key === "Enter") {
      if (open && active >= 0 && matches[active]) {
        e.preventDefault();
        choose(matches[active]);
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        close();
        sync();
      }
    }
  });
  sync();
  return h("div", { class: "combo" }, h("div", { class: "combo-field" }, input, toggle), list, subEl);
}

/** Plain dropdown for a small, known set. `items` are {value, label}. */
export function select({ items, value, onChange, testid, id, disabled, empty }) {
  const s = h("select", { class: "input", id, testid, disabled: disabled || !items.length });
  if (!items.length) s.appendChild(h("option", { value: "", text: empty || "Nothing to pick" }));
  else if (!items.some((it) => it.value === value)) s.appendChild(h("option", { value: "", text: "Pick one…" }));
  for (const it of items) {
    const o = h("option", { text: it.label });
    o.value = it.value;
    if (it.value === value) o.selected = true;
    s.appendChild(o);
  }
  s.addEventListener("change", () => {
    if (s.value) onChange(s.value);
  });
  return s;
}
