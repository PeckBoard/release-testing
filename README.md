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

| Color | Status | Meaning |
| --- | --- | --- |
| Red | No test | No test planned yet |
| Orange | Test planned / running | A test is planned or running (spinner) |
| Green | Proven | At least one test, and all passed with evidence |
| Blue | Issue found | A test failed; the route carries the issue |

Icons on each route show what its tests proved: DB, code, gRPC, HTTP, browser,
manual. The plugin derives every status from the planner's reports; the
planner never sets one. The headline reads **Ready: all N routes found are
proven** only when mapping is finished, every route is proven and every changed
symbol without a route has been accepted by you with a reason. Otherwise it
reads **Not ready** with the reasons.

## Build

```bash
npm install
./build.sh    # esbuild + extism-js → dist/plugin.wasm
npm test      # bundle + vitest
```

Needs Node 20+ and `extism-js` on `PATH`. `esbuild.js` bundles `page/main.js`
into `src/generated/pageBundle.ts` (not committed) and then the plugin into
`dist/index.js`.

## Layout

| File | Role |
| --- | --- |
| `src/manifest.ts` | Identity, hooks, permissions, sidebar entry, routes, tool schemas |
| `src/http.ts` | Page shell and the authed `/api/plugin-ui/release-testing/*` routes |
| `src/state.ts` | `GET state` and `GET run` |
| `src/git.ts` | `GET options`: repositories, worktrees, branches, commits (read-only git) |
| `src/runs.ts` | Start, cancel, delete, message, watchdog, any-session tools |
| `src/tools.ts` | The six planner tools and their validation |
| `src/actions.ts` | Accept a symbol, create a card from an issue, project list |
| `src/status.ts` | Status rules: route status, proof icons, counts, verdict (pure) |
| `src/store.ts` | Document layout, size checks, write and delete order |
| `src/prompt.ts` | Planner prompt, fixed contract, kickoff and nudge messages |
| `src/types.ts` | Data model, enums and size limits |
| `src/host.ts` | Host-function FFI (keep in sync with `src/index.d.ts`) |
| `page/` | The page: runs list, New Run form, live run view (bundled into the wasm) |
| `docs/PLAN.md` | Build plan and contracts (source of truth) |
| `design/` | Approved designs; open the HTML files in a browser |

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

### Reporting Back (Planner Session Only)

Each tool resolves the run from the **calling session's id** (the
`session_index` collection), so only a run's own planner can write to it.

- `release_testing_phase({phase, note?, abort_reason?})`: `diff`, `trace` or
  `test`. Moving to `test` ends mapping and is refused while a symbol is still
  queued or tracing. A note in the current phase only updates the live line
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

## Permissions

`provide_mcp_tools`, `data_store`, `models_read`, `process_exec`,
`session_orchestrate`, `user_authority`, `contribute_sidebar`.

`process_exec` runs read-only `git -C <repository>` for the New Run form.
`session_orchestrate` creates the planner session in the chosen folder and
sends the kickoff, nudges and cancel from the global page, where no caller
session exists. `peckboard_create_card` and `peckboard_list_projects` need no
permission.

## Try It on a Scratch Peckboard

From the Peckboard checkout root, with a built `target/verify/peckboard` (or
`RT_BIN=<binary>`):

```bash
node peck-plugins/release-testing/scripts/scratch-peckboard.mjs
```

The script copies `dist/plugin.wasm` to `<data_dir>/plugins/release-testing.wasm`
before boot, starts the server on a random port with a fresh data dir and HOME
and `PECKBOARD_NO_RESUME=1`, logs in, completes setup, approves the plugin and
registers a sample git repository as a folder. Connection details land in
`tmp-rt-scratch/info.json` (set `RT_SCRATCH_DIR` for another control
directory). Create `tmp-rt-scratch/stop` to stop that server and delete its
data; then remove `tmp-rt-scratch/`. A scratch instance has no Claude account,
so use it with mock models.

## Release

Bump `version` in `package.json`, commit, and push a matching tag (`v0.1.0`).
`.github/workflows/release.yml` tests, builds and attaches
`release-testing.wasm` to the GitHub release and prints its sha256 for the
registry entry in `PeckBoard/plugins`.
