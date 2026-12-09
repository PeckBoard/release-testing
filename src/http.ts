// HTTP surfaces: the served Release Testing page (`http.request.before`) and
// the authenticated app-UI endpoints (`http.request.authed`) it drives. The
// page is sandboxed with no same-origin access; it goes through the standard
// parent-proxied fetch bridge, so these routes are the whole contract between
// the two halves of the plugin. The page is GLOBAL (a sidebar entry): every
// folder-specific action names its folder explicitly.

import { htmlResponse, jsonResponse, errMsg } from "./verdict";
import { PAGE } from "./page";
import { pageState, runDetail, runSummary } from "./state";
import { gitOptions } from "./git";
import { cancelRun, checkLiveSessions, checkRunSession, deleteRun, messageRun, startRun } from "./runs";
import { ackSymbol, issueCard, pageProjects } from "./actions";
import { getRun } from "./store";

export const PAGE_PATH = "/plugin-api/v1/release-testing";
export const API = "/api/plugin-ui/release-testing";

function up(v: unknown): string {
  return (typeof v === "string" ? v : "").toUpperCase();
}
function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function parseBody(body: string): any {
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch (e) {
    throw new Error("invalid request body: " + errMsg(e));
  }
}

/// Extract and URL-decode `name`'s value from a `&`-separated query string.
export function queryParam(query: string, name: string): string | undefined {
  for (const pair of query.replace(/^\?/, "").split("&")) {
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    if (pair.slice(0, idx) !== name) continue;
    const v = pair.slice(idx + 1);
    try {
      return decodeURIComponent(v.replace(/\+/g, "%20"));
    } catch (_e) {
      return v;
    }
  }
  return undefined;
}

/// Serve the page shell.
export function serveHttp(payload: any): string {
  if (up(payload?.method) === "GET" && str(payload?.path) === PAGE_PATH) {
    return htmlResponse(200, PAGE);
  }
  return htmlResponse(404, "<!doctype html><title>Not found</title><p>Not found.</p>");
}

type Handler = (body: any, query: string, payload: any) => unknown;

/// The signed-in user core verified for this request.
function userOf(payload: any): string {
  const id = payload?.user?.id;
  return typeof id === "string" && id ? `user:${id}` : "user";
}

/// `GET run`, plus `session_gone` so the page can disable the actions that
/// message the planner. A live run whose session is gone is failed first.
function runWithSession(id: string): unknown {
  const run = id ? getRun(id) : null;
  const gone = run ? checkRunSession(run) : false;
  return { ...runDetail(id), session_gone: gone };
}

const ROUTES: Record<string, Handler> = {
  [`GET ${API}/state`]: () => pageState(checkLiveSessions),
  [`GET ${API}/run`]: (_body, query) => runWithSession(queryParam(query, "id") ?? ""),
  [`GET ${API}/projects`]: () => pageProjects(),
  [`GET ${API}/options`]: (_body, query) =>
    gitOptions({
      folder_id: queryParam(query, "folder_id"),
      repo: queryParam(query, "repo"),
      worktree: queryParam(query, "worktree"),
      ref: queryParam(query, "ref"),
    }),
  [`POST ${API}/start`]: (body, _q, payload) => ({ run: runSummary(startRun(body ?? {}, userOf(payload))) }),
  [`POST ${API}/cancel`]: (body) => {
    cancelRun(body?.id, "the owner");
    return { ok: true };
  },
  [`POST ${API}/delete`]: (body) => {
    deleteRun(body?.id);
    return { ok: true };
  },
  [`POST ${API}/message`]: (body) => {
    messageRun(body?.id, body?.text);
    return { ok: true };
  },
  [`POST ${API}/ack-symbol`]: (body) => ackSymbol(body, "The owner"),
  [`POST ${API}/issue-card`]: (body) => issueCard(body, "The owner"),
};

/// The ui_routes declared in the manifest, derived from ROUTES so the two
/// cannot drift.
export const UI_ROUTES = Object.keys(ROUTES);

/// Authenticated app-UI endpoints under /api/plugin-ui/release-testing/*.
/// Errors return `400 {error}`.
export function serveAuthed(payload: any): string {
  const key = `${up(payload?.method)} ${str(payload?.path)}`;
  const handler = ROUTES[key];
  if (!handler) return jsonResponse(404, { error: "not found" });
  try {
    const body = up(payload?.method) === "POST" ? parseBody(str(payload?.body)) : {};
    return jsonResponse(200, handler(body, str(payload?.query), payload));
  } catch (e) {
    return jsonResponse(400, { error: errMsg(e) });
  }
}
