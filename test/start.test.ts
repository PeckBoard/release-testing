// Step 3: GET options from canned git output, POST start (documents, session,
// prompt contract, kickoff), rejected refs and paths, cancel, delete, message,
// the watchdog's two branches, the missing-session check, the any-session
// tools and the refused planner-session start.

import { beforeEach, describe, expect, it } from "vitest";
import { hostCalls, setHandlers } from "./fakeHost";
import { PLANNER, TARGET_SHA, BASE_SHA, callTool, get, ok, refused, seedRun } from "./seed";
import { dispatch } from "../src/lib";
import { API } from "../src/http";
import {
  parseBranches,
  parseLog,
  parseWorktrees,
  assertPlainRef,
  assertPathInside,
  discoverRepos,
  requireFolder,
  parseWalk,
  walkArgs,
} from "../src/git";
import { pickDefaultModel } from "../src/runs";
import { systemPrompt } from "../src/prompt";

const US = "\u001f";
const ROOT = "/work/shop";
const NESTED = "/work/shop/svc";
const LINKED = "/work/shop/.worktrees/refunds";
const MAIN_TIP = "a".repeat(40);
const BASE = "b".repeat(40); // on main, parent of MAIN_TIP
const FEAT = "c".repeat(40); // only on feature/refunds
const MODEL = "claude:claude-opus-5-5@acc_1";

const PORCELAIN = [
  `worktree ${ROOT}`,
  `HEAD ${MAIN_TIP}`,
  "branch refs/heads/main",
  "",
  `worktree ${LINKED}`,
  `HEAD ${FEAT}`,
  "branch refs/heads/feature/refunds",
  "",
  "worktree /elsewhere/outside",
  `HEAD ${FEAT}`,
  "detached",
  "",
  `worktree ${ROOT}/release-testing-worktrees/rtold`,
  `HEAD ${FEAT}`,
  "detached",
  "",
  "worktree /work/shop/gone",
  `HEAD ${FEAT}`,
  "branch refs/heads/gone",
  "prunable gitdir file points to non-existent location",
  "",
].join("\n");

const LOG_MAIN = [
  `${MAIN_TIP}${US}aaaaaaa${US}2026-12-08T10:00:00+00:00${US}Bump deps`,
  `${BASE}${US}bbbbbbb${US}2026-12-07T10:00:00+00:00${US}Initial`,
].join("\n");
const LOG_FEAT = `${FEAT}${US}ccccccc${US}2026-12-09T10:00:00+00:00${US}Add order refunds\n${LOG_MAIN}`;

const SHAS: Record<string, string> = {
  main: MAIN_TIP,
  [MAIN_TIP]: MAIN_TIP,
  [BASE]: BASE,
  "feature/refunds": FEAT,
  [FEAT]: FEAT,
};
// is-ancestor a b
const ANCESTOR = new Set([
  `${BASE} main`,
  `${MAIN_TIP} main`,
  `${BASE} ${MAIN_TIP}`,
  `${BASE} ${FEAT}`,
  `${MAIN_TIP} ${FEAT}`,
]);
const CONTAINS: Record<string, string[]> = {
  [FEAT]: ["feature/refunds"],
  [MAIN_TIP]: ["feature/refunds", "main"],
  [BASE]: ["feature/refunds", "main"],
};

type Out = { exit_code: number; stdout: string; stderr: string };
const okOut = (stdout: string): Out => ({ exit_code: 0, stdout, stderr: "" });
const fail = (code = 128, stderr = "fatal"): Out => ({ exit_code: code, stdout: "", stderr });

function fakeGit(dir: string, a: string[]): Out {
  const cmd = a.join(" ");
  if (cmd === "worktree list --porcelain") return dir === ROOT ? okOut(PORCELAIN) : okOut(`worktree ${dir}\nHEAD ${MAIN_TIP}\nbranch refs/heads/main\n`);
  if (a[0] === "for-each-ref" && a.includes("--contains")) {
    return okOut((CONTAINS[a[a.indexOf("--contains") + 1]] ?? []).join("\n"));
  }
  if (a[0] === "for-each-ref") return okOut(`main${US}${MAIN_TIP}\nfeature/refunds${US}${FEAT}\n`);
  if (cmd === "symbolic-ref --quiet --short refs/remotes/origin/HEAD") return fail(1, "");
  if (a[0] === "log") {
    const ref = a[a.indexOf("--end-of-options") + 1];
    if (ref === "main") return okOut(LOG_MAIN);
    if (ref === "feature/refunds") return okOut(LOG_FEAT);
    return fail(128, `fatal: bad revision '${ref}'`);
  }
  if (a[0] === "rev-parse" && a[1] === "--verify") {
    const ref = a[a.length - 1].replace(/\^\{commit\}$/, "");
    return SHAS[ref] ? okOut(SHAS[ref] + "\n") : fail(1, "");
  }
  if (a[0] === "merge-base") {
    const [x, y] = a.slice(-2);
    return ANCESTOR.has(`${x} ${y}`) ? okOut("") : fail(1, "");
  }
  if (cmd === "rev-parse --show-toplevel") {
    return dir === ROOT ? okOut(dir + "\n") : fail(128, "fatal: not a git repository");
  }
  return fail(128, `unexpected git ${cmd}`);
}

let sessionsCreated: any[];
let sent: { session_id: string; text: string }[];
let terminated: string[];
let sessionsAlive: Set<string>;
let docs: Record<string, any>;

function install(overrides: Record<string, (input: any) => unknown> = {}) {
  sessionsCreated = [];
  sent = [];
  terminated = [];
  sessionsAlive = new Set([PLANNER]);
  docs = seedRun(
    { status: "testing", phase: "test", mapping_done: true },
    {
      peckboard_list_folders: () => ({
        folders: [
          { id: "f1", name: "shop", path: ROOT },
          { id: "f2", name: "empty", path: "/work/empty" },
        ],
      }),
      peckboard_list_models: () => ({
        models: [
          { id: MODEL, display_name: "Opus 5.5", provider: "claude", account_id: "acc_1", thinking: true, tier: 3 },
          { id: "claude:claude-fable-5-2", display_name: "Fable", provider: "claude", account_id: null, thinking: true, tier: 9 },
        ],
      }),
      peckboard_exec: ({ command, args, cwd, folder_id }: any) => {
        // Every program runs in the chosen Peckboard folder (exec-folders);
        // the path git reads lies inside it.
        expect(cwd).toBeUndefined();
        const folder = ({ f1: ROOT, f2: "/work/empty" } as Record<string, string>)[folder_id];
        expect(folder).toBeDefined();
        if (command === "find") {
          expect(args[0]).toBe("-H");
          expect(args[1]).toBe(folder);
          return okOut(args[1] === ROOT ? `${ROOT}/.git\n${NESTED}/.git\n` : "");
        }
        expect(command).toBe("git");
        expect(args[0]).toBe("-C");
        expect(args[1] === folder || args[1].startsWith(folder + "/")).toBe(true);
        return fakeGit(args[1], args.slice(2));
      },
      peckboard_orchestrate_create_session: (input: any) => {
        sessionsCreated.push(input);
        sessionsAlive.add("sess-new");
        return { session: { id: "sess-new" } };
      },
      peckboard_orchestrate_send: (input: any) => {
        sent.push(input);
        return { ok: true };
      },
      peckboard_orchestrate_terminate: ({ session_id }: any) => {
        terminated.push(session_id);
        return { ok: true };
      },
      peckboard_orchestrate_session_state: ({ session_id }: any) => ({ exists: sessionsAlive.has(session_id) }),
      ...overrides,
    },
  ).docs;
}

function post(path: string, body: unknown, userId = "u1"): { status: number; json: any } {
  const v = JSON.parse(
    dispatch("http.request.authed", {
      method: "POST",
      path: `${API}/${path}`,
      query: "",
      body: JSON.stringify(body),
      user: { id: userId },
    }),
  );
  return { status: v.payload.status, json: JSON.parse(v.payload.body) };
}

const START = {
  folder_id: "f1",
  repo_path: ROOT,
  worktree_path: LINKED,
  mode: "branch",
  base: "main",
  target: FEAT,
  model: MODEL,
};

beforeEach(() => install());

describe("git output parsers", () => {
  it("parses worktrees, dropping bare and prunable entries", () => {
    const w = parseWorktrees(PORCELAIN);
    expect(w.map((x) => x.path)).toEqual([ROOT, LINKED, "/elsewhere/outside", `${ROOT}/release-testing-worktrees/rtold`]);
    expect(w[0]).toEqual({ path: ROOT, branch: "main", head: MAIN_TIP, main: true });
    expect(w[2].branch).toBeNull();
    expect(parseWorktrees("worktree /r\nbare\n\nworktree /r/x\nHEAD 1\nbranch refs/heads/x\n")).toEqual([
      { path: "/r/x", branch: "x", head: "1", main: false },
    ]);
  });

  it("parses branches and log lines (a subject may hold the separator)", () => {
    expect(parseBranches(`main${US}1\nfeat/x${US}2\n\n`, "main")).toEqual([
      { name: "main", sha: "1", default: true },
      { name: "feat/x", sha: "2", default: false },
    ]);
    expect(parseLog(`${"d".repeat(40)}${US}ddddddd${US}2026-01-01T00:00:00Z${US}a${US}b\n`)).toEqual([
      { sha: "d".repeat(40), short: "ddddddd", date: "2026-01-01T00:00:00Z", subject: `a${US}b` },
    ]);
  });

  it("parses the find walk: a .git directory once, a .git file twice in a row, nothing too deep or outside", () => {
    const out = [
      `${ROOT}/.git`,
      `${ROOT}/svc/.git`,
      `${ROOT}/lib/sub/.git`,
      `${ROOT}/lib/sub/.git`,
      `${ROOT}/a/b/c/.git`,
      `${ROOT}/a/b/c/d/.git`,
      "/elsewhere/.git",
      `${ROOT}/wt/.git`,
      `${ROOT}/wt/.git`,
      "",
    ].join("\n");
    expect(parseWalk(out, ROOT)).toEqual({
      dirs: [ROOT, `${ROOT}/svc`, `${ROOT}/a/b/c`],
      gitfiles: [`${ROOT}/lib/sub`, `${ROOT}/wt`],
    });
    // Prints each .git directory once and each .git file twice; never
    // descends into hidden directories or the skipped names.
    const args = walkArgs(ROOT);
    expect(args.slice(0, 6)).toEqual(["-H", ROOT, "-mindepth", "1", "-maxdepth", "4"]);
    expect(args.join(" ")).toContain("-name .git -type f -print -print");
    for (const n of [".*", "node_modules", "target", "release-testing-worktrees"]) expect(args).toContain(n);
  });

  it("the repository walk (real find and git) finds nested repos and submodules, keeps a linked-worktree folder, skips linked worktrees, hidden, skipped and too-deep directories", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { execFileSync, spawnSync } = await import("node:child_process");
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-walk-")));
    const g = (...a: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], {
        stdio: "pipe",
      });
    try {
      const main = path.join(tmp, "main");
      const at = (rel: string) => path.join(tmp, "root", rel);
      g("init", "-q", main);
      g("-C", main, "commit", "-q", "--allow-empty", "-m", "init");
      // The folder itself is a linked worktree (gitfile), with a nested repo,
      // a submodule-style gitfile (git dir under .git/modules), a linked
      // worktree with a repo inside it, a repo in node_modules, a hidden one
      // and one too deep.
      const root = path.join(tmp, "root");
      g("-C", main, "worktree", "add", "-q", "--detach", root);
      g("init", "-q", at("svc"));
      fs.mkdirSync(path.join(main, ".git", "modules"), { recursive: true });
      g("init", "-q", "--separate-git-dir", path.join(main, ".git", "modules", "sub"), at("lib/sub"));
      g("init", "-q", at("a/b/ok"));
      g("-C", main, "worktree", "add", "-q", "--detach", at("wt"));
      g("init", "-q", at("wt/inner"));
      g("init", "-q", at("node_modules/pkg"));
      g("init", "-q", at(".hidden/r"));
      g("init", "-q", at("a/b/c/too-deep"));
      setHandlers({
        peckboard_list_folders: () => ({ folders: [{ id: "rt", name: "root", path: root }] }),
        peckboard_exec: ({ command, args, folder_id }: any) => {
          // Core runs the program in the named folder.
          expect(folder_id).toBe("rt");
          const r = spawnSync(command, args, { cwd: root, encoding: "utf8" });
          return { exit_code: r.status, stdout: r.stdout, stderr: r.stderr };
        },
      });
      requireFolder("rt");
      const repos = discoverRepos(root).map((r) => r.name);
      expect(repos).toEqual([".", "a/b/ok", "lib/sub", "svc"]);
      const programs = new Set(
        hostCalls.filter((c) => c.name === "peckboard_exec").map((c) => c.input.command),
      );
      expect(programs).toEqual(new Set(["find", "git"]));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("ref and path validation", () => {
  it("accepts plain refs and shas", () => {
    for (const r of ["main", "feature/refunds", "v1.2.3", FEAT, "release_2026"]) expect(assertPlainRef("base", r)).toBe(r);
  });
  it("rejects option-like and odd refs", () => {
    for (const r of ["--output=/tmp/x", "-n1", "a..b", "main~1", "HEAD^", "a b", "x:y", "a//b", ".hidden", "x.lock", "a/", "@{-1}", "$(id)"]) {
      expect(() => assertPlainRef("base", r)).toThrow(/not a plain ref name/);
    }
    expect(() => assertPlainRef("base", "")).toThrow("base is required");
  });
  it("rejects paths outside the folder or not normalized", () => {
    expect(assertPathInside("repo_path", NESTED, ROOT)).toBe(NESTED);
    for (const p of ["/work/shopping", "/work", "relative/x", "/work/shop/../etc", "/work/shop/./svc", "/work/shop//svc"]) {
      expect(() => assertPathInside("repo_path", p, ROOT)).toThrow();
    }
  });
});

describe("GET options", () => {
  it("lists repositories, in-folder worktrees, branches and commits", () => {
    const r = get("options", "folder_id=f1");
    expect(r.status).toBe(200);
    const o = r.json;
    expect(o.folder).toEqual({ id: "f1", name: "shop", path: ROOT });
    expect(o.repos).toEqual([
      { path: ROOT, name: "." },
      { path: NESTED, name: "svc" },
    ]);
    expect(o.repo).toBe(ROOT);
    expect(o.default_branch).toBe("main");
    // outside the folder, prunable and the planner's own worktrees are hidden
    expect(o.worktrees.map((w: any) => w.path)).toEqual([ROOT, LINKED]);
    expect(o.worktree).toBe(ROOT);
    expect(o.branches).toEqual([
      { name: "main", sha: MAIN_TIP, default: true },
      { name: "feature/refunds", sha: FEAT, default: false },
    ]);
    expect(o.ref).toBe("main");
    expect(o.commits.map((c: any) => c.short)).toEqual(["aaaaaaa", "bbbbbbb"]);
    expect(o.commits[0]).toEqual({ sha: MAIN_TIP, short: "aaaaaaa", subject: "Bump deps", date: "2026-12-08T10:00:00+00:00" });
    expect(o.base_commits).toEqual(o.commits);
  });

  it("a chosen worktree defaults the commits to its branch; base commits stay on the default branch", () => {
    const o = get("options", `folder_id=f1&repo=${encodeURIComponent(ROOT)}&worktree=${encodeURIComponent(LINKED)}`).json;
    expect(o.worktree).toBe(LINKED);
    expect(o.ref).toBe("feature/refunds");
    expect(o.commits[0].subject).toBe("Add order refunds");
    expect(o.base_commits[0].subject).toBe("Bump deps");
  });

  it("passes every git value as its own argv item behind -C", () => {
    get("options", "folder_id=f1&ref=feature/refunds");
    const execs = hostCalls.filter((c) => c.name === "peckboard_exec" && c.input.command === "git");
    expect(execs.length).toBeGreaterThan(3);
    for (const c of execs) expect(c.input.args.slice(0, 2)).toEqual(["-C", ROOT]);
    const log = execs.find((c) => c.input.args[2] === "log" && c.input.args.includes("feature/refunds"))!;
    expect(log.input.args.slice(-3)).toEqual(["--end-of-options", "feature/refunds", "--"]);
  });

  it("a folder without repositories returns empty lists", () => {
    const o = get("options", "folder_id=f2").json;
    expect(o.repos).toEqual([]);
    expect(o.repo).toBeNull();
    expect(o.commits).toEqual([]);
  });

  it("rejects bad folders, repositories, worktrees and refs", () => {
    expect(get("options", "").json.error).toBe("folder_id is required");
    expect(get("options", "folder_id=nope").json.error).toBe("folder nope not found; folders: f1 (shop), f2 (empty)");
    expect(get("options", "folder_id=f1&repo=/etc").json.error).toMatch(/not inside the folder/);
    expect(get("options", `folder_id=f1&repo=${encodeURIComponent(ROOT + "/../x")}`).json.error).toMatch(/not an absolute normalized path/);
    expect(get("options", `folder_id=f1&repo=${encodeURIComponent(ROOT + "/web")}`).json.error).toMatch(/not a git repository found/);
    expect(get("options", "folder_id=f1&worktree=/elsewhere/outside").status).toBe(400);
    expect(get("options", `folder_id=f1&worktree=${encodeURIComponent(ROOT + "/svc")}`).json.error).toMatch(/not a worktree/);
    const bad = get("options", "folder_id=f1&ref=--output%3D%2Ftmp%2Fx");
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/ref .* is not a plain ref name/);
    expect(hostCalls.some((c) => c.name === "peckboard_exec" && c.input.args.some((x: string) => x.startsWith("--output")))).toBe(false);
  });
});

describe("POST start", () => {
  it("creates the run, the session with the contract, the index, and sends the kickoff", () => {
    const r = post("start", START);
    expect(r.status).toBe(200);
    const id = r.json.run.id;
    const run = docs[`runs/${id}`];
    expect(run).toMatchObject({
      folder_id: "f1",
      repo_path: ROOT,
      worktree_path: LINKED,
      mode: "branch",
      base_ref: "main",
      base_sha: MAIN_TIP,
      target_ref: "feature/refunds @ ccccccc",
      target_sha: FEAT,
      model: MODEL,
      session_id: "sess-new",
      started_by: "user:u1",
      status: "mapping",
      phase: "diff",
      progress_seq: 0,
      idle_ends: 0,
    });
    expect(r.json.run.verdict.text).toBe("Not ready");
    expect(docs["session_index/sess-new"]).toEqual({ run_id: id });
    expect(sessionsCreated).toHaveLength(1);
    const s = sessionsCreated[0];
    expect(s).toMatchObject({ folder_id: "f1", name: "Release test: feature/refunds @ ccccccc", model: MODEL });
    expect(s.system_prompt).toContain(`git -C ${ROOT} diff ${MAIN_TIP}..${FEAT}`);
    expect(s.system_prompt).toContain(`${ROOT}/release-testing-worktrees/${id}`);
    expect(s.system_prompt).toContain("graphify");
    expect(s.system_prompt).toContain("Never report passed without having run the test");
    expect(s.system_prompt).toContain("worktree remove");
    expect(s.system_prompt).toContain("live_run_ids");
    expect(sent).toEqual([{ session_id: "sess-new", text: expect.stringContaining(`run ${id}`) }]);
    expect(docs[`activity/${id}`].items.map((l: any) => l.text)).toEqual([
      "Planner session started",
      `Run started: main → feature/refunds @ ccccccc with ${MODEL}`,
    ]);
  });

  it("mode commits needs both commits on the default branch, base an ancestor of target", () => {
    const r = post("start", { ...START, mode: "commits", base: BASE, target: "main" });
    expect(r.status).toBe(200);
    expect(r.json.run).toMatchObject({ base_ref: "main @ bbbbbbb", target_ref: "main", target_sha: MAIN_TIP });
    expect(post("start", { ...START, mode: "commits", base: BASE, target: FEAT }).json.error).toMatch(
      /not a commit on the default branch main/,
    );
    expect(post("start", { ...START, mode: "commits", base: "main", target: BASE }).json.error).toMatch(
      /not an ancestor of target/,
    );
  });

  it("mode branch needs the target off the default branch, on another branch, and the base on the default branch", () => {
    expect(post("start", { ...START, target: "main", base: BASE }).json.error).toMatch(/already on the default branch main/);
    expect(post("start", { ...START, base: FEAT, target: "feature/refunds" }).json.error).toMatch(/same commit/);
    expect(post("start", { ...START, base: "feature/refunds", target: "main" }).json.error).toMatch(/base feature\/refunds is not a commit on the default branch main/);
  });

  it("rejects bad refs, paths, modes, models and fields before anything is written", () => {
    const before = Object.keys(docs).length;
    const cases: [any, RegExp][] = [
      [{ ...START, base: "--upload-pack=x" }, /base .* is not a plain ref name/],
      [{ ...START, target: "main;rm" }, /target .* is not a plain ref name/],
      [{ ...START, target: "nosuch" }, /target 'nosuch' is not a commit/],
      [{ ...START, repo_path: "/etc" }, /not inside the folder/],
      [{ ...START, repo_path: `${ROOT}/svc/../..` }, /not an absolute normalized path/],
      [{ ...START, worktree_path: "/elsewhere/outside" }, /not inside the folder/],
      [{ ...START, mode: "yolo" }, /mode must be one of branch, commits/],
      [{ ...START, model: "claude:nope" }, /not an available thinking model/],
      [{ ...START, extra: 1 }, /unknown field extra/],
      [{ ...START, folder_id: "zz" }, /folder zz not found/],
    ];
    for (const [body, re] of cases) {
      const r = post("start", body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error).toMatch(re);
    }
    expect(Object.keys(docs).length).toBe(before);
    expect(sessionsCreated).toEqual([]);
  });

  it("a session that cannot be created leaves the run failed with the reason", () => {
    install({
      peckboard_orchestrate_create_session: () => ({ error: "model not available" }),
    });
    const r = post("start", START);
    expect(r.json.run.status).toBe("failed");
    expect(r.json.run.error).toMatch(/could not create the planner session: model not available/);
  });

  it("the default model is the strongest Claude model and never Fable", () => {
    expect(
      pickDefaultModel([
        { id: "claude:claude-fable-5-2", display_name: "", provider: "claude", account_id: null, thinking: true, tier: 9 },
        { id: "claude:claude-sonnet-5-5", display_name: "", provider: "claude", account_id: null, thinking: true, tier: 2 },
        { id: "claude:claude-opus-5-5", display_name: "", provider: "claude", account_id: null, thinking: true, tier: 3 },
      ]),
    ).toBe("claude:claude-opus-5-5");
    const { model: _m, ...noModel } = START;
    expect(post("start", noModel).json.run.model).toBe(MODEL);
  });
});

describe("cancel, delete, message", () => {
  it("cancel terminates the session and marks the run cancelled", () => {
    expect(post("cancel", { id: "run1" }).json).toEqual({ ok: true });
    expect(docs["runs/run1"].status).toBe("cancelled");
    expect(docs["runs/run1"].now).toMatch(/release-testing-worktrees\/run1/);
    expect(terminated).toEqual([PLANNER]);
    // planner tools are refused afterwards
    expect(refused("release_testing_finish", { summary: "x" })).toMatch(/cancelled/);
    // cancelling again is a no-op
    expect(post("cancel", { id: "run1" }).json).toEqual({ ok: true });
    expect(terminated).toEqual([PLANNER]);
    expect(post("cancel", { id: "zz" }).json.error).toBe("run zz not found");
  });

  it("delete removes every document of the run and its index entry, but leaves the session", () => {
    install();
    docs["runs/run1"] = { ...docs["runs/run1"], status: "mapping", phase: "trace", mapping_done: false };
    ok("release_testing_set_symbols", { base_sha: BASE_SHA, target_sha: TARGET_SHA, symbols: [{ name: "f", file: "a.ts", side: "both" }] });
    ok("release_testing_trace", { symbol_id: "S1", state: "tracing" });
    ok("release_testing_trace", {
      symbol_id: "S1",
      state: "done",
      routes: [{ key: "GET /x", entry_kind: "http", title: "x", hops: [{ name: "f", file: "a.ts" }] }],
    });
    docs["runs/other"] = { ...docs["runs/run1"], id: "other", session_id: "s-other" };
    expect(post("delete", { id: "run1" }).json).toEqual({ ok: true });
    expect(Object.keys(docs).filter((k) => k.includes("run1") || k.endsWith(PLANNER))).toEqual([]);
    expect(docs["runs/other"]).toBeDefined();
    expect(terminated).toEqual([PLANNER]); // live planner stopped, session not deleted
    expect(hostCalls.some((c) => c.name.includes("delete_session"))).toBe(false);
  });

  it("message sends the owner's text to the planner", () => {
    expect(post("message", { id: "run1", text: "Also test the CSV export" }).json).toEqual({ ok: true });
    expect(sent).toEqual([{ session_id: PLANNER, text: expect.stringContaining("Also test the CSV export") }]);
    expect(docs["activity/run1"].items[0].text).toBe("Owner: Also test the CSV export");
    expect(post("message", { id: "run1", text: "  " }).json.error).toBe("text is required");
    expect(post("message", { id: "run1", text: "x".repeat(4001) }).json.error).toMatch(/limit of 4000/);
    post("cancel", { id: "run1" });
    expect(post("message", { id: "run1", text: "hi" }).json.error).toMatch(/cancelled/);
  });
});

describe("watchdog", () => {
  const ended = (outcome = "completed", session_id = PLANNER) =>
    JSON.parse(dispatch("session.agent.ended", { session_id, outcome, reason: null }));

  it("a turn without a tool call gets one nudge; a second in a row fails the run", () => {
    expect(ended().payload).toEqual({ ok: true, nudged: true });
    expect(docs["runs/run1"].idle_ends).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].session_id).toBe(PLANNER);
    expect(sent[0].text).toMatch(/without calling any release_testing tool/);
    expect(ended().payload).toEqual({ ok: true, failed: true });
    const run = docs["runs/run1"];
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/ended 2 turns in a row without calling a release_testing tool/);
    expect(sent).toHaveLength(1);
    expect(docs["activity/run1"].items[0].status).toBe("failed");
  });

  it("any planner tool call resets the count; a progress end sends nothing", () => {
    docs["runs/run1"] = { ...docs["runs/run1"], status: "mapping", phase: "diff", mapping_done: false };
    ended();
    expect(docs["runs/run1"].idle_ends).toBe(1);
    ok("release_testing_phase", { phase: "trace" });
    expect(docs["runs/run1"].idle_ends).toBe(0);
    sent.length = 0;
    expect(ended().payload).toEqual({ ok: true, progress: true });
    expect(docs["runs/run1"].seq_at_last_end).toBe(docs["runs/run1"].progress_seq);
    expect(sent).toEqual([]);
    // the next silent turn is again only nudged, not failed
    expect(ended().payload).toEqual({ ok: true, nudged: true });
  });

  it("ignores finished runs and sessions that are not a planner", () => {
    docs["runs/run1"].status = "idle";
    expect(ended().payload).toEqual({ ok: true, live: false });
    expect(ended("completed", "someone-else").payload).toEqual({ ok: true });
    expect(sent).toEqual([]);
  });

  it("GET state fails a live run whose planner session is gone", () => {
    sessionsAlive.delete(PLANNER);
    const s = get("state");
    expect(s.json.runs[0].status).toBe("failed");
    expect(s.json.runs[0].error).toMatch(/planner session sess-planner no longer exists/);
    expect(docs["runs/run1"].status).toBe("failed");
  });
});

describe("first planner call", () => {
  it("returns the live run ids once", () => {
    install();
    docs["runs/run1"] = { ...docs["runs/run1"], status: "mapping", phase: "diff", mapping_done: false };
    docs["runs/old"] = { ...docs["runs/run1"], id: "old", session_id: "s-old", status: "cancelled" };
    const first = ok("release_testing_phase", { phase: "diff" });
    expect(first.live_run_ids).toEqual(["run1"]);
    expect(first.worktrees_note).toMatch(/release-testing-worktrees/);
    const second = ok("release_testing_phase", { phase: "trace" });
    expect(second.live_run_ids).toBeUndefined();
  });
});

describe("any-session tools", () => {
  it("release_testing_start from a session uses its folder and records it as the starter", () => {
    const { folder_id: _f, ...args } = START;
    const v = JSON.parse(
      dispatch("mcp.tool.invoke", {
        tool: "release_testing_start",
        arguments: args,
        context: { sessionId: "sess-user", folderId: "f1" },
      }),
    );
    expect(v.payload.error).toBeUndefined();
    const id = v.payload.run.id;
    expect(docs[`runs/${id}`].started_by).toBe("session:sess-user");
    expect(sessionsCreated[0].folder_id).toBe("f1");
  });

  it("a planner session is refused release_testing_start", () => {
    expect(refused("release_testing_start", START, PLANNER)).toMatch(/planner session cannot start runs/);
    expect(sessionsCreated).toEqual([]);
  });

  it("list, get and cancel work from any session", () => {
    const list = ok("release_testing_list", {}, "sess-user");
    expect(list.runs.map((r: any) => r.id)).toEqual(["run1"]);
    expect(list.runs[0].verdict).toBe("Not ready");
    const g = ok("release_testing_get", { id: "run1" }, "sess-user");
    expect(g.run.id).toBe("run1");
    expect(g.verdict.ready).toBe(false);
    expect(refused("release_testing_get", { id: "nope" }, "sess-user")).toBe(
      "run nope not found; call release_testing_list for run ids",
    );
    expect(ok("release_testing_cancel", { id: "run1" }, "sess-user")).toMatchObject({ ok: true, id: "run1", status: "cancelled" });
    expect(terminated).toEqual([PLANNER]);
  });

  it("the system prompt names the run's inputs", () => {
    const p = systemPrompt({ ...docs["runs/run1"] });
    expect(p).toContain("Run id: run1");
    expect(p).toContain(`Base: main~3 = ${BASE_SHA}`);
    expect(p).toContain(`commit ${TARGET_SHA}`);
  });
});

describe("release_testing_options and start through MCP", () => {
  /// A tool call from an ordinary session in folder f1.
  const mcp = (tool: string, args: unknown, ctx: Record<string, unknown> = { sessionId: "sess-user", folderId: "f1" }) =>
    JSON.parse(dispatch("mcp.tool.invoke", { tool, arguments: args, context: ctx })).payload;

  it("returns the same repositories, worktrees, branches and commits as GET options, defaulting to the caller's folder", () => {
    const o = mcp("release_testing_options", {});
    const page = get("options", "folder_id=f1").json;
    expect(o.error).toBeUndefined();
    expect(o.folder).toEqual(page.folder);
    expect(o.repos).toEqual(page.repos);
    expect(o.repo).toBe(page.repo);
    expect(o.worktrees).toEqual(page.worktrees);
    expect(o.worktree).toBe(page.worktree);
    expect(o.branches).toEqual(page.branches);
    expect(o.default_branch).toBe("main");
    expect(o.commits).toEqual(page.commits);
    expect(o.base_commits).toEqual(page.base_commits);
    expect(o.commits_cut).toBe(false);
    expect(o.models.map((m: any) => m.id)).toEqual([MODEL]); // Fable is never offered
    expect(o.default_model).toBe(MODEL);
    expect(o.page_hint).toMatch(/Release Testing in the Peckboard sidebar/);
  });

  it("narrows by worktree and ref, cuts commit lists at commit_limit and says so", () => {
    const o = mcp("release_testing_options", { worktree: LINKED, ref: "feature/refunds", commit_limit: 1 });
    expect(o.worktree).toBe(LINKED);
    expect(o.ref).toBe("feature/refunds");
    expect(o.commits.map((c: any) => c.sha)).toEqual([FEAT]);
    expect(o.commits_cut).toBe(true);
    expect(o.base_commits).toHaveLength(1);
    expect(o.base_commits_cut).toBe(true);
  });

  it("refuses bad input with the valid choices", () => {
    expect(mcp("release_testing_options", {}, { sessionId: "x" }).error).toMatch(/folder_id is required/);
    expect(mcp("release_testing_options", { folder_id: "zz" }).error).toMatch(/folder zz not found; folders: f1 \(shop\)/);
    expect(mcp("release_testing_options", { repo: `${ROOT}/web` }).error).toMatch(/found: \/work\/shop/);
    expect(mcp("release_testing_options", { commit_limit: 0 }).error).toMatch(/commit_limit must be an integer from 1 to 100/);
    expect(mcp("release_testing_options", { nope: 1 }).error).toMatch(/unknown argument nope/);
  });

  it("a run started from picked options is reported by release_testing_status as GET run shows it", () => {
    const o = mcp("release_testing_options", {});
    const started = mcp("release_testing_start", {
      repo_path: o.repo,
      worktree_path: o.worktree,
      mode: "commits",
      base: o.base_commits[1].sha,
      target: o.base_commits[0].sha,
      model: o.default_model,
    });
    expect(started.error).toBeUndefined();
    expect(started.run).toMatchObject({ status: "mapping", base_sha: BASE, target_sha: MAIN_TIP, model: MODEL });
    expect(started.page_hint).toMatch(/sidebar/);
    const s = mcp("release_testing_status", { id: started.run.id });
    const g = get("run", `id=${started.run.id}`).json;
    expect(s).toMatchObject({ id: g.run.id, status: g.run.status, phase: g.run.phase, now: g.run.now });
    expect(s.verdict.text).toBe(g.verdict.text);
    expect(s.session_id).toBe("sess-new");
  });

  it("start errors name the valid repositories, branches and models", () => {
    const base = { repo_path: ROOT, mode: "commits", base: BASE, target: "main", model: MODEL };
    expect(mcp("release_testing_start", { ...base, target: "nosuch" }).error).toMatch(
      /target 'nosuch' is not a commit in \/work\/shop; branches: main, feature\/refunds, or a commit sha/,
    );
    const badModel = mcp("release_testing_start", { ...base, model: "claude:nope" }).error;
    expect(badModel).toBe("model claude:nope is not an available thinking model; available: claude:claude-opus-5-5@acc_1");
    expect(mcp("release_testing_start", { ...base, repo_path: `${ROOT}/web` }).error).toMatch(
      /is not a git repository found in folder shop; found: \/work\/shop, \/work\/shop\/svc/,
    );
    expect(mcp("release_testing_start", { ...base, mode: "x" }).error).toMatch(/mode must be one of branch, commits/);
    expect(sessionsCreated).toEqual([]);
  });
});

// keep the unused helper import honest
void callTool;
