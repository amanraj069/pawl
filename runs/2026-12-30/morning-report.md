# Pawl morning report 2026-12-30: 1 fix verified, 5 refused

**Night 2026-12-30: 1 violation of 1 rule fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 1 fix wait for you.**

The crew cleared 1 violation while you slept and turned down 5 batches it could not stand behind. The bill is $0.67, which is $0.67 a fix. Nothing is merged yet. That part is yours.

**Needs you:** Review 1 fix, about 1 minute. Merge the ones you accept and close the rest.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S2245-01 for `typescript:S2245`: target app PR #129, 1 lines added and 1 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-30/receipts/S2245-01.json) <!-- pawl-fix: typescript:S2245:3a437d8dd17b -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **1**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.67 per verified fix**, $0.67 in total.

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
* `typescript:S2245` moved from nothing to probation because a new rule starts on probation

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
* `typescript:S2245` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S2245`: average trajectory score 1 over 1 run
* `typescript:S6757`: average trajectory score 1 over 1 run
* `typescript:S7773`: average trajectory score 1 over 3 runs
* `typescript:S9379`: average trajectory score 1 over 1 run

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-29T21:51:21.310Z
* 0 crashes, 0 resumes
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2026-12-30T00:30:00.015Z, because no batch was left in the queue at 2026-12-30T00:26:45.642Z, then the window closed
* 2h 39m unattended, 14 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-30/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-30 -->
