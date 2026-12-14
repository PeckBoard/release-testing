import { beforeEach, describe, expect, it } from "vitest";
import { docStore, hostCalls, setHandlers } from "./fakeHost";
import { dispatch } from "../src/lib";
import { API, PAGE_PATH, UI_ROUTES } from "../src/http";
import { PLANNER_TOOL_SCHEMAS } from "../src/tools";
import { SESSION_TOOL_SCHEMAS } from "../src/sessionTools";
import manifest from "../manifest.json";
import { version } from "../package.json";

function body(out: string): { status: number; json: any; text: string } {
  const v = JSON.parse(out);
  expect(v.verdict).toBe("allow");
  const text: string = v.payload.body;
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch (_e) {
    // html body
  }
  return { status: v.payload.status, json, text };
}

describe("manifest.json", () => {
  const m: any = manifest;

  it("carries the identity and the version of package.json", () => {
    expect(m.id).toBe("release-testing");
    expect(m.name).toBe("Release Testing");
    expect(m.version).toBe(version);
    expect(m.version).toBe("1.0.2");
    expect(m.description.length).toBeGreaterThan(20);
    expect(m.concurrency).toBe(1);
  });

  it("contributes the global sidebar entry and serves its page", () => {
    expect(m.ui.items).toEqual([
      expect.objectContaining({ kind: "sidebar", id: "release-testing", label: "Release Testing", path: PAGE_PATH }),
    ]);
    expect(m.ui.items[0].icon.startsWith("<svg")).toBe(true);
    expect(m.routes.public).toEqual([{ method: "GET", path: PAGE_PATH }]);
  });

  it("declares exactly the authed routes the plugin serves", () => {
    expect(m.routes.authed.map((r: any) => `${r.method} ${r.path}`)).toEqual(UI_ROUTES);
    expect(UI_ROUTES).toContain(`GET ${API}/state`);
    for (const r of m.routes.authed) expect(r.path.startsWith(`/api/plugin-ui/${m.id}/`)).toBe(true);
  });

  it("declares exactly the tool schemas of the sources", () => {
    expect(m.mcp_tools).toEqual(JSON.parse(JSON.stringify([...PLANNER_TOOL_SCHEMAS, ...SESSION_TOOL_SCHEMAS])));
  });

  it("requests only the capabilities the code needs", () => {
    expect([...m.capabilities].sort()).toEqual(
      [
        "cards",
        "exec",
        "exec-folders",
        "models",
        "projects",
        "sessions-orchestrate",
        "sessions-read",
        "store",
        "user-authority",
      ].sort(),
    );
    // No whole-home read, no path grant and no interpreter: git and find,
    // run in the chosen Peckboard folder (`folder_id`, exec-folders).
    expect(m.capabilities).not.toContain("exec-home-read");
    expect(m.capabilities).not.toContain("paths");
    expect(m.exec).toEqual({ programs: ["git", "find"] });
    expect(m.paths ?? []).toEqual([]);
    // sessions-read only carries the watchdog hook's payload.
    expect(m.hooks_only).toEqual(["sessions-read"]);
    expect(m.hooks).toEqual(["mcp.tool.invoke", "http.request.before", "http.request.authed", "session.agent.ended"]);
    // git runs up to 60 s and the walk up to 30 s: both fit with margin.
    expect(m.deadline_secs).toBeGreaterThanOrEqual(60 + 30 + 20);
  });
});

describe("page and routes", () => {
  beforeEach(() => {
    const store = docStore();
    setHandlers({
      ...store.handlers,
      peckboard_list_folders: () => ({ folders: [{ id: "f1", name: "repo", path: "/r" }] }),
      peckboard_list_models: () => ({ models: [{ id: "claude:opus", display_name: "Opus" }] }),
    });
  });

  it("serves the page shell with the bundled script", () => {
    const r = body(dispatch("http.request.before", { method: "GET", path: PAGE_PATH }));
    expect(r.status).toBe(200);
    expect(r.text).toContain("<title>Release Testing</title>");
    expect(r.text).toContain("No runs yet");
  });

  it("404s an unknown public path", () => {
    const r = body(dispatch("http.request.before", { method: "GET", path: "/plugin-api/v1/other" }));
    expect(r.status).toBe(404);
  });

  it("GET state returns no runs plus folders and models", () => {
    const r = body(dispatch("http.request.authed", { method: "GET", path: `${API}/state`, query: "" }));
    expect(r.status).toBe(200);
    expect(r.json.runs).toEqual([]);
    expect(r.json.folders).toEqual([{ id: "f1", name: "repo", path: "/r" }]);
    expect(r.json.models[0].id).toBe("claude:opus");
    expect(hostCalls.map((c) => c.name)).toEqual([
      "peckboard_store_list",
      "peckboard_list_folders",
      "peckboard_list_models",
    ]);
  });

  it("a host error becomes 400 {error}", () => {
    setHandlers({ peckboard_store_list: () => ({ error: "boom" }) });
    const r = body(dispatch("http.request.authed", { method: "GET", path: `${API}/state`, query: "" }));
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: "boom" });
  });

  it("an unknown tool is refused", () => {
    const v = JSON.parse(dispatch("mcp.tool.invoke", { tool: "nope", arguments: {}, context: {} }));
    expect(v.verdict).toBe("cancel");
  });
});
