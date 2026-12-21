# Contributing

Thanks for looking at Pawl. Small, focused pull requests are the easiest to review.

## Before you open a pull request

```
npm install
npm run lint
npm test
npm run dry-run
```

All four must pass. CI runs the same checks and a SonarQube Cloud analysis on every pull request, and the quality gate must stay green.

## How changes land

* Work on a branch and open a pull request into `main`.
* Start the commit subject with `ADD:`, `UPD:`, `FIX:` or `DEL:`.
* A new module in `src/` comes with tests in `test/`. Coverage is met with real tests, never with exclusions.
* Config and outside data are checked with Zod.
* New dependencies and paid services need a word first. Open an issue.

## What stays as it is

* The night folders in `runs/` are written by the crew. Please do not edit, tidy or delete them.
* The tool firewall stays default deny.
* No keys or tokens in code, logs, receipts or pull request text.
