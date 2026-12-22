# Pawl morning report 2026-12-22: 0 fixes verified, 2 refused

**Night 2026-12-22: no fix verified, no rule ready to switch on yet, 0 demoted, nothing needs you.**

A humbling shift. The crew tried 2 batches, could not prove a single one and so shipped nothing. The reasons are below.

## Decide

Nothing to review tonight.

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **0**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **no verified fix**, $2.24 in total.

## What went wrong

* Refused S3776-01 for `typescript:S3776`: scope: changes 229 lines, over the cap of 200
* Refused S3776-02 for `typescript:S3776`: scope: changes 1225 lines, over the cap of 200
* Limit hit. Budget: Budget limit hit for rule typescript:S3776: Projected run cost $2.2357 would exceed budget $2.0000 (spent $0.7460 + estimated $1.4897).
* The activation step failed and the night went on without it: Playwright did not produce a report: ENOENT: no such file or directory, open '/tmp/pawl-playwright-jUoft0/report.json'

<details>
<summary>Trust</summary>

## Trust

* `typescript:S3358`: 14 of 14 accepted, 0 reverts
* `typescript:S4624`: 4 of 4 accepted, 0 reverts
* `typescript:S1854`: 1 of 1 accepted, 0 reverts
* `typescript:S4043`: 1 of 1 accepted, 0 reverts
* `typescript:S3735`: 1 of 1 accepted, 0 reverts
* `typescript:S5843`: 1 of 1 accepted, 0 reverts
* `typescript:S4634`: 1 of 1 accepted, 0 reverts
* `typescript:S4144`: 1 of 1 accepted, 0 reverts

* `typescript:S9383` moved from nothing to probation because a new rule starts on probation

* `typescript:S3358` is probation
* `typescript:S4624` is probation
* `typescript:S1854` is probation
* `typescript:S4043` is probation
* `typescript:S3735` is probation
* `typescript:S5843` is probation
* `typescript:S4634` is probation
* `typescript:S4144` is probation
* `typescript:S3776` is probation
* `typescript:S9383` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S3776`: average trajectory score 1 over 2 runs

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-21T23:30:37.415Z
* 0 crashes, 0 resumes
* Ended 2026-12-22T00:30:27.155Z, because the window closed
* 1h 0m unattended, 9 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-22 -->
