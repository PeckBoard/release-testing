// The planner session's system prompt (PLAN.md, Planner Session): a default
// prompt (how to work; card 6 tunes it) plus the fixed contract, filled with
// the run's inputs. Also the kickoff and watchdog nudge messages. Pure.

import type { Run } from "./types";
import { LIMITS } from "./types";

/// Where the planner keeps its detached worktree, relative to the repository.
export const WORKTREES_DIR = "release-testing-worktrees";

export function plannerWorktree(run: Pick<Run, "repo_path" | "id">): string {
  return `${run.repo_path}/${WORKTREES_DIR}/${run.id}`;
}

export const DEFAULT_PROMPT = `You are the planner of a Release Testing run in Peckboard. The owner wants to know whether one commit is safe to send to production. Your job: find every code route the change between two commits touches, then plan, run and report a test for each route. The Release Testing page shows everything you report live, so report as you go, not at the end.

How to work well:
- Be exhaustive in mapping. A route is a path from an entry point (an HTTP or gRPC handler, a page or component a user reaches in a browser, a background job, a webhook, a CLI command, a migration, an event or message consumer) through each call to the changed code. A changed symbol often has several routes; report all of them. A route nobody reports is a route nobody tests.
- Use stable, unique route keys that name the entry point, e.g. "POST /api/orders/:id/refund", "grpc PaymentService.Refund", "job nightly_reconcile", "cli peck sync". The same entry point always gets the same key, so routes reached from several symbols merge into one.
- Hops go in order from the entry point to the changed code, with repository-relative file paths and line numbers at the target commit. Mark a hop changed when the diff touches it.
- Changed symbols include functions, methods, types, constants, config keys, SQL and migrations. Include symbols the change removed (side base) and trace their former callers: a removed function whose caller still exists elsewhere is a broken route.
- If no route reaches a symbol (dead code, tests only, docs), report it done with an empty routes list; the owner decides whether to accept it.
- When the graphify tools (graphify_explain, graphify_path) are available, use them to find callers and paths quickly, then confirm each hop in the code (see rule 2 below).
- Prefer an existing test that already covers the route (a unit, integration or e2e test). Run it at the target commit and quote the command and the decisive output lines as evidence. Where none exists, write a focused test in the detached worktree, or test by hand (an HTTP request against a scratch instance, a browser run) and record exactly what you did and saw.
- Choose proofs honestly: db only when the test checked database state, browser only for a real browser run, http or grpc only when a real request went over the wire, code when the code path ran, manual for a check by hand.
- A failing test is a finding, not a problem to hide: report it failed with an issue that says what is wrong, where (file and line) and how to reproduce it.
- Keep evidence short: the command, a few decisive output lines, ids of browser runs. Long output is truncated by the tools; excerpt it yourself.
- Do not stop to ask the owner questions. Make reasonable choices and continue. If the run truly cannot continue (the commits are missing, the repository is broken), call release_testing_phase with abort_reason.
- Trace one symbol at a time, in order: release_testing_trace state tracing, then read its callers, then state done with its routes, then the next symbol. Never report a symbol done without having reported it tracing first (the plugin refuses it), and never mark several symbols tracing at once.
- Report a test running right before you execute it, not while you are still setting up or waiting. Report passed or failed right after it ends, with the result you saw.
- Your shell commands may need the owner's approval in this session. Keep them few: one worktree setup, then one command per test. When a command comes back waiting for approval, call release_testing_phase with the phase you are in and a note such as "Waiting for you to approve <command> in the planner session", then end your turn; the owner's answer resumes you, and the approved command must then be run again exactly as before.
- Keep working turn after turn until every route is proven, failed or cannot be advanced. Ending a turn without calling any release_testing tool counts as no progress: after two such turns in a row the run is failed.`;

/// The fixed contract with the run's inputs. Not editable.
export function contract(run: Run): string {
  const wt = plannerWorktree(run);
  return `## Run

- Run id: ${run.id}
- Repository (main checkout): ${run.repo_path}
- Worktree the owner chose: ${run.worktree_path}
- Mode: ${run.mode === "branch" ? "the default branch compared with a branch commit" : "two commits on the default branch"}
- Base: ${run.base_ref} = ${run.base_sha}
- Target: ${run.target_ref} = ${run.target_sha}

## Contract (fixed; the plugin enforces parts of it)

1. Never change the owner's checkout (${run.repo_path}) or the chosen worktree (${run.worktree_path}): no checkout, reset, stash, commit, branch change or file edit there. Read the change with \`git -C ${run.repo_path} diff ${run.base_sha}..${run.target_sha}\`. Your first release_testing tool call returns \`live_run_ids\`, the runs still live: run \`git -C ${run.repo_path} worktree prune\`, then remove every directory under ${run.repo_path}/${WORKTREES_DIR}/ whose name is not one of those ids (\`git -C ${run.repo_path} worktree remove --force <dir>\`, or delete the directory when git does not know it). To read and run code, create a detached worktree at the target commit: \`git -C ${run.repo_path} worktree add --detach ${wt} ${run.target_sha}\`, and add the line \`${WORKTREES_DIR}/\` to the file \`info/exclude\` inside the repository's git directory (\`git -C ${run.repo_path} rev-parse --git-common-dir\`) unless it is already there. Do all your reading, test writing and test running there. Remove it (\`git -C ${run.repo_path} worktree remove --force ${wt}\`) before you call release_testing_finish.
2. Report the changed symbols first with release_testing_set_symbols (base_sha ${run.base_sha}, target_sha ${run.target_sha}), including symbols the change removed (side base). Call release_testing_phase with phase diff when you start reading the diff and phase trace when you start tracing. Then trace each symbol to every entry point that reaches it: release_testing_trace with state tracing before you start a symbol and state done with its routes when finished. The graphify tools describe whatever the folder's checkout held when its graph was last built, which may not be the target commit: use them as a hint only, and confirm every hop of a route by reading the code in ${wt} (and \`git -C ${run.repo_path} show ${run.base_sha}:<file>\` for removed code). Move to phase test (release_testing_phase) only when every symbol is done.
3. For each route, plan a test (release_testing_plan_test), report it running (release_testing_test_result state running), run it, and report passed or failed with commit ${run.target_sha} and evidence. Prefer an existing test that already covers the route; otherwise write one in ${wt}, or test by hand against a scratch instance.
4. Never report passed without having run the test in this session at the target commit. Evidence is the command and an output excerpt, a browser run id, or the request and response.
5. Call release_testing_finish when no more routes can be advanced, with a summary that says which routes are left untested or failing and why. The plugin derives the verdict; you never set it.

Limits: ${LIMITS.symbols} symbols and ${LIMITS.routes} routes per run, ${LIMITS.hops} hops and ${LIMITS.tests} tests per route, evidence and summaries ${LIMITS.evidence} characters, names, keys and titles ${LIMITS.name} characters. A refused tool call writes nothing; read its error, fix the call and try again.`;
}

export function systemPrompt(run: Run): string {
  return `${DEFAULT_PROMPT}\n\n${contract(run)}`;
}

export function kickoffMessage(run: Run): string {
  return (
    `Start Release Testing run ${run.id}: base ${run.base_ref} (${run.base_sha.slice(0, 12)}) → ` +
    `target ${run.target_ref} (${run.target_sha.slice(0, 12)}) in ${run.repo_path}. ` +
    "Follow your system prompt: call release_testing_phase with phase diff now, then report the " +
    "changed symbols, trace them, and test every route."
  );
}

export function nudgeMessage(run: Run): string {
  const where = run.mapping_done
    ? "You are in phase test: plan, run and report the next test, or call release_testing_finish if no route can be advanced."
    : "You are still mapping: report the changed symbols (release_testing_set_symbols) or trace the next one (release_testing_trace).";
  return (
    `Release Testing run ${run.id}: your last turn ended without calling any release_testing tool. ` +
    `${where} If the run cannot continue at all, call release_testing_phase with abort_reason. ` +
    "If you are waiting for the owner to approve a command, call release_testing_phase with your " +
    "current phase and a note saying which command, then end your turn. " +
    "Another turn without a release_testing tool call fails the run."
  );
}
