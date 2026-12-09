// Read side for the page (PLAN.md, HTTP Routes): `GET state` and `GET run`.
// Shapes frozen by step 2; a worker who changes one updates PLAN.md first.
//
//   GET state  → { runs, folders, models }
//     runs: newest first; each run document without route_ids, plus its
//     verdict from the stored counts. Never reads routes, symbols or activity.
//   GET run?id= → { run, symbols, routes, activity, verdict }
//     run.counts recomputed from the documents; routes carry `status` and
//     `proofs` (proof kind → worst test state or null); activity newest first.

import { listFolders, listModels } from "./host";
import { getActivity, getRun, getSymbols, listRoutes, listRuns } from "./store";
import { routeView, statusCounts, verdict } from "./status";
import { type Run, type Verdict, emptyCounts } from "./types";

export type RunSummary = Omit<Run, "route_ids"> & { verdict: Verdict };

export function runSummary(run: Run): RunSummary {
  const { route_ids: _ids, ...rest } = run;
  const counts = run.counts ?? emptyCounts();
  return { ...rest, counts, verdict: verdict(run, counts) };
}

/// `check` may update runs in place before they are summarized (the start
/// flow passes the missing-session check, which fails a live run whose planner
/// session is gone).
export function pageState(check?: (runs: Run[]) => void): {
  runs: RunSummary[];
  folders: unknown[];
  models: unknown[];
} {
  const runs = listRuns();
  if (check) check(runs);
  return { runs: runs.map(runSummary), folders: listFolders(), models: listModels() };
}

export function runDetail(id: string) {
  if (!id) throw new Error("id is required");
  const run = getRun(id);
  if (!run) throw new Error(`run ${id} not found`);
  const routes = listRoutes(run);
  const symbols = getSymbols(id) ?? [];
  const counts = statusCounts(routes, symbols);
  return {
    run: { ...run, counts },
    symbols,
    routes: routes.map(routeView),
    activity: getActivity(id),
    verdict: verdict(run, counts),
  };
}
