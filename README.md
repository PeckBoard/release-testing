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

Not built yet. The build plan is in [docs/PLAN.md](docs/PLAN.md) and the designs are in `design/` (open the HTML files in a browser).
