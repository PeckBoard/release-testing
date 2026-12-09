// Hook + tool dispatch. Parses the `{ hook, payload }` envelope and routes each
// call to its handler. The wasm export functions live in `index.ts`.

import { skip, allow, cancel, errMsg } from "./verdict";
import { serveHttp, serveAuthed } from "./http";
import { PLANNER_TOOLS, callerSessionId } from "./tools";
import { liveRunIds, onAgentEnded } from "./runs";
import { SESSION_TOOLS } from "./sessionTools";
import { getRun, getSessionRunId } from "./store";
import { WORKTREES_DIR } from "./prompt";

/// The agent-facing tools, keyed by the name declared in the manifest. Each
/// takes the caller `context` as its second argument; core builds it from the
/// verified ToolCallContext, so a planner-session guard cannot be forged.
/// The six planner tools (step 2) and the any-session tools (sessionTools.ts).
export const TOOLS: Record<string, (args: any, context: any) => any> = { ...PLANNER_TOOLS, ...SESSION_TOOLS };

/// Whether this call is the planner's first accepted tool call (its run's
/// progress counter is still 0). Read before the call runs.
function isFirstPlannerCall(tool: string, context: any): boolean {
  if (!PLANNER_TOOLS[tool]) return false;
  const sid = callerSessionId(context);
  const runId = sid ? getSessionRunId(sid) : null;
  const run = runId ? getRun(runId) : null;
  return !!run && run.session_id === sid && (Number(run.progress_seq) || 0) === 0;
}

export function dispatch(hook: string, payload: any): string {
  switch (hook) {
    case "mcp.tool.invoke":
      return handleInvoke(payload);
    case "http.request.before":
      return serveHttp(payload);
    case "http.request.authed":
      return serveAuthed(payload);
    case "session.agent.ended":
      // A notification: the verdict is ignored host-side. The planner
      // watchdog (PLAN.md, Planner Session).
      try {
        return allow(onAgentEnded(payload));
      } catch (e) {
        return allow({ ok: false, error: errMsg(e) });
      }
    default:
      return skip();
  }
}

function handleInvoke(payload: any): string {
  if (payload === null || payload === undefined || typeof payload !== "object") {
    return cancel("malformed invoke payload: not an object");
  }
  const tool: string = typeof payload.tool === "string" ? payload.tool : "";
  const args = payload.arguments ?? {};
  const context = payload.context ?? {};

  const fn = TOOLS[tool];
  if (!fn) {
    return cancel(`release-testing does not provide tool '${tool}'`);
  }
  try {
    const first = isFirstPlannerCall(tool, context);
    const result = fn(args, context);
    // Contract rule 1: the first accepted planner call tells the planner
    // which runs are still live, so it can remove leftover worktrees.
    if (first && result && typeof result === "object" && !("error" in (result as object))) {
      return allow({
        ...(result as object),
        live_run_ids: liveRunIds(),
        worktrees_note:
          `Remove every directory under <repository>/${WORKTREES_DIR}/ whose name is not in ` +
          "live_run_ids (git worktree prune first), as your system prompt says.",
      });
    }
    return allow(result);
  } catch (e) {
    // A handler error is a normal tool result (the agent sees the message and
    // can correct itself), not a plugin cancel.
    return allow({ error: errMsg(e) });
  }
}
