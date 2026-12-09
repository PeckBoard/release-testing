// New Run form (design/routes-paths-new-run.html). Every value comes from git
// or Peckboard, so every field is a dropdown: folder, base, target, branch
// and model are searchable; repository, worktree and compare mode are plain
// selects. Options come from `GET options` (repositories, worktrees,
// branches, commits) and `GET state` (folders, models). A disabled Start
// button says why.

import { append, combobox, h, icon, select } from "./dom.js";
import { commitItem, defaultModel, modelItems, repoName, shortSha, startBlockReason } from "./util.js";

/** Compare modes, worded with the repository's default branch name. */
export function modeItems(def) {
  const d = def || "the default branch";
  return [
    { value: "branch", label: (def || "Default branch") + " against a branch commit" },
    { value: "commits", label: "Two commits on " + d },
  ];
}

/** `deps`: {api(method, path, body), P, getState(), onStarted(runId),
 * onCancel(), prefill?}. `prefill` ("Run again", util.runAgainValues) fills
 * every field with an earlier run's choices; a value the lists no longer
 * hold falls back to the usual default. Returns {el, values}. */
export function createForm(deps) {
  const st = deps.getState() || {};
  const folders = Array.isArray(st.folders) ? st.folders : [];
  const models = Array.isArray(st.models) ? st.models : [];
  const pre = deps.prefill && folders.some((f) => f.id === deps.prefill.folder_id) ? deps.prefill : null;
  const form = {
    folder_id: pre ? pre.folder_id : folders.length === 1 ? folders[0].id : null,
    repo_path: null,
    worktree_path: null,
    mode: pre ? pre.mode : "branch",
    target_branch: pre ? pre.target_branch : null,
    base: pre ? pre.base : null,
    target: pre ? pre.target : null,
    model: pre && models.some((m) => m.id === pre.model) ? pre.model : defaultModel(models),
    loading: false,
  };
  let opts = null;
  let error = null;
  let busy = false;
  let reqSeq = 0;
  const el = h("form", { class: "form", testid: "rt-form", novalidate: true });
  el.addEventListener("submit", (e) => {
    e.preventDefault();
    start();
  });

  function defaults() {
    if (!opts) return;
    const base = opts.base_commits || [];
    const branches = (opts.branches || []).filter((b) => !b.default);
    // A repository with only the default branch has nothing to compare in
    // branch mode: start in commits mode unless the user picked a mode.
    if (form.mode === "branch" && !branches.length && !pre && !form.mode_chosen) form.mode = "commits";
    if (form.mode === "branch") {
      if (!form.target_branch || !branches.some((b) => b.name === form.target_branch)) {
        form.target_branch = opts.ref && opts.ref !== opts.default_branch ? opts.ref : branches[0] ? branches[0].name : null;
      }
      if (!base.some((c) => c.sha === form.base)) form.base = base[0] ? base[0].sha : null;
      const commits = opts.ref === form.target_branch ? opts.commits || [] : [];
      if (!commits.some((c) => c.sha === form.target)) form.target = commits[0] ? commits[0].sha : null;
    } else {
      form.target_branch = null;
      if (!base.some((c) => c.sha === form.target)) form.target = base[0] ? base[0].sha : null;
      if (!base.some((c) => c.sha === form.base) || form.base === form.target)
        form.base = base[1] ? base[1].sha : null;
    }
  }

  async function load(params) {
    const my = ++reqSeq;
    form.loading = true;
    error = null;
    render();
    const q = Object.keys(params)
      .filter((k) => params[k])
      .map((k) => k + "=" + encodeURIComponent(params[k]))
      .join("&");
    try {
      const o = await deps.api("GET", deps.P + "/options?" + q);
      if (my !== reqSeq) return;
      opts = o;
      form.repo_path = o.repo || null;
      form.worktree_path = o.worktree || null;
      // A ref we asked for is the target branch, unless it is the default.
      if (params.ref) form.target_branch = params.ref;
      defaults();
      // The answer listed another ref's commits (e.g. the worktree is on the
      // default branch): fetch the chosen branch's, once per branch.
      if (!params.ref && ensureBranchCommits()) return;
    } catch (e) {
      if (my !== reqSeq) return;
      error = String((e && e.message) || e);
    }
    form.loading = false;
    render();
  }

  // In branch mode the target list is the chosen branch's commits; fetch them
  // when the branch differs from the ref the last answer listed.
  function ensureBranchCommits() {
    if (form.mode === "branch" && opts && form.target_branch && opts.ref !== form.target_branch) {
      load({ folder_id: form.folder_id, repo: form.repo_path, worktree: form.worktree_path, ref: form.target_branch });
      return true;
    }
    return false;
  }

  async function start() {
    const why = startBlockReason(form, opts, busy);
    if (why) return;
    busy = true;
    error = null;
    render();
    try {
      const res = await deps.api("POST", deps.P + "/start", {
        folder_id: form.folder_id,
        repo_path: form.repo_path,
        worktree_path: form.worktree_path,
        mode: form.mode,
        base: form.base,
        target: form.target,
        model: form.model,
      });
      busy = false;
      if (res && res.run && res.run.id) {
        deps.onStarted(res.run.id);
        return;
      }
      error = "The plugin did not return the new run.";
    } catch (e) {
      busy = false;
      error = String((e && e.message) || e);
    }
    render();
  }

  function field(label, forId, control, hint) {
    return h("div", { class: "field" }, h("label", { for: forId, text: label }), control, hint ? h("div", { class: "hint", text: hint }) : null);
  }

  function render() {
    const repos = opts && Array.isArray(opts.repos) ? opts.repos : [];
    const worktrees = opts && Array.isArray(opts.worktrees) ? opts.worktrees : [];
    const def = opts ? opts.default_branch : null;
    const baseItems = ((opts && opts.base_commits) || []).map((c) => commitItem(c, def));
    const branchItems = ((opts && opts.branches) || [])
      .filter((b) => !b.default)
      .map((b) => ({ value: b.name, label: b.name, sub: shortSha(b.sha) }));
    const targetItems =
      form.mode === "branch"
        ? opts && opts.ref === form.target_branch
          ? (opts.commits || []).map((c) => commitItem(c, form.target_branch))
          : []
        : baseItems;
    const why = startBlockReason(form, opts, busy);
    const loadingOpts = form.loading;

    // append(), not replaceChildren(): it skips the nulls of absent fields
    // (the branch field in commits mode), which would otherwise print "null".
    el.replaceChildren();
    append(el, [
      h(
        "div",
        { class: "form-head" },
        h("button", { class: "linkbtn", type: "button", onclick: deps.onCancel, testid: "rt-form-back" }, icon("back"), "All runs"),
        h("h2", { text: "New Run" }),
        h("p", { class: "dim", text: "Pick the repository and the two commits to compare. A planner session maps the routes the change touches and tests each one." }),
        pre ? h("p", { class: "prefilled", testid: "rt-prefilled", text: "Filled in with the choices of the run you started from. Change anything before starting." }) : null,
      ),
      h(
        "div",
        { class: "two" },
        field(
          "Folder",
          "rt-folder",
          combobox({
            id: "rt-folder",
            testid: "rt-folder",
            items: folders.map((f) => ({ value: f.id, label: f.name, sub: f.path })),
            value: form.folder_id,
            placeholder: "Search folders…",
            empty: "No folders yet",
            onChange: (v) => {
              form.folder_id = v;
              opts = null;
              form.repo_path = form.worktree_path = form.base = form.target = form.target_branch = null;
              load({ folder_id: v });
            },
          }),
        ),
        field(
          "Repository",
          "rt-repo",
          select({
            id: "rt-repo",
            testid: "rt-repo",
            items: repos.map((r) => ({ value: r.path, label: r.name && r.name !== "." ? r.name : repoName(r.path) + " (folder root)" })),
            value: form.repo_path,
            disabled: loadingOpts,
            empty: !form.folder_id ? "Pick a folder first" : loadingOpts ? "Loading…" : "No repository found",
            onChange: (v) => {
              form.repo_path = v;
              form.worktree_path = form.base = form.target = form.target_branch = null;
              load({ folder_id: form.folder_id, repo: v });
            },
          }),
        ),
      ),
      field(
        "Worktree",
        "rt-worktree",
        select({
          id: "rt-worktree",
          testid: "rt-worktree",
          items: worktrees.map((w) => ({
            value: w.path,
            label: (w.main ? "main checkout" : repoName(w.path)) + " (" + (w.branch || "detached " + shortSha(w.head)) + ")",
          })),
          value: form.worktree_path,
          disabled: loadingOpts,
          empty: form.repo_path ? (loadingOpts ? "Loading…" : "No worktree found") : "Pick a repository first",
          onChange: (v) => {
            form.worktree_path = v;
            form.target_branch = null;
            load({ folder_id: form.folder_id, repo: form.repo_path, worktree: v });
          },
        }),
        "The planner reads code in a detached copy at the target commit; this checkout is never changed.",
      ),
      field(
        "Compare",
        "rt-mode",
        select({
          id: "rt-mode",
          testid: "rt-mode",
          items: modeItems(def),
          value: form.mode,
          onChange: (v) => {
            form.mode = v;
            form.mode_chosen = true;
            defaults();
            if (!ensureBranchCommits()) render();
          },
        }),
      ),
      form.mode === "branch"
        ? field(
            "Branch to test",
            "rt-branch",
            combobox({
              id: "rt-branch",
              testid: "rt-branch",
              items: branchItems,
              value: form.target_branch,
              placeholder: "Search branches…",
              empty: opts ? "No branch besides " + (def || "the default") : "Pick a repository first",
              disabled: loadingOpts,
              onChange: (v) => {
                form.target_branch = v;
                form.target = null;
                if (!ensureBranchCommits()) {
                  defaults();
                  render();
                }
              },
            }),
          )
        : null,
      h(
        "div",
        { class: "two" },
        field(
          "Base",
          "rt-base",
          combobox({
            id: "rt-base",
            testid: "rt-base",
            items: baseItems,
            value: form.base,
            placeholder: "Search commits…",
            empty: opts ? "No commits" : "Pick a repository first",
            disabled: loadingOpts,
            onChange: (v) => {
              form.base = v;
              render();
            },
          }),
        ),
        field(
          "Target",
          "rt-target",
          combobox({
            id: "rt-target",
            testid: "rt-target",
            items: targetItems,
            value: form.target,
            placeholder: "Search commits…",
            empty: opts ? (form.mode === "branch" && !form.target_branch ? "Pick a branch first" : "No commits") : "Pick a repository first",
            disabled: loadingOpts,
            onChange: (v) => {
              form.target = v;
              render();
            },
          }),
        ),
      ),
      field(
        "Planner model",
        "rt-model",
        combobox({
          id: "rt-model",
          testid: "rt-model",
          items: modelItems(models),
          value: form.model,
          placeholder: "Search models…",
          empty: "No models available",
          onChange: (v) => {
            form.model = v;
            render();
          },
        }),
      ),
      error ? h("div", { class: "err", role: "alert", testid: "rt-form-error", text: error }) : null,
      h(
        "div",
        { class: "form-actions" },
        h("button", { class: "btn pri", type: "submit", disabled: !!why, "aria-describedby": "rt-why", testid: "rt-start" }, "Map Changed Routes"),
        h("span", { class: "why dim", id: "rt-why", testid: "rt-why", text: why || "" }),
      ),
    ]);
  }

  render();
  if (form.folder_id) {
    load(
      pre
        ? {
            folder_id: pre.folder_id,
            repo: pre.repo_path,
            worktree: pre.worktree_path,
            ref: pre.mode === "branch" ? pre.target_branch : null,
          }
        : { folder_id: form.folder_id },
    );
  }
  return { el, values: form };
}
