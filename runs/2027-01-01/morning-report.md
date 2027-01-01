# Pawl morning report 2027-01-01: 0 fixes verified, 5 refused

**Night 2027-01-01: no fix verified, no rule ready to switch on yet, 0 demoted, nothing needs you.**

A humbling shift. The crew tried 5 batches, could not prove a single one and so shipped nothing. The reasons are below.

**Needs you:** Nothing to review. Read what went wrong.

## Decide

Nothing to review tonight.

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **0**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **no verified fix**, $0.55 in total.

## What went wrong

* 4 batches refused: Tirion finished without changing any file (S6757-01, S7773-01, S7773-02 and 1 more)
* S9379-01 refused: tests: 1 test passed before the fix and fail after it: academia.spec.ts › a semester with no courses offers to add one

<details>
<summary>Trust</summary>

## Trust

* `typescript:S3358`: 22 of 22 accepted, 0 reverts
* `typescript:S4624`: 6 of 6 accepted, 0 reverts
* `typescript:S1854`: 1 of 1 accepted, 0 reverts
* `typescript:S4043`: 1 of 1 accepted, 0 reverts
* `typescript:S3735`: 2 of 2 accepted, 0 reverts
* `typescript:S5843`: 1 of 1 accepted, 0 reverts
* `typescript:S4634`: 1 of 1 accepted, 0 reverts
* `typescript:S4144`: 1 of 1 accepted, 0 reverts
* `typescript:S9383`: 4 of 4 accepted, 0 reverts
* `typescript:S7773`: 3 of 3 accepted, 0 reverts

* `typescript:S9379` moved from nothing to probation because a new rule starts on probation
* `typescript:S6757` moved from nothing to probation because a new rule starts on probation

* `typescript:S3358` is promoted
* `typescript:S4624` is promoted
* `typescript:S1854` is enforced
* `typescript:S4043` is probation
* `typescript:S3735` is probation
* `typescript:S5843` is probation
* `typescript:S4634` is probation
* `typescript:S4144` is probation
* `typescript:S3776` is probation
* `typescript:S9383` is demoted
* `typescript:S7773` is promoted
* `typescript:S6848` is probation
* `typescript:S9379` is probation
* `typescript:S6757` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S6757`: average trajectory score 1 over 1 run
* `typescript:S7773`: average trajectory score 1 over 3 runs
* `typescript:S9379`: average trajectory score 1 over 1 run

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-31T22:12:32.727Z
* 0 crashes, 0 resumes
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2027-01-01T00:30:00.046Z, because no batch was left in the queue at 2026-12-31T23:55:11.954Z, then the window closed
* 2h 17m unattended, 13 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2027-01-01/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2027-01-01 -->
