// Page state. Scaffold only: `GET state` lists the runs stored so far (none
// until the start flow exists) plus the folders and models the New Run form
// will offer. PLAN.md step 2 fills in the data model and status rules.

import { listFolders, listModels, storeList } from "./host";

export const RUNS = "runs";

export function pageState(): { runs: any[]; folders: unknown[]; models: unknown[] } {
  const runs = storeList(RUNS)
    .map((item) => item.value)
    .filter((run) => run && typeof run === "object")
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  return { runs, folders: listFolders(), models: listModels() };
}
