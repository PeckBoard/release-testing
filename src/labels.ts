// Display names for entry and proof kinds, used in text the plugin writes
// (issue cards). The page keeps its own copy in page/util.js.

import type { EntryKind, ProofKind } from "./types";

export const ENTRY_LABELS: Record<EntryKind, string> = {
  http: "HTTP",
  grpc: "gRPC",
  browser: "Browser",
  job: "Job",
  webhook: "Webhook",
  cli: "CLI",
  migration: "Migration",
  event: "Event",
  other: "Other",
};

export const PROOF_LABELS: Record<ProofKind, string> = {
  db: "DB",
  code: "Code",
  grpc: "gRPC",
  http: "HTTP",
  browser: "Browser",
  manual: "Manual",
};
