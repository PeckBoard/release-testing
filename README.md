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

Steps 1 and 2 of [docs/PLAN.md](docs/PLAN.md): the plugin installs, adds a "Release Testing" sidebar entry, stores runs, and a run's planner session drives it through six tools (`release_testing_phase`, `release_testing_set_symbols`, `release_testing_trace`, `release_testing_plan_test`, `release_testing_test_result`, `release_testing_finish`) while the plugin derives every route status and the verdict (`src/status.ts`). `GET state` and `GET run?id=` serve the data; starting runs from the page and the run view come in later steps. The designs are in `design/` (open the HTML files in a browser).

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

The script copies `dist/plugin.wasm` to `<data_dir>/plugins/release-testing.wasm` before boot, starts the server on a random port with a fresh data dir and HOME and `PECKBOARD_NO_RESUME=1`, logs in, completes setup, approves the plugin and registers a sample git repository as a folder. Connection details land in `tmp-rt-scratch/info.json`. Create `tmp-rt-scratch/stop` to stop that server and delete its data; then remove `tmp-rt-scratch/`.

## Release

Bump `version` in `package.json`, commit, and push a matching tag (`v0.1.0`). `.github/workflows/release.yml` tests, builds and attaches `release-testing.wasm` to the GitHub release and prints its sha256 for the registry entry in `PeckBoard/plugins`.
