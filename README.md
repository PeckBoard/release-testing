# Release Testing

A Peckboard plugin that answers one question: is this commit safe to send to
production? You pick a folder, a repository, a worktree and two commits on the
global **Release Testing** page. The plugin starts a planner session named
`Release test: <target>`, a normal session you can open and follow. That
session:

1. reads `git diff <base>..<target>` and reports every **changed symbol**
   (functions, types, config keys, migrations), including symbols the change
   removed;
2. **traces** each symbol, one at a time, to every entry point that reaches it
   (HTTP or gRPC handler, page, job, webhook, CLI command, migration, event
   consumer) and reports each **route** with its hops;
3. creates a **detached worktree** at the target commit inside the repository
   (`release-testing-worktrees/<run id>`, excluded through `.git/info/exclude`),
   so your checkout is never touched;
4. **plans, runs and reports a test** for each route, preferring an existing
   test, otherwise writing one in the worktree or testing by hand;
5. removes its worktree and finishes with a summary of what is left and why.

The page shows every step live. Each route moves from red to orange to green or
blue:

| Color  | Status                 | Meaning                                         |
| ------ | ---------------------- | ----------------------------------------------- |
| Red    | No test                | No test planned yet                             |
| Orange | Test planned / running | A test is planned or running (spinner)          |
| Green  | Proven                 | At least one test, and all passed with evidence |
| Blue   | Issue found            | A test failed; the route carries the issue      |

Icons on each route show what its tests proved: DB, code, gRPC, HTTP, browser,
manual. The plugin derives every status from the planner's reports; the
planner never sets one. The headline reads **Ready: all N routes found are
proven** only when mapping is finished, every route is proven and every changed
symbol without a route has been accepted by you with a reason. Otherwise it
reads **Not ready** with the reasons.

## Build

A Peckboard component (component SDK `plugin-sdk-v1.0.0-rc.4`, QuickJS
backend); needs Peckboard 0.2 or later.

```bash
npm ci        # also bundles the page (prepare)
npm test      # bundle + vitest
npm run build # bundle + peck-plugin-build → dist/release-testing.wasm
```

Needs Node 20+ and the SDK's `peck-plugin` tool (set `PECK_PLUGIN` to a local
build). `scripts/bundle-page.mjs` bundles `page/main.js` into
`src/generated/pageBundle.ts` (not committed), which `src/page.ts` inlines
into the served HTML.

## Layout

| File                  | Role                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `manifest.json`       | Identity, capabilities, hooks, sidebar entry, routes, tool schemas (static; tests check it against the sources) |
| `src/index.ts`        | Component entry: `handle(hook, payload)`                                                                        |
| `src/http.ts`         | Page shell and the authed `/api/plugin-ui/release-testing/*` routes                                             |
| `src/state.ts`        | `GET state` and `GET run`                                                                                       |
| `src/git.ts`          | `GET options`: repositories, worktrees, branches, commits (read-only git)                                       |
| `src/runs.ts`         | Start, cancel, delete, message, watchdog, any-session tools                                                     |
| `src/tools.ts`        | The six planner tools and their validation                                                                      |
| `src/actions.ts`      | Accept a symbol, create a card from an issue, project list                                                      |
| `src/runs.ts`         | Start, cancel, delete, message, watchdog, missing-session checks                                                |
| `src/sessionTools.ts` | The any-session MCP tools (create, read, manage) and their schemas                                              |
| `src/store.ts`        | Document layout, size checks, write and delete order                                                            |
| `src/prompt.ts`       | Planner prompt, fixed contract, kickoff and nudge messages                                                      |
| `src/types.ts`        | Data model, enums and size limits                                                                               |
| `src/host.ts`         | Host calls through the SDK's `hostCall`                                                                         |
| `page/`               | The page: runs list, New Run form, live run view (bundled into the wasm)                                        |
| `docs/PLAN.md`        | Build plan and contracts (source of truth)                                                                      |
| `design/`             | Approved designs; open the HTML files in a browser                                                              |

## Routes

All JSON, under `/api/plugin-ui/release-testing/`. Errors return `400 {error}`.
Full shapes are in [docs/PLAN.md](docs/PLAN.md), HTTP Routes.

- `GET state` → `{runs, folders, models}`; runs newest first with counts and
  verdict, without symbols, routes or activity.
- `GET run?id=` → `{run, symbols, routes, activity, verdict, session_gone}`;
  each route carries its derived status, proof icons and issue card.
- `GET options?folder_id=&repo=&worktree=&ref=` → repositories in the folder,
  worktrees, branches and the newest 100 commits, for the New Run form.
- `GET projects` → `{projects}` for the issue-card picker.
- `POST start {folder_id, repo_path, worktree_path, mode, base, target, model}`
  → `{run}`. `mode` is `branch` (default branch against a branch commit) or
  `commits` (two commits on the default branch).
- `POST cancel {id}` / `POST delete {id}` → `{ok: true}`. Delete keeps the
  planner session (your transcript).
- `POST message {id, text}` → `{ok: true}`: the page's "Ask planner for a
  test" and "Retest" use it.
- `POST ack-symbol {id, symbol_id, reason}` → `{ok, symbol_id, verdict}`:
  accept a changed symbol that has no route.
- `POST issue-card {id, route_id, project_id}` → `{ok, card}`: a backlog card
  with the issue, route, code path and failing test.

## Agent Tools

### Starting and Managing Runs (Any Session)

- `release_testing_start({mode, base, target, folder_id?, repo_path?, worktree_path?, model?})`
  starts a run; the folder defaults to the calling session's own.
- `release_testing_list({status?, limit?})`, `release_testing_get({id})`,
  `release_testing_cancel({id})`.

A planner session is refused `release_testing_start`, so runs never recurse.

### Any Session: Create, Read and Manage Runs

Every Peckboard session can drive Release Testing through these tools. They
call the same code as the page's routes, so they show the statuses the page
shows. Results are JSON, small by default, carry a `page_hint` naming the page,
and say when a list or a text was cut (`cut`, `evidence_cut`, …; page with
`offset`). Unknown arguments, runs, routes, symbols and filter values are
refused with the valid choices.

Create:

- `release_testing_options({folder_id?, repo?, worktree?, ref?, commit_limit?})`:
  repositories in the folder (default: the caller's), worktrees, branches, the
  newest commits of `ref` and of the default branch (30 each by default, at
  most 100), the planner models and the default model. Same data as
  `GET options`.
- `release_testing_start({mode, base, target, folder_id?, repo_path?, worktree_path?, model?})`:
  starts a run; the folder defaults to the caller's. A wrong repository, ref or
  model is refused with the valid choices.

Read:

- `release_testing_list({status?, limit?})`: runs, newest first, with verdict
  and counts.
- `release_testing_status({id})`: compact, for polling: status, phase, live
  line, verdict text and reasons, counts, symbols traced / total, route ids by
  status, planner session, `run_error`, `updated_at`.
- `release_testing_routes({id, status?, entry_kind?, limit?, offset?})`: every
  route (at most 300 per call): status, proof states, hop and changed-hop
  counts, test count, issue summary.
- `release_testing_route({id, route_id})`: one route in full: hops, tests
  (command, evidence, commit, `finished_at`), issue, card and which planner
  action applies.
- `release_testing_paths({id, route_id?, limit?, offset?})`: the Paths tab:
  ordered hops `{name, file, line, changed}` per route (50 routes per call by
  default).
- `release_testing_results({id, state?, route_id?, limit?, offset?, evidence_limit?})`:
  every test across the run plus the issues; evidence and issue detail cut at
  2,000 characters by default (`evidence_limit` up to 4,000), 50 tests per call
  by default.
- `release_testing_symbols({id, state?, limit?, offset?})`: changed symbols
  with state, side, routes and acceptance; `state: no_route` lists the traced
  symbols no route reaches (`needs_acceptance` marks those blocking Ready).
- `release_testing_activity({id, limit?})`: newest activity lines (30 by
  default, at most 200).
- `release_testing_get({id})`: the whole run as `GET run` returns it (20
  activity lines).

Manage (refused to every Release Testing planner session, so runs never
recurse and a planner never manages runs):

- `release_testing_cancel({id})`: stops the planner, marks the run cancelled.
- `release_testing_delete({id})`: the page's Delete; a live run is refused
  (cancel first). The planner session's transcript stays.
- `release_testing_message({id, text})`: text to the planner (4,000
  characters at most), signed with the calling session.
- `release_testing_request_test({id, route_id})` and
  `release_testing_retest({id, route_id})`: the exact messages and refusals of
  the page's "Ask planner for a test" and "Retest".
- `release_testing_accept_symbol({id, symbol_id, reason})`: the page's Accept.
- `release_testing_issue_card({id, route_id, project_id})`: the page's Create
  card; `release_testing_projects()` lists the projects.
  (for example that it waits for you to approve a command).
- `release_testing_set_symbols({base_sha, target_sha, symbols[]})`: the changed
  symbols, recorded as queued (`S1`, `S2`, …).
- `release_testing_trace({symbol_id, state, routes?})`: `tracing` before a
  symbol (required), then `done` with its routes (deduplicated on `key`); an
  empty list means no route reaches it.
- `release_testing_plan_test({route_id, kind, name, proofs[], command?})` →
  test id (`R1.T1`).
- `release_testing_test_result({test_id, state, commit?, evidence?, issue?})`:
  `running`, `passed` (needs evidence) or `failed` (needs an issue summary);
  both need `commit` equal to the run's target sha.
- `release_testing_finish({summary})`: the run becomes idle; the verdict does
  not change.

## Watchdog

`session.agent.ended` fires when a planner's turn ends. The plugin keeps a
progress counter: if a live run's turn made no accepted tool call, it sends one
nudge; after a second silent turn the run fails with an explicit error. Any
accepted call resets the count. A live run whose planner session was deleted is
marked failed on the next `GET state` or `GET run`.

## Command Approvals

The planner runs git and tests through Peckboard's `run_command`. Unless the
host-wide permission bypass is on, each new program needs your approval in the
planner session (Approve once / Approve always / Deny). The planner reports the
wait through `release_testing_phase`, so the page's live line says which command
waits; open the planner session to answer.

## Capabilities

| Capability             | Why                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`                | Runs, symbols, routes, activity, session index, issue cards                                                                                                                                                                                                                                                                                           |
| `projects`             | Folder list (New Run form) and project list (issue-card picker)                                                                                                                                                                                                                                                                                       |
| `models`               | Model dropdown on the New Run form                                                                                                                                                                                                                                                                                                                    |
| `exec` (`git`, `find`) | Read-only `git -C <repository>` for the form and the start checks; `find` walks the folder (3 levels, no hidden, `node_modules`, `target`) for nested repositories (falls back to `git rev-parse` without it)                                                                                                                                         |
| `exec-folders`         | The page is global: the repository is not the caller's folder, so every program runs in the Peckboard folder picked in the form (`folder_id`); core makes that folder the working directory and lets the program read it, not write it. Any folder works, inside or outside the home directory; without this capability the form shows core's refusal |
| `sessions-orchestrate` | Create the planner session in the chosen folder, send the kickoff, nudges and messages, cancel, check it still exists                                                                                                                                                                                                                                 |
| `sessions-read`        | Only the `session.agent.ended` hook's payload (the planner watchdog): `hooks_only`, so the plugin imports none of its functions                                                                                                                                                                                                                       |
| `cards`                | A card from a route's issue (`create_card` only)                                                                                                                                                                                                                                                                                                      |
| `user-authority`       | The authed page routes                                                                                                                                                                                                                                                                                                                                |

Programs run in Peckboard's plugin sandbox: cleared environment, `HOME` a
private temp directory, no network, writes only to a private temp directory.
The plugin's own code reads no files (it imports no path function). Calls may
run up to 120 s (`deadline_secs`): `git` has 60 s, the walk 30 s.

## Try It on a Scratch Peckboard

## Smoke Test

The end-to-end check is the Peckboard plugin smoke scenario
`scripts/plugin-smoke/release-testing.json` in the Peckboard repository (a
scratch server, a real git repository, a `mock:mcp` planner, the watchdog,
an issue card and denied calls). `scripts/scratch-peckboard.mjs` and
`scripts/mcp-smoke.mjs` were written for the 0.x (Extism) plugin and the old
approval flow; they are kept for reference.

## Release

Bump `version` in `manifest.json` and `package.json`, commit, and push a
matching tag (`v1.0.0`). `.github/workflows/release.yml` calls the SDK's
reusable `build-plugin.yml`, which tests, builds and attaches
`release-testing.wasm` to the GitHub release.
