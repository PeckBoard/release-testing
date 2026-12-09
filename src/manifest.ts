// The plugin manifest JSON body: identity, hooks, permissions, the Release
// Testing page, its authenticated data routes and the MCP tools.

// Single source of truth for the version: package.json (bundled by
// esbuild/vitest via resolveJsonModule). A manifest that self-reports an old
// version makes the registry's "upgrade available" chip permanent.
import { version as VERSION } from "../package.json";
import { PAGE_PATH, UI_ROUTES } from "./http";
import { PLANNER_TOOL_SCHEMAS } from "./tools";
import { SESSION_TOOL_SCHEMAS } from "./sessionTools";

/// Core takes a plugin's id from its wasm file name (`release-testing.wasm`)
/// and its display name from the registry entry; both are also stated here so
/// the manifest reads on its own. Core ignores the two keys.
export const PLUGIN_ID = "release-testing";
export const PLUGIN_NAME = "Release Testing";

const DESCRIPTION =
  "Release Testing: decide whether a commit may go to production. Pick a repository, a " +
  "worktree and two commits; a planner session maps every code route the change touches, " +
  "plans and runs a test for each, and the page shows each route live as untested, planned, " +
  "proven or issue found, with what each test proved (DB, code, gRPC, HTTP, browser, " +
  "manual). The verdict reads Ready only when every route is proven and every changed " +
  "symbol without a route is acknowledged.";

const REPOSITORY = "https://github.com/PeckBoard/release-testing";

// Inline SVG (lucide "shield-check") for the sidebar entry.
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 ' +
  "1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z\"/>" +
  '<path d="m9 12 2 2 4-4"/></svg>';

export const PERMISSIONS = [
  "provide_mcp_tools", // the planner session reports through our tools
  "data_store", // runs, symbols, routes, activity, session index
  "models_read", // model dropdown on the New Run form
  "process_exec", // read-only git (repositories, worktrees, branches, commits) for the form
  "session_orchestrate", // create the planner session in the chosen folder, send, nudge, cancel
  "user_authority", // authenticated page routes
  "contribute_sidebar", // the Release Testing sidebar entry
];

export function manifestObject(): Record<string, unknown> {
  return {
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    description: DESCRIPTION,
    version: VERSION,
    repository: REPOSITORY,

    hooks: ["mcp.tool.invoke", "http.request.before", "http.request.authed", "session.agent.ended"],

    permissions: PERMISSIONS,

    // A GLOBAL page: runs span folders, and each start names its folder.
    sidebar_items: [{ id: PLUGIN_ID, label: PLUGIN_NAME, icon: ICON, path: PAGE_PATH }],

    http_routes: [`GET ${PAGE_PATH}`],

    ui_routes: UI_ROUTES,

    mcp_tools: [...PLANNER_TOOL_SCHEMAS, ...SESSION_TOOL_SCHEMAS],
  };
}

export function manifestJson(): string {
  return JSON.stringify(manifestObject());
}
