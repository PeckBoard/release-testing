// Run lifecycle (PLAN.md, Execution Steps step 3): `POST start`, cancel,
// delete, message, the planner watchdog on `session.agent.ended`, the
// missing-session check on `GET state`, and the any-session tools
// (`release_testing_start`, `_list`, `_get`, `_cancel`).

import { type ModelChoice, listModels, orchestrateCreateSession, orchestrateSend, orchestrateTerminate, sessionExists } from "./host";
import {
  assertPlainRef,
  branchesContaining,
  chooseRepo,
  chooseWorktree,
  defaultBranch,
  discoverRepos,
  isAncestor,
  listBranchNames,
  listWorktrees,
  looksLikeSha,
  requireFolder,
  resolveCommit,
} from "./git";
import { kickoffMessage, nudgeMessage, plannerWorktree, systemPrompt } from "./prompt";
import {
  RUNS,
  appendActivity,
  assertFits,
  clip,
  deleteRunDocs,
  getRun,
  getSessionRunId,
  listRuns,
  nowIso,
  putRun,
  putSessionIndex,
} from "./store";
import { runDetail, runSummary } from "./state";
import { type Mode, type Run, LIMITS, MODES, emptyCounts } from "./types";
import { errMsg } from "./verdict";

/// Consecutive planner turns without a tool call before the run fails.
export const MAX_IDLE_ENDS = 2;
/// Longest message the page may send to a planner.
export const MAX_MESSAGE = 4000;

export function isLive(run: Pick<Run, "status">): boolean {
  return run.status === "mapping" || run.status === "testing";
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function newId(): string {
  const rand = Math.floor(Math.random() * 0x100000000)
    .toString(36)
    .padStart(7, "0");
  return `rt${Date.now().toString(36)}${rand}`;
}

function onlyKeys(obj: Record<string, any>, allowed: string[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`unknown field ${k}; allowed: ${allowed.join(", ")}`);
  }
}

export function requireRun(id: unknown): Run {
  const runId = str(id);
  if (!runId) throw new Error("id is required");
  const run = getRun(runId);
  if (!run) throw new Error(`run ${runId} not found`);
  return run;
}

/// Mark a run failed with a reason (written; one activity line).
export function failRun(run: Run, reason: string): void {
  const error = clip(reason, LIMITS.detail);
  run.status = "failed";
  run.error = error;
  run.now = clip(`Run failed: ${error}`, LIMITS.activityLine);
  run.updated_at = nowIso();
  putRun(run);
  appendActivity(run.id, run.now, "failed");
}

// ── Models ──────────────────────────────────────────────────────────────────

function safeModels(): ModelChoice[] {
  try {
    return listModels();
  } catch (_e) {
    return [];
  }
}

/// The strongest Claude model, Opus preferred, never Fable; else the first
/// non-Fable model.
export function pickDefaultModel(models: ModelChoice[]): string {
  const usable = models.filter((m) => !/fable/i.test(m.id));
  if (!usable.length) return "";
  const claude = usable.filter((m) => m.provider === "claude");
  if (!claude.length) return usable[0].id;
  const score = (m: ModelChoice) =>
    (typeof m.tier === "number" ? m.tier : 0) * 4 + (/opus/i.test(m.id) ? 2 : 0) + (m.account_id ? 0 : 1);
  return claude.reduce((best, m) => (score(m) > score(best) ? m : best)).id;
}

function chooseModel(model: unknown): string {
  const models = safeModels();
  const wanted = str(model);
  if (wanted) {
    if (models.length && !models.some((m) => m.id === wanted)) {
      throw new Error(`model ${wanted} is not an available thinking model`);
    }
    return wanted;
  }
  const picked = pickDefaultModel(models);
  if (!picked) throw new Error("no model is available; enable a provider first");
  return picked;
}

// ── Start ───────────────────────────────────────────────────────────────────

export interface StartInput {
  folder_id?: unknown;
  repo_path?: unknown;
  worktree_path?: unknown;
  mode?: unknown;
  base?: unknown;
  target?: unknown;
  model?: unknown;
}

const START_FIELDS = ["folder_id", "repo_path", "worktree_path", "mode", "base", "target", "model"];

/// The run's display ref for a value the user picked: a branch name stays,
/// a sha becomes `<branch> @ <short sha>`.
function displayRef(value: string, sha: string, branch: string | null): string {
  if (!looksLikeSha(value)) return value;
  return branch ? `${branch} @ ${sha.slice(0, 7)}` : sha.slice(0, 12);
}

/// Validate, resolve both commits, create the run, its planner session and
/// the session index, then send the kickoff. A failure after the run exists
/// leaves it `failed` with the reason (and is thrown for tool callers).
export function startRun(body: StartInput, startedBy: string): Run {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be an object");
  onlyKeys(body as Record<string, any>, START_FIELDS);
  const folder = requireFolder(body.folder_id);
  const repos = discoverRepos(folder.path);
  if (!str(body.repo_path) && !repos.length) {
    throw new Error(`folder ${folder.name} holds no git repository`);
  }
  const repo = chooseRepo(folder, repos, body.repo_path);
  if (!repo) throw new Error(`folder ${folder.name} holds no git repository`);
  const worktrees = listWorktrees(repo.path, folder.path);
  const wt = chooseWorktree(folder, worktrees, body.worktree_path);
  if (!wt) throw new Error(`repository ${repo.path} has no worktree inside the folder`);

  const modeRaw = str(body.mode) || "branch";
  if (!(MODES as readonly string[]).includes(modeRaw)) {
    throw new Error(`mode must be one of ${MODES.join(", ")}`);
  }
  const mode = modeRaw as Mode;
  const base = assertPlainRef("base", body.base);
  const target = assertPlainRef("target", body.target);

  const names = listBranchNames(repo.path).map((b) => b.name);
  const def = defaultBranch(repo.path, names, worktrees.find((w) => w.main)?.branch ?? null);
  if (!def) throw new Error(`repository ${repo.path} has no branches`);

  const baseSha = resolveCommit(repo.path, "base", base);
  const targetSha = resolveCommit(repo.path, "target", target);
  if (baseSha === targetSha) throw new Error("base and target are the same commit");
  if (!isAncestor(repo.path, baseSha, def)) {
    throw new Error(`base ${base} is not a commit on the default branch ${def}`);
  }
  let targetBranch: string | null = null;
  if (mode === "commits") {
    if (!isAncestor(repo.path, targetSha, def)) {
      throw new Error(`target ${target} is not a commit on the default branch ${def} (mode commits)`);
    }
    if (!isAncestor(repo.path, baseSha, targetSha)) {
      throw new Error(`base ${base} is not an ancestor of target ${target}`);
    }
    targetBranch = def;
  } else {
    if (isAncestor(repo.path, targetSha, def)) {
      throw new Error(`target ${target} is already on the default branch ${def}; use mode commits to compare two commits on it`);
    }
    const others = branchesContaining(repo.path, targetSha).filter((b) => b !== def);
    if (!others.length) {
      throw new Error(`target ${target} is not a commit of a branch other than ${def} (mode branch)`);
    }
    targetBranch = !looksLikeSha(target) && others.includes(target) ? target : others[0];
  }
  const model = chooseModel(body.model);

  const ts = nowIso();
  const run: Run = {
    id: newId(),
    folder_id: folder.id,
    repo_path: repo.path,
    worktree_path: wt.path,
    mode,
    base_ref: displayRef(base, baseSha, def),
    base_sha: baseSha,
    target_ref: displayRef(target, targetSha, targetBranch),
    target_sha: targetSha,
    model,
    session_id: null,
    started_by: startedBy,
    status: "mapping",
    phase: "diff",
    mapping_done: false,
    now: "Starting the planner session",
    error: null,
    summary: null,
    progress_seq: 0,
    seq_at_last_end: 0,
    idle_ends: 0,
    route_ids: [],
    counts: emptyCounts(),
    last_route_id: null,
    created_at: ts,
    updated_at: ts,
  };
  const prompt = systemPrompt(run);
  assertFits(RUNS, run.id, run);
  putRun(run);
  appendActivity(run.id, `Run started: ${run.base_ref} → ${run.target_ref} with ${model}`, "info");

  let sid: string;
  try {
    sid = orchestrateCreateSession({
      folder_id: folder.id,
      name: clip(`Release test: ${run.target_ref}`, 200),
      model,
      system_prompt: prompt,
    });
  } catch (e) {
    failRun(run, `could not create the planner session: ${errMsg(e)}`);
    return run;
  }
  // Index first, so the planner's first tool call always resolves.
  putSessionIndex(sid, run.id);
  run.session_id = sid;
  run.now = "Planner session started";
  run.updated_at = nowIso();
  putRun(run);
  try {
    orchestrateSend(sid, kickoffMessage(run));
  } catch (e) {
    failRun(run, `the planner session was created but could not be started: ${errMsg(e)}`);
    return run;
  }
  appendActivity(run.id, "Planner session started", "info");
  return run;
}

// ── Cancel, delete, message ─────────────────────────────────────────────────

function stopSession(run: Run): void {
  if (!run.session_id) return;
  try {
    orchestrateTerminate(run.session_id);
  } catch (_e) {
    // no running agent, or the session is gone: nothing to stop
  }
}

/// Terminate the planner and mark the run cancelled. A failed or cancelled
/// run is left as it is.
export function cancelRun(id: unknown, by: string): Run {
  const run = requireRun(id);
  if (run.status === "failed" || run.status === "cancelled") return run;
  run.status = "cancelled";
  run.now = clip(
    `Cancelled by ${by}. A detached worktree may remain at ${plannerWorktree(run)}; the next run's planner removes it.`,
    LIMITS.activityLine,
  );
  run.updated_at = nowIso();
  putRun(run);
  appendActivity(run.id, `Cancelled by ${by}`, "info");
  stopSession(run);
  return run;
}

/// Remove the run's documents and index entry. The session (the transcript)
/// stays; a live planner is stopped first so it does not keep working.
export function deleteRun(id: unknown): void {
  const run = requireRun(id);
  if (isLive(run)) stopSession(run);
  deleteRunDocs(run);
}

/// Send the owner's text to the planner session.
export function messageRun(id: unknown, text: unknown): void {
  const run = requireRun(id);
  const t = str(text);
  if (!t) throw new Error("text is required");
  if (t.length > MAX_MESSAGE) throw new Error(`text is ${t.length} characters, over the limit of ${MAX_MESSAGE}`);
  if (!run.session_id) throw new Error(`run ${run.id} has no planner session`);
  if (run.status === "failed" || run.status === "cancelled") {
    throw new Error(`run ${run.id} is ${run.status}; start a new run instead`);
  }
  orchestrateSend(run.session_id, `Message from the owner about Release Testing run ${run.id}:\n\n${t}`);
  // The owner's turn starts afresh: do not count earlier silent turns.
  run.idle_ends = 0;
  run.updated_at = nowIso();
  putRun(run);
  appendActivity(run.id, `Owner: ${t}`, "info");
}

// ── Watchdog ────────────────────────────────────────────────────────────────

/// `session.agent.ended`: compare the run's progress counter with its value
/// at the previous end. No movement on a live run → one nudge, then fail at
/// MAX_IDLE_ENDS. Never runs git (exec is refused here).
export function onAgentEnded(payload: any): Record<string, unknown> {
  const sid = str(payload?.session_id);
  if (!sid) return { ok: true };
  const runId = getSessionRunId(sid);
  const run = runId ? getRun(runId) : null;
  if (!run || run.session_id !== sid) return { ok: true };
  const seq = Number(run.progress_seq) || 0;
  const last = Number(run.seq_at_last_end) || 0;
  if (!isLive(run)) {
    if (seq !== last) {
      run.seq_at_last_end = seq;
      putRun(run);
    }
    return { ok: true, live: false };
  }
  if (seq !== last) {
    run.seq_at_last_end = seq;
    run.idle_ends = 0;
    putRun(run);
    return { ok: true, progress: true };
  }
  run.idle_ends = (Number(run.idle_ends) || 0) + 1;
  const outcome = str(payload?.outcome) || "completed";
  const reason = str(payload?.reason);
  const how = `${outcome}${reason ? `: ${reason}` : ""}`;
  if (run.idle_ends >= MAX_IDLE_ENDS) {
    failRun(
      run,
      `the planner ended ${run.idle_ends} turns in a row without calling a release_testing tool (last turn ${how})`,
    );
    return { ok: true, failed: true };
  }
  run.updated_at = nowIso();
  putRun(run);
  appendActivity(run.id, `Watchdog: planner turn ended (${how}) without progress; nudged it`, "info");
  try {
    orchestrateSend(sid, nudgeMessage(run));
  } catch (e) {
    failRun(run, `the planner stopped and could not be resumed: ${errMsg(e)}`);
    return { ok: true, failed: true };
  }
  return { ok: true, nudged: true };
}

/// A live run whose planner session no longer exists is failed (checked on
/// `GET state`). A host error leaves the run as it is.
export function checkLiveSessions(runs: Run[]): void {
  for (const run of runs) {
    if (!isLive(run) || !run.session_id) continue;
    let exists = true;
    try {
      exists = sessionExists(run.session_id);
    } catch (_e) {
      continue;
    }
    if (!exists) failRun(run, `the planner session ${run.session_id} no longer exists`);
  }
}

/// `GET run`: whether the run's planner session is gone (no session, or the
/// session row was deleted). A live run whose session is gone is failed, as
/// on `GET state`. A host error counts as not gone. Failed and cancelled
/// runs are not checked: nothing can be sent to them anyway.
export function checkRunSession(run: Run): boolean {
  if (!run.session_id) return true;
  if (run.status === "failed" || run.status === "cancelled") return false;
  let exists = true;
  try {
    exists = sessionExists(run.session_id);
  } catch (_e) {
    return false;
  }
  if (!exists && isLive(run)) failRun(run, `the planner session ${run.session_id} no longer exists`);
  return !exists;
}
/// Ids of the runs still live (returned on a planner's first tool call so it
/// can clean up worktrees of runs that are gone).
export function liveRunIds(): string[] {
  return listRuns()
    .filter(isLive)
    .map((r) => r.id);
}

// ── Any-session tools ───────────────────────────────────────────────────────

function callerSession(context: any): string {
  return str(context?.sessionId) || str(context?.session_id);
}

export function pageHint(): string {
  return "Open Release Testing in the Peckboard sidebar to watch the run live.";
}

export function toolStart(args: any, context: any): unknown {
  const caller = callerSession(context);
  if (caller && getSessionRunId(caller)) {
    throw new Error("a Release Testing planner session cannot start runs");
  }
  const a = args && typeof args === "object" ? { ...args } : {};
  if (!str(a.folder_id)) {
    const own = str(context?.folderId) || str(context?.folder_id);
    if (!own) throw new Error("folder_id is required (this session has no folder to default to)");
    a.folder_id = own;
  }
  const run = startRun(a, caller ? `session:${caller}` : "session");
  if (run.status === "failed") throw new Error(run.error ?? "the run could not be started");
  return { run: runSummary(run), message: pageHint() };
}

export function toolList(args: any, _context: any): unknown {
  const a = args && typeof args === "object" ? args : {};
  onlyKeys(a, ["status", "limit"]);
  const status = str(a.status);
  const limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(a.limit, 100) : 20;
  const runs = listRuns()
    .filter((r) => !status || r.status === status)
    .slice(0, limit)
    .map((r) => {
      const s = runSummary(r);
      return {
        id: s.id,
        status: s.status,
        phase: s.phase,
        repo_path: s.repo_path,
        base_ref: s.base_ref,
        target_ref: s.target_ref,
        target_sha: s.target_sha,
        session_id: s.session_id,
        now: s.now,
        error: s.error,
        verdict: s.verdict.text,
        reasons: s.verdict.reasons,
        counts: s.counts,
        created_at: s.created_at,
      };
    });
  return { runs };
}

export function toolGet(args: any, _context: any): unknown {
  const a = args && typeof args === "object" ? args : {};
  onlyKeys(a, ["id"]);
  const d = runDetail(str(a.id));
  return { ...d, activity: d.activity.slice(0, 20) };
}

export function toolCancel(args: any, context: any): unknown {
  const a = args && typeof args === "object" ? args : {};
  onlyKeys(a, ["id"]);
  const caller = callerSession(context);
  const run = cancelRun(a.id, caller ? `session ${caller}` : "a session");
  return { ok: true, id: run.id, status: run.status };
}

export const SESSION_TOOLS: Record<string, (args: any, context: any) => unknown> = {
  release_testing_start: toolStart,
  release_testing_list: toolList,
  release_testing_get: toolGet,
  release_testing_cancel: toolCancel,
};

export const SESSION_TOOL_SCHEMAS = [
  {
    name: "release_testing_start",
    description:
      "Start a Release Testing run: a planner session maps every code route the change from base " +
      "to target touches and tests each one; the Release Testing page shows it live. mode branch " +
      "compares the default branch (base) with a commit of another branch (target); mode commits " +
      "compares two commits on the default branch (base an ancestor of target). Refs are branch " +
      "names or commit shas. Not available to a Release Testing planner session.",
    input_schema: {
      type: "object",
      properties: {
        folder_id: { type: "string", description: "Peckboard folder id; defaults to this session's folder." },
        repo_path: {
          type: "string",
          description: "Absolute path of the repository inside the folder; defaults to the first one found.",
        },
        worktree_path: { type: "string", description: "Absolute worktree path; defaults to the main checkout." },
        mode: { type: "string", enum: [...MODES] },
        base: { type: "string", description: "Base commit or branch (on the default branch)." },
        target: { type: "string", description: "Target commit or branch." },
        model: { type: "string", description: "Planner model id (provider:model); defaults to the strongest Claude model." },
      },
      required: ["mode", "base", "target"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_list",
    description: "List Release Testing runs, newest first, with status, verdict and counts.",
    input_schema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["mapping", "testing", "idle", "failed", "cancelled"] },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_get",
    description: "One Release Testing run: the run, its changed symbols, routes with status and proofs, recent activity and the verdict.",
    input_schema: {
      type: "object",
      properties: { id: { type: "string", description: "Run id." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "release_testing_cancel",
    description: "Cancel a Release Testing run: its planner session is stopped and the run marked cancelled.",
    input_schema: {
      type: "object",
      properties: { id: { type: "string", description: "Run id." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];
