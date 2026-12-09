# Release Testing Plugin: Build Plan

This file is the source of truth for the build. Cards point at sections of it. If a card and this file disagree, this file wins.

## Goal

The owner of a Peckboard install wants to know whether a target commit is safe to send to production. They pick a repository, a worktree and two commits. A planner session then finds every code route the change touches, plans and runs a test for each one, and the page shows the result live as it happens.

Deliverable: a Peckboard plugin named `release-testing`, stored in `git@github.com:PeckBoard/release-testing.git`, released as `v0.1.0`; `v0.2.0` adds the any-session MCP tools (step 7).

Success, as the owner sees it:

- They start a run from the page and the list of changed symbols appears, then routes appear one by one while the planner traces them, with no page reload.
- Each route moves from red (no test) to orange (test planned or running) to green (proven) or blue (issue found), within 2 seconds of the planner reporting it.
- Each route shows icons for what a test proved: DB, code, gRPC, HTTP, browser, manual.
- The headline says "Ready" only when every route is green and no changed symbol is left without a route.

## Problem

Today there is no view that ties a diff to the routes it affects and to the tests that prove them. The PR Review plugin (`peck-plugins/pr-review/`) reviews a branch but does not map routes or track tests. Release decisions rest on a test suite passing, which says nothing about routes that have no test.

Facts the build relies on (checked on 2026-12-09 in the Peckboard repository):

- `peck-plugins/pr-review/` is a TypeScript plugin compiled to WASM with `extism-js`, kept in its own git repository nested in the Peckboard checkout and ignored by the root `.gitignore`. It is the template for this plugin: session-backed, page plus MCP tools, document store.
- A plugin page receives a `plugin-ui-event` message with event `plugin-data` when the plugin writes to its store through the host (`peck-plugins/pr-review/page/main.js` line 75; core side `src/ws/plugin_ui.rs`, `notify_plugin_data` in `src/plugin/host.rs`). The frame names the collection only, so the page refetches. It is a hint, not a guarantee: frames can be dropped and the socket can disconnect, so PR Review also polls. This page must do the same (see Live Updates).
- Host functions are registered in `src/plugin/host.rs` (around lines 4880 to 5445). Among them: `peckboard_store_*`, `peckboard_list_folders`, `peckboard_list_models`, `peckboard_orchestrate_create_session`, `peckboard_orchestrate_send`, `peckboard_orchestrate_terminate`, `peckboard_create_card`, `peckboard_list_projects`, `peckboard_exec`.
- Every host call a plugin makes must also be declared in `src/index.d.ts`, or it fails at runtime with "not a function" while vitest mocks hide it.

Unknowns, and how to settle them:

| Unknown | How to check |
| --- | --- |
| Whether `peckboard_exec` may run read-only `git` in a folder from a page request, and which permission it needs | Read `peckboard_exec` in `src/plugin/host.rs` and a plugin that calls it (search `peck-plugins/` for `peckboard_exec`) |
| Size limit of one store document | Read `store_put` validation in `src/plugin/host.rs` |
| How a locally built `.wasm` is installed into a scratch Peckboard | Read `tmp-pf-verify.mjs` in the Peckboard root if it exists, and search `src/plugin/` for `PECKBOARD_PREINSTALL_PLUGINS` |
| Where the plugin registry entry for `pr-review` lives | Search the Peckboard repository for `pr-review` in `*.json` |

Answers (settled 2026-12-09 in step 1, from the code named and a live probe on a scratch Peckboard):

| Unknown | Answer |
| --- | --- |
| `peckboard_exec` from a page request | **Yes.** It needs the `process_exec` permission. In an authenticated page request (`http.request.authed`) the host builds a full-authority caller context from the user (`UserContext::as_invocation`, `src/plugin/host.rs`), so the call is allowed. The page is global (sidebar), so the request carries no folder header and the working directory is the scratch `<data_dir>/plugin-exec` (`prepare_exec`). Point git at the repository with `-C <absolute path>`: the command is a bare allowlisted name (`git` is on `EXEC_ALLOWLIST`) and arguments are an argv array with no shell. Output is capped at 1 MiB per stream, default timeout 120 s. Probed live: `git -C <repo> log --oneline -3`, `worktree list --porcelain`, `for-each-ref refs/heads` and `rev-parse --show-toplevel` all returned exit 0 with real output through `GET /api/plugin-ui/release-testing/...`. It is refused when no request or tool call is in flight (for example inside `session.agent.ended`), so the watchdog must not run git. During an MCP tool call the working directory is the caller session's folder, and `-C` works the same way. Git cannot list sub-directories, and `peckboard_list_project_files` needs a folder scope the global page lacks, so to find repositories nested in a folder step 3 can run the allowlisted `node -e` with a bounded directory walk, or offer only the folder root plus `git worktree list`. |
| Size limit of one store document | **256 KiB** of serialized JSON per document (`PLUGIN_DOC_MAX_BYTES`, checked in `encode_doc`; a larger put returns `data exceeds 262144 bytes`). Collection and key are each 1 to 256 bytes. Consequence for step 2: cap stored `evidence` and `issue.detail` excerpts (for example 4 KB each) and reject or trim before writing, so a run's `routes` document cannot overflow. |
| Installing a locally built `.wasm` on a scratch Peckboard | Copy `dist/plugin.wasm` to `<data_dir>/plugins/release-testing.wasm` **before** boot (the file name is the plugin id), start the server with `PECKBOARD_NO_RESUME=1`, `PECKBOARD_BOOTSTRAP_USERNAME` / `PECKBOARD_BOOTSTRAP_PASSWORD` and a random `--port` / `--https-port`, log in (`POST /api/auth/login`), `POST /api/settings/setup/complete`, then approve the plugin with `POST /api/plugins/release-testing/approval {"decision":"approve"}`. `PECKBOARD_PREINSTALL_PLUGINS` (`src/plugin/crates.rs`) only seeds bundled crate plugins such as `mock`, not wasm files. `scripts/scratch-peckboard.mjs` in this repository does all of it; see the README. |
| Registry entry for `pr-review` | `peck-plugins/_registry/registry.json` in the Peckboard checkout, a clone of `git@github.com:PeckBoard/plugins.git`. An entry has `id, name, author, homepage, description, version, tags, category, hooks, url` (the release asset, `https://github.com/PeckBoard/<repo>/releases/download/v<version>/<id>.wasm`), `sha256` and `min_peckboard`. Step 6 adds the `release-testing` entry there. |

Also settled, by an independent plan review on 2026-12-09:

- **Store listing.** `peckboard_store_list` loads a whole collection, across all runs (`src/db/crud/plugin_data.rs` lines 137 to 151). The data model below is split so no document nears the 256 KiB cap and the runs list never reads route documents.
- **Caller identity.** A tool call carries the verified calling session id in `payload.context.sessionId` (`src/service/mcp_server/mod.rs` lines 520 to 528). A page request carries a verified user id.
- **Watchdog input.** `session.agent.ended` carries the session id, outcome and reason only (`src/plugin/notify.rs` lines 59 to 87). It does not say whether the run made tool calls, so the plugin keeps its own progress counter, as PR Review does (`peck-plugins/pr-review/src/review.ts` lines 538 to 540 and 690 to 729).
- **Cards.** `peckboard_create_card` and `peckboard_list_projects` work from an authenticated page request. A card created this way skips the normal creation hook and the board broadcast (`src/plugin/host.rs` lines 4113 to 4137), so the board shows it after its next refresh.
## Solution

```mermaid
flowchart LR
  A[New Run form] --> B[Plugin creates planner session]
  B --> C[Planner reads diff, reports changed symbols]
  C --> D[Planner traces each symbol to its entry points]
  D --> E[Planner plans a test per route]
  E --> F[Planner runs test, reports result with evidence]
  F --> G{All routes proven and no symbol without a route?}
  G -- yes --> H[Ready]
  G -- no --> I[Not ready]
  C & D & E & F -. store write .-> P[Page refetches and redraws]
```

### Designs

Open these in a browser; they are self-contained.

- `design/run-live.html`: the run page. It plays a simulated run. This is the target for the mapping phase, the routes table, the side panel, the live strip and the activity feed.
- `design/routes-paths-new-run.html`: the Paths tab and the New Run form.

Differences the real page must have: the side panel keeps the user's selected route and only follows the planner when a **Follow** toggle is on; there is a runs list as the landing view; form fields are dropdowns, never free text for a value that comes from git or Peckboard.

As built in step 4 (`page/`): hash routes `#/` (runs list), `#/new` (New Run form) and `#/run/<id>` (run view). With nothing selected the side panel shows the first route; step 5 adds the Follow toggle. Below 640 px the six proof columns fold into a row of icons under the route title, so the page never scrolls sideways. In branch mode the form adds a searchable "Branch to test" dropdown (non-default local branches); its choice is sent to `GET options` as `ref`, and the target dropdown lists that branch's commits. Light theme keeps orange stripes, dots and icons at `#ea7a00` and orange text at `#b45309`, so orange never reads as red.

As built in step 5: the run view has **Routes** and **Paths** tabs above the table (ARIA tabs). Paths shows one lane per route: entry kind, then each hop, segments in the status color (dashed when untested), changed hops purple and bold; the status filter applies to both tabs; lanes are keyed by route id and patched live like the rows. Clicking a lane opens the route on the Routes tab (and scrolls the side panel into view below 920 px). The side panel has a **Follow planner** switch, off by default: on, it selects `run.last_route_id` on every refetch; picking a route by hand turns it off. Side panel actions are contextual: "Ask planner for a test" under "None yet." on an untested route; "Create card" and "Retest" under the issue; "Retest" under the tests of a route without an issue whose tests have passed or failed; nothing while tests are only planned or running. A disabled planner button states why (run failed, cancelled, or `session_gone`). A changed symbol with no route has an "Accept" button that opens an inline reason field (the only free text on the page; 300 characters) and calls `POST ack-symbol`. The live strip has "Run again" (`#/new?again=<run id>` reads the run from a fresh `GET state` and fills the form; values the lists no longer hold fall back to the defaults) and Cancel (live) or Delete (otherwise), both asking once more in place ("Click again to …").

### Data Model

Store collections. Documents are small and bounded so none can approach the 256 KiB cap.

| Collection | Key | Content |
| --- | --- | --- |
| `runs` | run id | `id, folder_id, repo_path, worktree_path, mode (branch or commits), base_ref, base_sha, target_ref, target_sha, model, session_id, started_by, status (mapping, testing, idle, failed, cancelled), phase (diff, trace, test), mapping_done, now, error, summary, progress_seq, seq_at_last_end, idle_ends, route_ids[], counts, last_route_id, created_at, updated_at`. `last_route_id` (step 5) is the route the planner's last `trace` (the last route it returned), `plan_test` or `test_result` changed; absent on older runs. |
| `symbols` | run id | `items[]`: `id (S1…), name, file, line, side (base, target or both), state (queued, tracing, done), route_ids[], acknowledged {reason, at} or null`; at most 400 symbols |
| `routes` | `<run id>:<route id>` | one route: `id (R1…), key, entry_kind, title, hops[] {name, file, line, changed}, tests[], issue {summary, detail, file, line} or null` |
| `activity` | run id | newest 200 of `{at, text, status}`, newest first |
| `session_index` | session id | `{run_id}` |
| `route_keys` | run id | `{keys: {<route key>: <route id>}}`, so `release_testing_trace` dedupes on `key` without reading every route document (added in step 2) |
| `issue_cards` | run id | `{items: [{route_id, summary, card_id, project_id, project_name, title, at}]}`: the cards the owner created from issues (step 5). A card belongs to one issue, identified by route id plus issue summary, so the same issue never gets a second card while a new issue on the route may. Deleted with the run. |

Bounds, enforced in validation with an error that names the limit: 400 symbols per run, 300 routes per run, 30 hops per route, 20 tests per route, evidence, issue detail, `abort_reason` and the finish summary 4,000 characters each, a test's `command` 2,000 characters, names, titles, keys, file paths, notes and issue summaries 300 characters, one activity line 300 characters (generated lines are clipped, not rejected).

Document size (settled in step 2): besides the field bounds, `src/store.ts` serializes every document and refuses it above 250,000 UTF-8 bytes (core's cap is 262,144) with an error naming the collection, key, size and limit. Each tool builds and size-checks every document it will write before writing any, so a refused call writes nothing. The field bounds keep an ASCII route well under the budget (about 155 KB at every maximum); only multi-byte text at the limits can reach it, and then the planner gets the error and shortens the text. The activity writer drops the oldest lines until its document fits.

`counts` on the run: `{routes, untested, planned, running, proven, issue, symbols, symbols_pending (queued or tracing), symbols_unmapped (done, no route), symbols_unacked (done, no route, not accepted)}`. The tools keep it up to date incrementally; `GET run` recomputes it from the documents.

Write order, so a failure between two writes never leaves a dangling reference: write the route document first, then add its id to `runs.route_ids` and to the symbol. Readers skip a listed route id whose document is missing. Delete removes route documents first and the run document last (`deleteRunDocs` in `src/store.ts`). `GET state` reads only `runs` (counts are kept on the run document), never the `routes` collection.

A test is `{id ("<route id>.T<n>", e.g. R3.T1), kind (unit, integration, e2e, browser, api, manual), name, command, proofs[], state (planned, running, passed, failed), evidence, commit, finished_at}`. `commit` is the run's `target_sha` once the test passed or failed, null otherwise. Proof kinds: `db, code, grpc, http, browser, manual`. Entry kinds: `http, grpc, browser, job, webhook, cli, migration, event, other`. An activity `status` is a route status, `change` (mapping events), `failed` (the run failed) or `info`.

### Status Rules

The plugin derives these; the planner never sets a route status directly. Put them in one pure module with unit tests.

| Route status | Color | When |
| --- | --- | --- |
| untested | red | no tests |
| planned | orange | has tests, none running, not all passed, none failed |
| running | orange with spinner | any test running |
| proven | green | at least one test and all passed |
| issue | blue | any test failed |

Where rows overlap (a route with one failed and one running test), issue wins over running, and running over planned. Implemented in `src/status.ts` (`routeStatus`, `proofStates`, `statusCounts`, `verdict`); a proof kind no test lists has state `null` (no icon).

- A proof icon takes the worst state among the route's tests that list that proof, in the order failed, running, planned, passed.
- A test may become `passed` only with non-empty `evidence` (the command and an output excerpt, a browser run id, or the request and response). Reject the call otherwise.
- A test that becomes `failed` must carry an issue summary.
- A `passed` or `failed` result must state the commit it ran against; reject it unless that equals the run's `target_sha`.
- Mapping is finished only when the planner moves the run to phase `test`. The plugin refuses that move while any symbol is still queued or tracing.
- Verdict is "Ready" only when all of these hold: mapping is finished; there is at least one symbol; every route is proven; every symbol with no route has been accepted by the user with a reason. Accepting such a symbol is what lets the verdict turn Ready; nothing else does. Otherwise "Not ready" with the counts. `release_testing_finish` never changes the verdict. The verdict object is `{ready, text, reasons[], counts}`: `text` is "Ready: all N routes found are proven" or "Not ready"; `reasons` lists what blocks Ready (for example "1 of 3 routes are not proven", "1 changed symbol has no route and is not accepted").
- The page words a Ready verdict as "Ready: all N routes found are proven". The plugin cannot detect a route the planner never reported, so the wording must not claim more.

### Planner Tools

Only a run's own session may call these. Take the calling session id from the verified `payload.context.sessionId` and resolve the run through `session_index`, as PR Review does. Reject a call with no session id or with no index entry. Each accepted call increments `runs.progress_seq`.

| Tool | Effect |
| --- | --- |
| `release_testing_phase({phase, note?, abort_reason?})` | sets phase and the live line; `abort_reason` fails the run |
| `release_testing_set_symbols({base_sha, target_sha, symbols[]})` | records the changed symbols as queued; rejects shas that differ from the run's; symbols removed by the change are included with `side: base` |
| `release_testing_trace({symbol_id, state, routes?[]})` | `tracing` marks the symbol; `done` upserts its routes (dedupe on `key`) and returns their ids; empty `routes` means no route found |
| `release_testing_plan_test({route_id, kind, name, proofs[], command?})` | adds a planned test, returns its id |
| `release_testing_test_result({test_id, state, commit?, evidence?, issue?})` | `running`, `passed` or `failed`, checked against the status rules |
| `release_testing_finish({summary})` | run becomes idle |

Contract details settled in step 2 (`src/tools.ts`; the manifest schemas carry the same text for the model):

- Every tool rejects unknown arguments and names the field, the unknown id (with the run's known ids) or the limit in its error. A refused call writes nothing. A call on a `failed` or `cancelled` run is refused; a call on an `idle` run makes it live again (`mapping` or `testing`).
- Every accepted call increments `progress_seq`, resets `idle_ends`, sets `now` to the activity line and `updated_at`.
- `phase`: `diff` and `trace` set `mapping_done` false and status `mapping`; `test` needs `set_symbols` to have been called and no queued or tracing symbol, then sets `mapping_done` true and status `testing`. Returns `{ok, run_id, phase, mapping_done}`; with `abort_reason`, `{ok, run_id, status: "failed", reason}`. After the first call, a `note` in the phase the run is already in is the live line and activity line on its own, without the phase prefix (step 6: the planner uses it to say it waits for the owner to approve a command).
- `set_symbols`: symbols are `{name, file, line?, side}`; ids `S1…`; a name + file already reported is skipped, so calling again only adds; refused once mapping is finished (move back to phase `trace` first). Returns `{ok, added, symbols[] {id, name, file, side, state}}`.
- `trace`: a route is `{key, entry_kind, title, hops[1..30] {name, file?, line?, changed?}}`. A key already known keeps its id, title, kind and tests, and gains the hops it did not have. Moves phase `diff` to `trace`; refused once mapping is finished. `done` is refused for a symbol still `queued` (step 6: the first real run went straight from queued to done, so the page never showed a symbol tracing); a symbol already `done` may be reported `done` again. Returns `{ok, symbol_id, state, route_ids[], routes[] {key, id, created}}`.
- `plan_test`: proofs must be non-empty; test ids are `<route id>.T<n>`. Returns `{ok, test_id, route_id, route_status}`.
- `test_result`: `running` refuses evidence and issue and clears the previous result (a retest). `passed` and `failed` need `commit` equal to `target_sha` (case-insensitive); `passed` needs evidence and refuses an issue; `failed` needs `issue.summary` and sets the route's issue. The route's issue is cleared when no test is failed any more. Returns `{ok, test_id, state, route_id, route_status}`.
- `finish`: stores `summary`, status `idle`. Returns `{ok, run_id, status, verdict (text), reasons}`.
- Tool code lives in `src/tools.ts` (`PLANNER_TOOLS`, `PLANNER_TOOL_SCHEMAS`); step 3 adds its tools beside them in `TOOLS` (`src/lib.ts`) and the manifest. Tests seed a run with `test/seed.ts` (`seedRun`, `callTool`, `ok`, `refused`, `get`, `seedSymbolAndRoute`).

Any session (`v0.1.0`): `release_testing_start`, `release_testing_list`, `release_testing_get`, `release_testing_cancel`. A planner session is refused `release_testing_start`. `v0.2.0` adds the tools in Any-Session Tools below.

Access policy (since `v0.1.0`), the same as PR Review: any signed-in user on the page and any session through the tools may list, read, start, cancel and delete runs (a planner session may only read, since `v0.2.0`); only a run's own planner session may write its symbols, routes and tests. The run records `started_by` (user id or session id). Test that a session other than the run's planner is refused every planner tool.

Every tool call that changes something appends one activity line.

### Any-Session Tools (v0.2.0)

Added 2026-12-09 at the owner's request: any Peckboard session can create, read and manage runs through MCP tools. Code: `src/sessionTools.ts` (`SESSION_TOOLS`, `SESSION_TOOL_SCHEMAS`; the four `v0.1.0` tools moved there from `src/runs.ts`). The tools call the functions the HTTP routes use (`gitOptions`, `startRun`, `runDetailChecked` = `GET run` with its missing-session check, `cancelRun`, `deleteRun`, `messageRun`, `ackSymbol`, `issueCard`, `pageProjects`); the planner-message tools import `askTestMessage`, `retestMessage`, `plannerAction` and `plannerBlockReason` from `page/util.js`, so a tool and the page cannot drift.

| Tool | Result |
| --- | --- |
| `release_testing_options({folder_id?, repo?, worktree?, ref?, commit_limit?})` | `GET options` data (folder defaults to the caller's), commit lists cut to `commit_limit` (default 30, max 100) with `commits_cut` / `base_commits_cut`, branches cut at 200 (`branches_cut`), `modes`, `models` (no Fable), `default_model`, `how_to_start` |
| `release_testing_start` | as in `v0.1.0`; errors name the choices: folders, repositories, worktrees, branches (for a ref that is not a commit) and models (no Fable) |
| `release_testing_list({status?, limit?})` | as in `v0.1.0` plus `total`, `cut` |
| `release_testing_status({id})` | `id, status, live, phase, mapping_done, now, verdict {ready, text, reasons}, counts, symbols {traced, total}, routes_by_status {untested, planned, running, proven, issue: [ids]}, base_ref, target_ref, target_sha, session_id, session_gone, last_route_id, run_error, summary (1,000 characters, summary_cut), updated_at`. The run's error is `run_error`, because a tool result with an `error` key reads as a refused call |
| `release_testing_routes({id, status?, entry_kind?, limit?, offset?})` | per route `id, title, entry_kind, status, proofs (only the kinds a test lists), hops, changed_hops, tests, issue (summary), issue_card (card id)`; at most 300 per call |
| `release_testing_route({id, route_id})` | the route as `GET run` has it (hops, tests with evidence in full, issue, issue card) plus `planner_action` (`ask`, `retest` or null) |
| `release_testing_paths({id, route_id?, limit?, offset?})` | per route `id, title, entry_kind, status, hops[] {name, file, line, changed}`; 50 routes per call by default, 300 at most |
| `release_testing_results({id, state?, route_id?, limit?, offset?, evidence_limit?})` | every test (`route_id, route_title, route_status, test_id, name, kind, state, proofs, command, evidence, evidence_cut, evidence_length, commit, finished_at`) and every issue (`route_id, route_title, summary, file, line, detail, detail_cut, card`); evidence and detail cut at 2,000 characters by default (up to 4,000), 50 tests per call by default, 300 at most |
| `release_testing_symbols({id, state?, limit?, offset?})` | symbols with `route_ids`, `acknowledged`, `needs_acceptance`; `state` is queued, tracing, done or `no_route`; 200 per call by default, 400 at most |
| `release_testing_activity({id, limit?})` | newest lines, 30 by default, 200 at most |
| `release_testing_get({id})` | as in `v0.1.0` (`GET run` with 20 activity lines) |
| `release_testing_cancel({id})` | as in `v0.1.0` |
| `release_testing_delete({id})` | `{ok, id, deleted}`; a live run is refused: "cancel it first with release_testing_cancel" |
| `release_testing_message({id, text})` | `messageRun` signed "session <id>" (message header and activity line) |
| `release_testing_request_test` / `release_testing_retest({id, route_id})` | the page's message; refused with `plannerBlockReason` (failed, cancelled, session gone) and when the route's `plannerAction` is not `ask` / `retest` |
| `release_testing_accept_symbol({id, symbol_id, reason})` | `ackSymbol`; `{ok, symbol_id, verdict}` |
| `release_testing_issue_card({id, route_id, project_id})` | `issueCard`; `{ok, card}` |
| `release_testing_projects()` | `GET projects` |

Rules: every tool refuses unknown arguments and out-of-range `limit` / `offset` / filter values, naming the valid ones; an unknown run says to call `release_testing_list`, an unknown route lists the run's route ids. Every result carries `page_hint`. List results say `total`, `returned` and `cut`. Every management tool (start, cancel, delete, message, request_test, retest, accept_symbol, issue_card) is refused to any session that has a `session_index` entry (a planner); the read tools and `release_testing_projects` stay open to it. Read tools run the `GET run` missing-session check, so a live run whose planner is gone reads as failed, as on the page. Tests: `test/sessionTools.test.ts` and the options/start part of `test/start.test.ts`; live check: `scripts/mcp-smoke.mjs`.

### HTTP Routes

JSON under `/api/plugin-ui/release-testing/`. Errors return `400 {error}`.

- `GET state` → `{runs, folders, models}`; runs newest first with status counts, without symbols, routes or activity. Each run is the run document without `route_ids`, plus `verdict` computed from its stored `counts`. Reads only the `runs` collection. A live run (`mapping` or `testing`) whose planner session no longer exists (`peckboard_orchestrate_session_state`) is marked `failed` with `error` "the planner session <id> no longer exists" before it is returned.
- `GET run?id=` → `{run, symbols, routes, activity, verdict, session_gone}`; routes carry their derived status and proof states. `run.counts` is recomputed from the documents; each route is the route document plus `status` (route status), `proofs` (`{db, code, grpc, http, browser, manual}` → worst test state or null) and `issue_card` (the `issue_cards` entry for its current issue, or null); `activity` is newest first. `session_gone` (step 5) is true when the run has no session or its session row no longer exists (failed and cancelled runs are not checked); a live run whose session is gone is marked `failed` first, as on `GET state`. An unknown id is `400 {error: "run <id> not found"}`.
- `GET options?folder_id=&repo=&worktree=&ref=` → repositories found in the folder, worktrees of the chosen repository, branches and the newest 100 commits. It runs fixed read-only git commands through `peckboard_exec` with `-C <absolute path>` (see the answers table above). The path must resolve inside the chosen folder; refs must be plain ref names; every value is its own argv item, refs after `--end-of-options`. Shape (settled in step 3, `src/git.ts`): `{folder {id, name, path}, repos [{path, name}] (name relative to the folder, "." for the folder itself; found by a `node -e` walk at most 3 levels deep skipping hidden directories, node_modules, target and linked worktrees; falls back to the folder itself when it is a repository top level), repo (chosen path: query `repo`, else the first; null when none), default_branch (origin's HEAD when it names a local branch, else main, master, the main worktree's branch, the first branch), worktrees [{path, branch (null when detached), head, main}] (only those inside the folder; prunable, bare and `release-testing-worktrees/` entries dropped), worktree (query `worktree`, else the main worktree), branches [{name, sha, default}] (local heads), ref (whose commits are listed: query `ref`, else the worktree's branch, else the default branch), commits [{sha, short, subject, date}] (newest 100 of `ref`), base_commits (newest 100 of the default branch)}`. A folder with no repository returns `repos: []` and empty or null fields.
- `GET projects` → `{projects: [{id, name, folder_id, status}]}` sorted by name, for the issue-card picker (`peckboard_list_projects`; nothing else of a project is passed on).
- `POST start {folder_id, repo_path, worktree_path, mode, base, target, model}` → `{run}` (a run as in `GET state`). `base` and `target` are branch names or commit shas; `model` is an id from `GET state` `models` (omitted: the strongest Claude model, never Fable). The server resolves base and target to full shas and stores them before the session is created. It enforces the mode: `branch` needs base on the default branch and target a commit that is not on the default branch but is on another branch; `commits` needs both to be commits on the default branch with base an ancestor of target. Unknown fields are refused. Settled in step 3 (`src/runs.ts`): `base_ref` / `target_ref` keep a branch name as given and show a sha as `<branch> @ <short sha>`; `started_by` is `user:<id>` from the page or `session:<id>` from `release_testing_start`. Order: run document and first activity line, then the session (`peckboard_orchestrate_create_session` in the run's folder), then `session_index`, then `session_id` on the run, then the kickoff message (`peckboard_orchestrate_send`). A failure after the run exists leaves it `failed` with the reason in `error` (the page gets `{run}` with that status; the tool gets an error).
- `POST cancel {id}` → `{ok: true}`: terminates the planner (`peckboard_orchestrate_terminate`) and marks the run `cancelled` (a failed or cancelled run is left as it is). `POST delete {id}` → `{ok: true}`: stops a live planner, then removes the run's documents and its `session_index` entry; the session (its transcript) stays.
- `POST message {id, text}` → `{ok: true}`: sends the text (at most 4,000 characters) to the planner session and resets `idle_ends`; refused for a failed or cancelled run.
- `POST ack-symbol {id, symbol_id, reason}` → `{ok, symbol_id, verdict}`: marks a traced symbol with no route as accepted (`acknowledged {reason, at}`), updates `symbols_unmapped` / `symbols_unacked` on the run's counts and appends an activity line. `reason` is required, at most 300 characters. Refused (writing nothing) for an unknown run or symbol, a symbol still queued or tracing, a symbol with routes, an already accepted symbol, or an unknown field. It does not count as planner progress. Any run status is allowed.
- `POST issue-card {id, route_id, project_id}` → `{ok, card}` (the `issue_cards` entry): creates a backlog card in the project through `peckboard_create_card`. Title: the issue summary. Description (Markdown): the run, repository and both commits; Issue (summary, file:line, detail); Route (id, entry kind, title, key); Code Path (numbered hops, changed ones marked); Failing Test(s) (id, kind, name, proofs, commit, command and evidence in fences). Refused when the route has no issue, a card already exists for the same issue (the error names it), the project is unknown, or a field is unknown or missing; the record is size-checked before the card is created. Core skips the board broadcast for plugin-made cards, so the board shows it after its next refresh.
- Planner messages (step 5): "Ask planner for a test" and "Retest" go through `POST message`; the page words them (`askTestMessage`, `retestMessage` in `page/util.js`), naming the route id, title and entry kind, the target sha and the tools to use (for a retest: the passed or failed tests, at most 10 listed, and the current issue), within the 4,000-character limit.
- Card link (step 5): the page shows the card's absolute link (`/projects/<project id>?card=<card id>`) with a Copy button instead of opening it. The page iframe is sandboxed without `allow-same-origin`; a tab it opens inherits that sandbox and the app loads blank there (core answers its `Origin: null` requests with 403), and no host message navigates the app to a card. A core `plugin-ui-open-card` message (like `plugin-ui-open-session`) would make it clickable.
- Permissions (step 5): `peckboard_list_projects` and `peckboard_create_card` are ungated in core and no manifest permission exists for them (an unknown permission stops the plugin from loading, `ALLOWED_PERMISSIONS` in `src/plugin/manager.rs`), so the manifest lists none; both are declared in `src/index.d.ts`.

### Planner Session

The plugin creates one session per run, named `Release test: <target ref>`, with a system prompt made of a default prompt plus a fixed contract. The contract says:

1. Never change the user's checkout or the chosen worktree. Read the diff with `git diff <base_sha>..<target_sha>`. On the first tool call the plugin returns the ids of runs that are still live (`live_run_ids` plus a `worktrees_note`, added to the result of the planner's first accepted tool call, the one made while `progress_seq` is 0); run `git worktree prune` and remove any directory under `release-testing-worktrees/` that belongs to no live run. To read and run code, create a detached worktree at `release-testing-worktrees/<run_id>` inside the repository at the target commit, excluded through `.git/info/exclude`, and remove it before calling `release_testing_finish`.
2. Report the changed symbols first, including symbols the change removed. Then trace each one to every entry point that reaches it. The graphify tools describe whatever the folder's checkout held when its graph was last built, which may not be the target commit: use them as a hint only, and confirm every step of a route by reading the code in the detached worktree at the target commit (and `git show <base_sha>:<file>` for removed code). Report each symbol as `tracing` before starting it and `done` when finished. Move to phase `test` only when every symbol is done.
3. For each route, plan a test, report it, run it, and report the result with evidence. Prefer an existing test that already covers the route; otherwise write one in the detached worktree, or test by hand against a scratch instance.
4. Never report `passed` without having run the test in this session.
5. Call `release_testing_finish` when no more routes can be advanced, and say which are left and why.

Watchdog on `session.agent.ended`: the event does not say what the run did, so compare `runs.progress_seq` with `runs.seq_at_last_end`. If the run is not finished and the counter did not move, increment `idle_ends` and send one nudge; when `idle_ends` reaches 2, fail the run with a clear error. Any progress resets `idle_ends`. Then store the counter in `seq_at_last_end`. The watchdog must not run git: `peckboard_exec` is refused when no request or tool call is in flight. Implemented in `src/runs.ts` (`onAgentEnded`); the prompt, kickoff and nudge texts are in `src/prompt.ts`. The any-session tools are in `src/sessionTools.ts` (see Any-Session Tools); `_start` defaults `folder_id` to the caller's folder and is refused to any session that has a `session_index` entry.

Cancel terminates the session, which is fire-and-forget, so the planner cannot be relied on to remove its worktree. Leftover worktrees are removed by the next run's planner (contract rule 1). The run page of a cancelled or failed run says that a worktree may remain and where.

### Live Updates

The page fetches on load, then refetches on every `plugin-data` event, at most one request per 300 ms during a burst with a final request after the burst ends. It also polls every 5 seconds while the open run is live (or any run on the list is live), and refetches when the event stream reconnects and when the tab becomes visible again. A missed final event must therefore correct itself within 5 seconds.

Settled in step 4 (`page/main.js`, `page/view.js`, `page/util.js`):

- `createThrottle` (`page/util.js`) gives the 300 ms limit with a trailing request; a trigger while a request is in flight queues one more after it.
- The poll is 5 seconds while the open run, or any listed run, is `mapping` or `testing`, and 30 seconds otherwise. A tab that becomes visible refetches at once.
- The host forwards only `plugin-data` frames into the iframe (`web/src/hooks/usePluginDataForward.ts`), not the socket's reconnects, so a reconnect is covered by the 5-second poll instead of a reconnect refetch.
- The New Run form is never refetched: a redraw would wipe what the user picked.
- The run view is patched in place: route rows, symbols and activity lines are keyed by id and rebuilt only when what they show changed, and only those flash. The selected route, the scroll position, focus, open evidence blocks and running spinners survive a refetch. The runs list is redrawn only when its data (or the minute, for ages) changed.
- `?rt_events=off` on the app URL (Peckboard forwards the query into the iframe) makes the page ignore `plugin-data`, so the poll fallback can be checked in a real browser as if the event stream were blocked.

### Execution Steps

Work happens in `peck-plugins/release-testing/` inside the Peckboard checkout. Commit and push to `main` of that repository only.

Steps 3 and 4 run at the same time. Each of those two workers works in its own git worktree and branch so they do not share an index or build output: `git -C peck-plugins/release-testing worktree add .worktrees/step-3 -b step-3` (and `step-4`); add `.worktrees/` to the plugin's `.gitignore` if it is not there. Step 2 freezes the HTTP response shapes; a worker who must change one updates this file first. To land: rebase the branch on `origin/main`, run `npm test` and `./build.sh` in the worktree, push to `main`, then remove the worktree and branch. Whoever lands second does the rebase and reruns both checks.

1. **Scaffold.** Copy the build setup from `peck-plugins/pr-review/` (`build.sh`, `esbuild.js`, `tsconfig.json`, `package.json`, `src/host.ts`, `src/index.d.ts`, `test/fakeHost.ts`, `test/ffi.test.ts`, `.gitignore`). Write a manifest with a sidebar entry "Release Testing" and an empty page. Pass: `./build.sh` writes `dist/plugin.wasm` and `npm test` passes.
2. **State and tools.** Data model, status rules, validation, the six planner tools, `GET state` and `GET run`. Pass: vitest covers every row of the status table, each rejection, route dedupe, and the activity cap.
3. **Start flow.** `GET options`, `POST start`, cancel, delete, session creation, prompt and contract, watchdog, the any-session tools. Pass: vitest with the fake host covers start, a refused planner-session start, cancel, and both watchdog branches; on a scratch Peckboard a run started from `POST start` creates a session that calls `release_testing_set_symbols`. Outcome (2026-12-09): vitest and a scratch check with a mock model passed (`GET options` on a nested repository, `POST start` created the session and sent the kickoff, the watchdog nudged once and failed the run on the second silent turn). The real-model part was NOT run: a scratch Peckboard has no Claude accounts, and the owner ruled out the machine's real HOME and copied or pasted tokens. The owner moved it to step 6, whose first real run must show the planner calling `release_testing_set_symbols` and `release_testing_trace`.
4. **Page.** Runs list, New Run form, run view as in the designs, live as the Live Updates section says. Pass: in a real browser, with a run driven by tool calls, a new route appears and a status changes without a reload within 2 seconds, at desktop width and at 380 px, in light and dark; and with the event stream blocked, the same change still shows within 6 seconds.
5. **Actions.** Paths tab, Follow toggle, ask the planner for a test, retest, acknowledge a symbol with no route, create a card from an issue. Pass: each action checked in a real browser, plus vitest for the routes behind them. Outcome (2026-12-09): `test/actions.test.ts` covers `ack-symbol` (Ready when it was the last blocker, every refusal), `issue-card` (content, refused without an issue, not twice for one issue, a new issue gets its own), `GET projects`, `last_route_id`, `session_gone` and the message texts; `test/page.test.ts` covers the Paths tab, Follow, the planner buttons and reasons, the card dialog, Accept, Cancel / Delete / Run again and the prefilled form. Every action was exercised in a real browser on a scratch Peckboard at desktop width and 380 px, light and dark (see the card 5 report).
6. **Prove and release.** Run the plugin for real on a scratch Peckboard against a small sample repository with a known change and a written list of the exact routes expected, record the browser run, fix what breaks, then release `v0.1.0`. Pass: the recorded run shows mapping and testing live, reports exactly the expected routes, and ends with the expected verdict; the release asset exists on GitHub and its sha256 matches the registry entry. A run that misses an expected route is a failure of this step even if the page says Ready. The registry is its own repository (`peck-plugins/_registry/`, remote `PeckBoard/plugins`); the step 6 worker commits the entry there.
   Outcome (2026-12-09). The owner moved the real run to the provider test instance (a scratch Peckboard has no Claude account). Sample repository: an HTTP handler `POST /quote` (`handleQuote`), a scheduled job `nightly_invoices` (`scheduledJobs` → `runNightlyInvoices`), both calling the service function `computeTotal`, a config file and a unit test for the handler. The second commit changed `computeTotal` to price in whole cents and dropped its `qty ?? 1` default, and flipped the unused config key `features.giftWrap`. The handler rejects a missing `qty`, but the job's pending orders have lines without one, so only the job route breaks (amounts become NaN). Expected: symbols `computeTotal` (routes HTTP and job) and `features.giftWrap` (no route); `POST /quote` proven; `job nightly_invoices` issue; verdict Not ready.

   Two full runs with `claude:claude-opus-5-5`, both started from the New Run form, both ended with exactly that outcome. Run 1 showed what to fix: the planner reported symbols straight from queued to done (the page never showed a symbol tracing), marked tests running long before they ran, and stalled on command approvals with nothing on the page saying so. Fixes (commit 705f0f3): `trace` `done` is refused for a queued symbol; a `phase` note in the current phase is the live line on its own; the prompt asks for one symbol at a time, `running` right before a test runs, few commands, and an approval-wait note; the nudge says the same. Run 2 (the final run) showed each symbol tracing then done, both routes, the approval wait on the live line, R1 proven by the existing unit test plus a real HTTP request, R2 failed with the NaN issue, and the planner removed its worktree. The final checks on it (accept the config symbol, create a card from the issue, Cancel and Delete on a short third run, 380 px light and dark) passed. Not exercised with a real model: Retest and Ask planner for a test (checked with tool-driven runs in step 5).

7. **Any-session MCP tools and release `v0.2.0`** (owner request, 2026-12-09). The tools in Any-Session Tools, vitest for each (happy path on a seeded run, filters, paging and truncation flags, refusals, statuses equal to `GET run`), README Agent Tools, then release `v0.2.0` and its registry entry. Outcome (2026-12-09): `npm test` passes (165 tests); `scripts/mcp-smoke.mjs` on a scratch Peckboard called every tool through core's `/mcp` from an ordinary session (35 checks: options equal to `GET options`, start from the picked options, every read tool equal to `GET run`, every management tool and its refusals, a planner refused management). A scratch session's MCP token works only while its turn runs and the scratch planner model (a mock) ends its turn at once, so the script switches the planner session to `mock:block` and drives the planner tools with that turn's token.

   Released: `v0.2.0` (commit d3c32e4), asset sha256 `aa52392dcaaacfc75fe82d4afc511c852281e87db816440550c853452d812070`, registry entry updated in `PeckBoard/plugins` (commit d08b59f). A fresh scratch Peckboard 0.1.190 (the entry's `min_peckboard`; the checkout's `target/verify/peckboard` is 0.1.181 and is refused) installed it from the public registry (`RT_FROM_REGISTRY=1`): the installed wasm's sha256 equals the entry's, it reports version 0.2.0, and the full `mcp-smoke.mjs` run passed on it.

If a step leaves partial state (a half-written store document, a leftover worktree, a scratch server), the worker removes it before finishing and says so in the card report.

## Alternatives

| Option | Tradeoff | Choose it if |
| --- | --- | --- |
| TypeScript plugin with a planner session (chosen) | No core changes; route tracing is only as good as the model and graphify | default |
| Static call-graph tracing inside the plugin | Repeatable, but needs a parser per language and cannot run in the WASM sandbox | the planner's routes prove unreliable in step 6 |
| Build into Peckboard core | Direct git and WebSocket access, but couples releases to core and its long verify | `peckboard_exec` cannot run git and no host function can be added |
| Poll instead of `plugin-data` | Simpler, but updates lag and cost requests | the `plugin-data` event turns out not to reach the page |

## Decisions

Agreed with the owner:

- Colors: red no test, orange planned, green proven, blue issue. Running is orange with a spinner.
- Proof icons: DB, code, gRPC, HTTP, browser, manual.
- Mapping and testing both update live.
- Repository `PeckBoard/release-testing`; workers run on Opus 5.5 on the Personal 2 account.

Proposed by the designer, shown in the designs and not objected to:

- Green needs a recorded passing test with evidence. Reason: otherwise the verdict rests on the model's word.
- Changed symbols with no route are listed and block "Ready" until the owner accepts each with a reason. Reason: tracing misses config, dynamic dispatch and SQL in strings.
- Each status has a label as well as a color.

Settled during the build:

- None. The New Run form question is settled: `peckboard_exec` runs `git -C <absolute path>` from the global page (probed live in step 1). Repositories nested in a folder are found with a bounded directory walk (see the answers table).

Plan review: reviewed on 2026-12-09 by `codex:gpt-6.2-sol` (session 59905a30-be39-49d9-826a-4108b22cbbfb) against the first revision (commit 1e66972). It raised 9 findings; all are addressed in this revision, except that its doubt about running git from the global page was answered by step 1's live probe. This revision has not been reviewed again.

Out of scope for `v0.1.0`: comparing two runs, re-running only the routes a new commit touched, posting results to GitHub.

Overall pass: step 6's pass criterion is met and `npm test` passes on `main`. Fail: any status shown on the page that the store does not hold, or a green route without evidence.
