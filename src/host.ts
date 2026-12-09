// FFI layer: the Peckboard core host functions this plugin calls, and the
// host_call marshaling helper. Host calls are kept LAZY (inside functions) so
// the pure modules load under vitest without an Extism runtime.
//
// KEEP IN SYNC with src/index.d.ts: an undeclared host call traps at runtime
// with "not a function" (test/ffi.test.ts guards it).

type HostFn = (offset: bigint) => bigint;

/// Call a host function and parse its JSON response, surfacing an
/// `{"error": ...}` envelope (or a trap) as a thrown Error.
export function hostCall(name: string, input: unknown): any {
  const f = (Host.getFunctions() as Record<string, HostFn>)[name];
  if (typeof f !== "function") {
    throw new Error(`host function ${name} is not available`);
  }
  const mem = Memory.fromString(JSON.stringify(input));
  const out = f(mem.offset);
  const parsed = JSON.parse(Memory.find(out).readString());
  if (parsed && parsed.error !== undefined && parsed.error !== null) {
    throw new Error(String(parsed.error));
  }
  return parsed;
}

// ── Plugin document store (data_store permission) ────────────────────────────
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

// ── Folders (ungated) ───────────────────────────────────────────────────────

export interface Folder {
  id: string;
  name: string;
  path: string;
}

export function listFolders(): Folder[] {
  const result = hostCall("peckboard_list_folders", {});
  return Array.isArray(result?.folders) ? result.folders : [];
}

// ── Models (models_read permission) ─────────────────────────────────────────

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

// ── Commands (process_exec permission) ──────────────────────────────────────
// Allowlisted bare executable (git among them), argv only, no shell. From a
// page request on this global sidebar page there is no folder scope, so the
// cwd is core's scratch `<data_dir>/plugin-exec`; git must be pointed at the
// repository with `-C <absolute path>`. Refused outside a tool call or an
// authenticated page request (e.g. inside `session.agent.ended`).

export interface ExecResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  timed_out: boolean;
}

export function exec(command: string, args: string[], timeoutSecs?: number): ExecResult {
  const input: Record<string, unknown> = { command, args };
  if (timeoutSecs !== undefined) input.timeout_secs = timeoutSecs;
  return hostCall("peckboard_exec", input) as ExecResult;
}

// ── Planner sessions (session_orchestrate permission) ───────────────────────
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

// ── Projects and cards (ungated in core: no manifest permission exists or is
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
