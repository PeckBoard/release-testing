// The component entry (`handle(hook, payload-string)`) over fake host
// functions installed with the SDK's `setHostFunctionsForTesting`, including
// calls the operator's grant denies (the host throws `denied: …`, the SDK
// raises a `HostError`).

import { beforeEach, describe, expect, it } from "vitest";
import { hostCalls } from "./fakeHost";
import { BASE_SHA, PLANNER, TARGET_SHA, ok, seedRun, seedSymbolAndRoute } from "./seed";
import { handle } from "../src/index";
import { API, PAGE_PATH } from "../src/http";

function call(hook: string, payload: unknown): any {
  return JSON.parse(handle(hook, JSON.stringify(payload)));
}

function authed(method: string, path: string, body?: unknown, query = ""): { status: number; json: any } {
  const v = call("http.request.authed", {
    method,
    path: `${API}/${path}`,
    query,
    body: body === undefined ? "" : JSON.stringify(body),
    user: { id: "u1" },
  });
  expect(v.verdict).toBe("allow");
  return { status: v.payload.status, json: JSON.parse(v.payload.body) };
}

const denied = (what: string) => () => {
  throw new Error(`denied: capability '${what}' is not granted`);
};

const ROOT = "/home/u/shop";

describe("handle", () => {
  beforeEach(() => {
    seedRun();
  });

  it("serves the page from a JSON payload string", () => {
    const v = call("http.request.before", { method: "GET", path: PAGE_PATH });
    expect(v.payload.status).toBe(200);
    expect(v.payload.body).toContain("<title>Release Testing</title>");
  });

  it("treats an empty or malformed payload as an empty object", () => {
    expect(JSON.parse(handle("http.request.before", "")).payload.status).toBe(404);
    expect(JSON.parse(handle("mcp.tool.invoke", "{not json")).verdict).toBe("cancel");
    expect(JSON.parse(handle("timer.tick", "{}")).verdict).toBe("skip");
  });

  it("delivers session.agent.ended to the watchdog, which nudges through orchestrate_send", () => {
    const v = call("session.agent.ended", { session_id: PLANNER, outcome: "completed" });
    expect(v).toEqual({ verdict: "allow", payload: { ok: true, nudged: true } });
    const send = hostCalls.find((c) => c.name === "peckboard_orchestrate_send");
    expect(send?.input.session_id).toBe(PLANNER);
  });
});

describe("git through exec with -C <absolute path> and cwd", () => {
  it("options: the find walk and git run in the folder's absolute path", () => {
    seedRun(
      {},
      {
        peckboard_list_folders: () => ({ folders: [{ id: "f1", name: "shop", path: ROOT }] }),
        peckboard_exec: ({ command, args, cwd }: any) => {
          if (command === "find") {
            expect(args.slice(0, 2)).toEqual(["-H", ROOT]);
            expect(cwd).toBe(ROOT);
            return { exit_code: 0, stdout: `${ROOT}/.git\n`, stderr: "" };
          }
          expect(args.slice(0, 2)).toEqual(["-C", ROOT]);
          expect(cwd).toBe(ROOT);
          if (args[2] === "worktree")
            return {
              exit_code: 0,
              stdout: `worktree ${ROOT}\nHEAD ${TARGET_SHA}\nbranch refs/heads/main\n`,
              stderr: "",
            };
          if (args[2] === "for-each-ref") return { exit_code: 0, stdout: `main\u001f${TARGET_SHA}\n`, stderr: "" };
          if (args[2] === "symbolic-ref") return { exit_code: 1, stdout: "", stderr: "" };
          if (args[2] === "log")
            return {
              exit_code: 0,
              stdout: `${TARGET_SHA}\u001f2222222\u001f2026-12-09T10:00:00+00:00\u001fTip`,
              stderr: "",
            };
          return { exit_code: 128, stdout: "", stderr: "unexpected" };
        },
      },
    );
    const r = authed("GET", "options", undefined, "folder_id=f1");
    expect(r.status).toBe(200);
    expect(r.json.repos).toEqual([{ path: ROOT, name: "." }]);
    expect(r.json.default_branch).toBe("main");
    expect(r.json.commits[0].sha).toBe(TARGET_SHA);
    const programs = hostCalls.filter((c) => c.name === "peckboard_exec").map((c) => c.input.command);
    expect(new Set(programs)).toEqual(new Set(["find", "git"]));
  });

  it("a denied find walk falls back to git rev-parse --show-toplevel", () => {
    seedRun(
      {},
      {
        peckboard_list_folders: () => ({ folders: [{ id: "f1", name: "shop", path: ROOT }] }),
        peckboard_exec: ({ command, args }: any) => {
          if (command === "find") throw new Error("denied: program 'find' is not granted");
          if (args[2] === "rev-parse") return { exit_code: 0, stdout: `${ROOT}\n`, stderr: "" };
          if (args[2] === "worktree")
            return { exit_code: 0, stdout: `worktree ${ROOT}\nHEAD ${BASE_SHA}\nbranch refs/heads/main\n`, stderr: "" };
          if (args[2] === "for-each-ref") return { exit_code: 0, stdout: `main\u001f${BASE_SHA}\n`, stderr: "" };
          if (args[2] === "symbolic-ref") return { exit_code: 1, stdout: "", stderr: "" };
          if (args[2] === "log") return { exit_code: 0, stdout: "", stderr: "" };
          return { exit_code: 128, stdout: "", stderr: "unexpected" };
        },
      },
    );
    const r = authed("GET", "options", undefined, "folder_id=f1");
    expect(r.status).toBe(200);
    expect(r.json.repos).toEqual([{ path: ROOT, name: "." }]);
  });

  it("a denied git (exec not granted) is a 400 naming the denial", () => {
    seedRun(
      {},
      {
        peckboard_list_folders: () => ({ folders: [{ id: "f1", name: "shop", path: ROOT }] }),
        peckboard_exec: denied("exec"),
      },
    );
    // The walk's failure is tolerated; the git fallback's denial is the answer.
    const r = authed("GET", "options", undefined, "folder_id=f1");
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/^denied: capability 'exec'/);
    const s = authed("POST", "start", { folder_id: "f1", base: "main", target: "feature" });
    expect(s.status).toBe(400);
    expect(s.json.error).toMatch(/^denied: capability 'exec'/);
    expect(hostCalls.some((c) => c.name === "peckboard_orchestrate_create_session")).toBe(false);
  });

  it("a folder outside the granted read path: core's working-directory denial is the answer", () => {
    const msg = `denied: working directory: path '/srv/shop' (resolved '/srv/shop') is outside the granted read prefixes`;
    seedRun(
      {},
      {
        peckboard_list_folders: () => ({ folders: [{ id: "f1", name: "shop", path: "/srv/shop" }] }),
        peckboard_exec: ({ cwd }: any) => {
          expect(cwd).toBe("/srv/shop");
          throw new Error(msg);
        },
      },
    );
    const r = authed("GET", "options", undefined, "folder_id=f1");
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("outside the granted read prefixes");
    const execs = hostCalls.filter((c) => c.name === "peckboard_exec").map((c) => c.input.command);
    expect(execs).toEqual(["find", "git"]);
  });
});

describe("denied host calls", () => {
  it("issue-card: a denied create_card is a 400 and no card is recorded", () => {
    const { docs } = seedRun(
      {},
      {
        peckboard_list_projects: () => ({ projects: [{ id: "p1", name: "Shop", folder_id: "f1", status: "active" }] }),
        peckboard_create_card: denied("cards"),
      },
    );
    seedSymbolAndRoute();
    ok("release_testing_plan_test", { route_id: "R1", kind: "api", name: "refund_once", proofs: ["http"] });
    ok("release_testing_test_result", {
      test_id: "R1.T1",
      state: "failed",
      commit: TARGET_SHA,
      evidence: "2 rows",
      issue: { summary: "Refund twice writes two rows" },
    });
    const r = authed("POST", "issue-card", { id: "run1", route_id: "R1", project_id: "p1" });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/^denied: capability 'cards'/);
    expect(docs["issue_cards/run1"]).toBeUndefined();
  });

  it("state: a denied list_models is a 400 naming the denial", () => {
    seedRun({}, { peckboard_list_models: denied("models") });
    const r = authed("GET", "state");
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/denied: capability 'models'/);
  });

  it("watchdog: a denied orchestrate_send fails the run with the reason", () => {
    const { docs } = seedRun({}, { peckboard_orchestrate_send: denied("sessions-orchestrate") });
    const v = call("session.agent.ended", { session_id: PLANNER, outcome: "completed" });
    expect(v.payload).toEqual({ ok: true, failed: true });
    expect(docs["runs/run1"].status).toBe("failed");
    expect(docs["runs/run1"].error).toMatch(/could not be resumed: denied/);
  });
});
