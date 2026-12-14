// The Peckboard host functions this plugin calls, through the component SDK.
// `hostCall` throws `HostError` on a denial (`denied: …`), a failed operation
// or an `{"error": …}` reply. Calls stay inside functions so the pure modules
// that import these helpers load under vitest (tests install fakes with
// `setHostFunctionsForTesting`, see test/fakeHost.ts).

import { hostCall } from "peckboard-plugin-sdk";

// ── Plugin document store (capability `store`) ──────────────────────────────
// One document is capped at 256 KiB by core (PLUGIN_DOC_MAX_BYTES).

export function storePut(collection: string, key: string, data: unknown): void {
  hostCall("peckboard_store_put", { collection, key, data });
}

export function storeGet(collection: string, key: string): any {
  const result = hostCall("peckboard_store_get", { collection, key });
  return result?.value ?? null;
}

export function storeList(collection: string): { key: string; value: any }[] {
  const result = hostCall("peckboard_store_list", { collection });
  return Array.isArray(result?.items) ? result.items : [];
}

export function storeDelete(collection: string, key: string): void {
  hostCall("peckboard_store_delete", { collection, key });
}

// ── Folders (capability `projects`) ─────────────────────────────────────────

export interface Folder {
  id: string;
  name: string;
  path: string;
}

export function listFolders(): Folder[] {
  const result = hostCall("peckboard_list_folders", {});
  return Array.isArray(result?.folders) ? result.folders : [];
}

// ── Models (capability `models`) ────────────────────────────────────────────

export interface ModelChoice {
  id: string;
  display_name: string;
  provider: string;
  account_id: string | null;
  thinking: boolean;
  tier: number;
}

export function listModels(): ModelChoice[] {
  const result = hostCall("peckboard_list_models", {});
  return Array.isArray(result?.models) ? result.models : [];
}

// ── Commands (capability `exec`, programs `git` and `find`) ─────────────────
// Argv only, no shell. From a page request on this global sidebar page there
// is no folder scope, so every program runs in the Peckboard folder the run
// is for (`folder_id`, capability `exec-folders`): core makes that folder
// the working directory and lets the program read it (not write it), and
// git is pointed at the repository inside it with `-C <absolute path>`.

export interface ExecResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  timed_out: boolean;
}

/// Run `command` with `args` in the Peckboard folder `folderId` (capability
/// `exec-folders`): core refuses, and audits, the call without that
/// capability; an unknown folder id is an error.
export function exec(command: string, args: string[], timeoutSecs?: number, folderId?: string): ExecResult {
  const input: Record<string, unknown> = { command, args };
  if (timeoutSecs !== undefined) input.timeout_secs = timeoutSecs;
  if (folderId !== undefined) input.folder_id = folderId;
  return hostCall("peckboard_exec", input) as ExecResult;
}

// ── Planner sessions (capability `sessions-orchestrate`) ────────────────────
// Context-free on purpose: they work from a page request, a tool call and
// inside `session.agent.ended` (the watchdog's nudge), and take the target
// folder explicitly, so a run may live in any folder.

/// Create a session in an explicit folder; returns its id.
export function orchestrateCreateSession(input: {
  folder_id: string;
  name: string;
  model: string;
  system_prompt: string;
}): string {
  const result = hostCall("peckboard_orchestrate_create_session", input);
  const id = result?.session?.id;
  if (typeof id !== "string" || !id) {
    throw new Error("session creation returned no session id");
  }
  return id;
}

/// Deliver a user message to a session (starts a turn).
export function orchestrateSend(sessionId: string, text: string): void {
  hostCall("peckboard_orchestrate_send", { session_id: sessionId, text });
}

/// Stop a session's agent process; the transcript stays. Fire-and-forget.
export function orchestrateTerminate(sessionId: string): void {
  hostCall("peckboard_orchestrate_terminate", { session_id: sessionId });
}

/// Whether a session row still exists.
export function sessionExists(sessionId: string): boolean {
  const result = hostCall("peckboard_orchestrate_session_state", { session_id: sessionId });
  return result?.exists === true;
}
// ── Projects (capability `projects`) and cards (capability `cards`) ─────────
// needed; an unknown permission would stop the plugin from loading) ───────────

export interface ProjectInfo {
  id: string;
  name: string;
  folder_id: string | null;
  status: string | null;
}

export function listProjects(): ProjectInfo[] {
  const result = hostCall("peckboard_list_projects", {});
  const list = Array.isArray(result?.projects) ? result.projects : [];
  return list
    .filter((p: any) => p && typeof p.id === "string" && p.id)
    .map((p: any) => ({
      id: p.id,
      name: typeof p.name === "string" && p.name ? p.name : p.id,
      folder_id: typeof p.folder_id === "string" ? p.folder_id : null,
      status: typeof p.status === "string" ? p.status : null,
    }));
}

/// Create a card in a project's backlog; returns the new card's id. Core
/// skips the card-creation hook and the board broadcast for plugin-made
/// cards, so the board shows it after its next refresh.
export function createCard(input: { project_id: string; title: string; description: string }): string {
  const result = hostCall("peckboard_create_card", input);
  const id = result?.card?.id ?? result?.id;
  if (typeof id !== "string" || !id) throw new Error("card creation returned no card id");
  return id;
}
