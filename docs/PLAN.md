# Release Testing Plugin: Build Plan

This file is the source of truth for the build. Cards point at sections of it. If a card and this file disagree, this file wins.

## Goal

The owner of a Peckboard install wants to know whether a target commit is safe to send to production. They pick a repository, a worktree and two commits. A planner session then finds every code route the change touches, plans and runs a test for each one, and the page shows the result live as it happens.

Deliverable: a Peckboard plugin named `release-testing`, stored in `git@github.com:PeckBoard/release-testing.git`, released as `v0.1.0`.

Success, as the owner sees it:

- They start a run from the page and the list of changed symbols appears, then routes appear one by one while the planner traces them, with no page reload.
- Each route moves from red (no test) to orange (test planned or running) to green (proven) or blue (issue found), within 2 seconds of the planner reporting it.
- Each route shows icons for what a test proved: DB, code, gRPC, HTTP, browser, manual.
- The headline says "Ready" only when every route is green and no changed symbol is left without a route.

## Problem

Today there is no view that ties a diff to the routes it affects and to the tests that prove them. The PR Review plugin (`peck-plugins/pr-review/`) reviews a branch but does not map routes or track tests. Release decisions rest on a test suite passing, which says nothing about routes that have no test.

Facts the build relies on (checked on 2026-12-09 in the Peckboard repository):

- `peck-plugins/pr-review/` is a TypeScript plugin compiled to WASM with `extism-js`, kept in its own git repository nested in the Peckboard checkout and ignored by the root `.gitignore`. It is the template for this plugin: session-backed, page plus MCP tools, document store.
- A plugin page receives a `plugin-ui-event` message with event `plugin-data` whenever the plugin writes to its store (`peck-plugins/pr-review/page/main.js` line 75; core side `src/ws/plugin_ui.rs`). The frame names the collection only, so the page refetches.
- Host functions are registered in `src/plugin/host.rs` (around lines 4880 to 5445). Among them: `peckboard_store_*`, `peckboard_list_folders`, `peckboard_list_models`, `peckboard_orchestrate_create_session`, `peckboard_orchestrate_send`, `peckboard_orchestrate_terminate`, `peckboard_create_card`, `peckboard_list_projects`, `peckboard_exec`.
- Every host call a plugin makes must also be declared in `src/index.d.ts`, or it fails at runtime with "not a function" while vitest mocks hide it.

Unknowns, and how to settle them:

| Unknown | How to check |
| --- | --- |
| Whether `peckboard_exec` may run read-only `git` in a folder from a page request, and which permission it needs | Read `peckboard_exec` in `src/plugin/host.rs` and a plugin that calls it (search `peck-plugins/` for `peckboard_exec`) |
| Size limit of one store document | Read `store_put` validation in `src/plugin/host.rs` |
| How a locally built `.wasm` is installed into a scratch Peckboard | Read `tmp-pf-verify.mjs` in the Peckboard root if it exists, and search `src/plugin/` for `PECKBOARD_PREINSTALL_PLUGINS` |
| Where the plugin registry entry for `pr-review` lives | Search the Peckboard repository for `pr-review` in `*.json` |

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

### Data Model

Store collections. One document per run in each, keyed by run id.

| Collection | Content |
| --- | --- |
| `runs` | `id, folder_id, repo_path, worktree_path, mode (branch or commits), base_ref, base_sha, target_ref, target_sha, model, session_id, status (mapping, testing, idle, failed, cancelled), phase (diff, trace, test), now, error, created_at, updated_at` |
| `symbols` | `items[]: id, name, file, line, state (queued, tracing, done), route_ids[], acknowledged {reason, at}` |
| `routes` | `items[]: id (R1…), key, entry_kind, title, hops[] {name, file, line, changed}, tests[], issue {summary, detail, file, line}` |
| `activity` | newest 200 of `{at, text, status}` |
| `session_index` | key = session id, value = `{run_id}` |

A test is `{id, kind (unit, integration, e2e, browser, api, manual), name, command, proofs[], state (planned, running, passed, failed), evidence, finished_at}`. Proof kinds: `db, code, grpc, http, browser, manual`. Entry kinds: `http, grpc, browser, job, webhook, cli, migration, event, other`.

### Status Rules

The plugin derives these; the planner never sets a route status directly. Put them in one pure module with unit tests.

| Route status | Color | When |
| --- | --- | --- |
| untested | red | no tests |
| planned | orange | has tests, none running, not all passed, none failed |
| running | orange with spinner | any test running |
| proven | green | at least one test and all passed |
| issue | blue | any test failed |

- A proof icon takes the worst state among the route's tests that list that proof, in the order failed, running, planned, passed.
- A test may become `passed` only with non-empty `evidence` (the command and an output excerpt, a browser run id, or the request and response). Reject the call otherwise.
- A test that becomes `failed` must carry an issue summary.
- Verdict is "Ready" only when mapping is finished, every route is proven, and every symbol with no route is acknowledged by the user with a reason. Otherwise "Not ready" with the counts.

### Planner Tools

Only a run's own session may call these; resolve the run from the calling session id through `session_index`, as PR Review does.

| Tool | Effect |
| --- | --- |
| `release_testing_phase({phase, note?, abort_reason?})` | sets phase and the live line; `abort_reason` fails the run |
| `release_testing_set_symbols({base_sha, target_sha, symbols[]})` | records the changed symbols as queued |
| `release_testing_trace({symbol_id, state, routes?[]})` | `tracing` marks the symbol; `done` upserts its routes (dedupe on `key`) and returns their ids; empty `routes` means no route found |
| `release_testing_plan_test({route_id, kind, name, proofs[], command?})` | adds a planned test, returns its id |
| `release_testing_test_result({test_id, state, evidence?, issue?})` | `running`, `passed` or `failed`, checked against the status rules |
| `release_testing_finish({summary})` | run becomes idle |

Any session: `release_testing_start`, `release_testing_list`, `release_testing_get`, `release_testing_cancel`. A planner session is refused `release_testing_start`.

Every tool call that changes something appends one activity line.

### HTTP Routes

JSON under `/api/plugin-ui/release-testing/`. Errors return `400 {error}`.

- `GET state` → `{runs, folders, models}`; runs newest first with status counts, without symbols, routes or activity.
- `GET run?id=` → `{run, symbols, routes, activity, verdict}`; routes carry their derived status and proof states.
- `GET options?folder_id=&repo=&worktree=` → repositories found in the folder, worktrees of the chosen repository, branches and the newest 100 commits.
- `POST start {folder_id, repo_path, worktree_path, mode, base, target, model}` → `{run}`.
- `POST cancel {id}`, `POST delete {id}` → `{ok: true}`.
- `POST message {id, text}` → sends the text to the planner session.
- `POST ack-symbol {id, symbol_id, reason}` → marks a symbol with no route as accepted.
- `POST issue-card {id, route_id, project_id}` → creates a Peckboard card from the route's issue.

### Planner Session

The plugin creates one session per run, named `Release test: <target ref>`, with a system prompt made of a default prompt plus a fixed contract. The contract says:

1. Never change the user's checkout or the chosen worktree. Read the diff with `git diff <base_sha>..<target_sha>`. To run tests, create a detached worktree at `release-testing-worktrees/<run_id>` inside the repository at the target commit, excluded through `.git/info/exclude`, and remove it at the end.
2. Report the changed symbols first, then trace each one to every entry point that reaches it, using the graphify tools when available and reading code otherwise. Report each symbol as `tracing` before starting it and `done` when finished.
3. For each route, plan a test, report it, run it, and report the result with evidence. Prefer an existing test that already covers the route; otherwise write one in the detached worktree, or test by hand against a scratch instance.
4. Never report `passed` without having run the test in this session.
5. Call `release_testing_finish` when no more routes can be advanced, and say which are left and why.

Watchdog on `session.agent.ended`, as in PR Review: if the run is not finished and the last run made no tool call, send one nudge; after two such runs in a row, fail the run with a clear error.

### Execution Steps

Work happens in `peck-plugins/release-testing/` inside the Peckboard checkout. Commit and push to `main` of that repository only.

1. **Scaffold.** Copy the build setup from `peck-plugins/pr-review/` (`build.sh`, `esbuild.js`, `tsconfig.json`, `package.json`, `src/host.ts`, `src/index.d.ts`, `test/fakeHost.ts`, `test/ffi.test.ts`, `.gitignore`). Write a manifest with a sidebar entry "Release Testing" and an empty page. Pass: `./build.sh` writes `dist/plugin.wasm` and `npm test` passes.
2. **State and tools.** Data model, status rules, validation, the six planner tools, `GET state` and `GET run`. Pass: vitest covers every row of the status table, each rejection, route dedupe, and the activity cap.
3. **Start flow.** `GET options`, `POST start`, cancel, delete, session creation, prompt and contract, watchdog, the any-session tools. Pass: vitest with the fake host covers start, a refused planner-session start, cancel, and both watchdog branches; on a scratch Peckboard a run started from `POST start` creates a session that calls `release_testing_set_symbols`.
4. **Page.** Runs list, New Run form, run view as in the designs, live through `plugin-data`. Pass: in a real browser, with a run driven by tool calls, a new route appears and a status changes without a reload, at desktop width and at 380 px, in light and dark.
5. **Actions.** Paths tab, Follow toggle, ask the planner for a test, retest, acknowledge a symbol with no route, create a card from an issue. Pass: each action checked in a real browser, plus vitest for the routes behind them.
6. **Prove and release.** Run the plugin for real on a scratch Peckboard against a small sample repository with a known change, record the browser run, fix what breaks, then release `v0.1.0`. Pass: the recorded run shows mapping and testing live and ends with a correct verdict; the release asset exists on GitHub and its sha256 matches the registry entry.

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

Open, decide during the build and record here:

- Whether the New Run form can list repositories, worktrees and commits itself (needs `peckboard_exec` to allow git). If not, stop and ask the owner before choosing between a core change and plain validated ref inputs.

Out of scope for `v0.1.0`: comparing two runs, re-running only the routes a new commit touched, posting results to GitHub.

Overall pass: step 6's pass criterion is met and `npm test` passes on `main`. Fail: any status shown on the page that the store does not hold, or a green route without evidence.
