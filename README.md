# Release Testing

A Peckboard plugin that answers one question: is this commit safe to send to production?

You pick a repository, a worktree and two commits. A planner session finds every code route the change touches, plans and runs a test for each, and the page shows the result live:

| Color | Meaning |
| --- | --- |
| Red | No test yet |
| Orange | Test planned or running |
| Green | Proven by a passing test |
| Blue | A test found an issue |

Icons on each route show what a test proved: DB, code, gRPC, HTTP, browser, manual.

## Status

Steps 1 to 5 of [docs/PLAN.md](docs/PLAN.md): the plugin installs, adds a "Release Testing" sidebar entry, stores runs, and a run's planner session drives it through six tools (`release_testing_phase`, `release_testing_set_symbols`, `release_testing_trace`, `release_testing_plan_test`, `release_testing_test_result`, `release_testing_finish`) while the plugin derives every route status and the verdict (`src/status.ts`). `GET options` lists the folder's repositories, worktrees, branches and commits (`src/git.ts`); `POST start` creates the run and its planner session with the prompt and contract in `src/prompt.ts`; cancel, delete, message, the watchdog and the any-session tools (`release_testing_start`, `_list`, `_get`, `_cancel`) are in `src/runs.ts`. `GET state` and `GET run?id=` serve the data. The page (`page/`) shows the runs list, the New Run form and the live run view: changed symbols, routes with their proof icons and status, the side panel, the verdict and the activity feed, updated on every store write (with a 5-second poll while a run is live).

The owner can act on a run (step 5, `src/actions.ts` and `page/view.js`): a Paths tab draws each route from entry point to data; a Follow switch keeps the side panel on the route the planner changed last; "Ask planner for a test" and "Retest" message the planner; "Accept" records a reason for a changed symbol with no route (`POST ack-symbol`); "Create card" files a Peckboard card from a route's issue in a project picked from a searchable list (`GET projects`, `POST issue-card`); the run header has Run again, Cancel and Delete. The designs are in `design/` (open the HTML files in a browser).

## Build and Test

Needs Node 20+ and `extism-js` on `PATH`.

```bash
npm install
npm test      # vitest, including the check that every hostCall is declared in src/index.d.ts
./build.sh    # writes dist/plugin.wasm
```

## Try It on a Scratch Peckboard

From the Peckboard checkout root, with a built `target/verify/peckboard` (or `RT_BIN=<binary>`):

```bash
node peck-plugins/release-testing/scripts/scratch-peckboard.mjs
```

The script copies `dist/plugin.wasm` to `<data_dir>/plugins/release-testing.wasm` before boot, starts the server on a random port with a fresh data dir and HOME and `PECKBOARD_NO_RESUME=1`, logs in, completes setup, approves the plugin and registers a sample git repository as a folder. Connection details land in `tmp-rt-scratch/info.json` (set `RT_SCRATCH_DIR` to use another control directory, so two workers can run scratch servers at once). Create `tmp-rt-scratch/stop` to stop that server and delete its data; then remove `tmp-rt-scratch/`.

## Release

Bump `version` in `package.json`, commit, and push a matching tag (`v0.1.0`). `.github/workflows/release.yml` tests, builds and attaches `release-testing.wasm` to the GitHub release and prints its sha256 for the registry entry in `PeckBoard/plugins`.
