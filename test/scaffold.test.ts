import { beforeEach, describe, expect, it } from "vitest";
import { docStore, hostCalls, setHandlers } from "./fakeHost";
import { dispatch } from "../src/lib";
import { manifestObject, PERMISSIONS } from "../src/manifest";
import { API, PAGE_PATH, UI_ROUTES } from "../src/http";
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

describe("manifest", () => {
  const m: any = manifestObject();

  it("carries the identity core requires", () => {
    expect(m.id).toBe("release-testing");
    expect(m.name).toBe("Release Testing");
    expect(m.version).toBe(version);
    expect(m.version).toBe("0.2.0");
    expect(m.description.length).toBeGreaterThan(20);
    expect(m.repository).toBe("https://github.com/PeckBoard/release-testing");
  });

  it("contributes the sidebar entry and serves its page", () => {
    expect(m.sidebar_items).toEqual([
      expect.objectContaining({ id: "release-testing", label: "Release Testing", path: PAGE_PATH }),
    ]);
    expect(m.http_routes).toEqual([`GET ${PAGE_PATH}`]);
    expect(m.ui_routes).toEqual(UI_ROUTES);
    expect(m.ui_routes).toContain(`GET ${API}/state`);
  });

  it("requests only the permissions the plan needs", () => {
    expect(m.permissions).toEqual(PERMISSIONS);
    expect([...m.permissions].sort()).toEqual(
      [
        "contribute_sidebar",
        "data_store",
        "models_read",
        "process_exec",
        "provide_mcp_tools",
        "session_orchestrate",
        "user_authority",
      ].sort(),
    );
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
