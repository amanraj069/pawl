# Pawl morning report 2026-12-23: 9 fixes verified, 1 refused

**Night 2026-12-23: 55 violations of 4 rules fixed, pending your merge, 1 rule ready to switch on, 1 demoted, 9 fixes wait for you.**

The crew cleared 55 violations while you slept and turned down 1 batch it could not stand behind. The heaviest lift was S3358-03 at 191 changed lines. The lightest was S4624-01 at 5. Halfway through it moved to a fresh machine and carried on from its own notes. The bill is $2.06, which is $0.23 a fix. 1 rule has nothing left to fix. Say the word and it stays that way.

**Needs you:** Merge target app PR #100 to switch S1854 on for good. Then review 9 fixes, about 15 minutes.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S3358-02 for `typescript:S3358`: target app PR #91, 33 lines added and 21 removed, about 2 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3358-02.json) <!-- pawl-fix: typescript:S3358:b40c358c2620 -->
* [ ] Accept S3358-03 for `typescript:S3358`: target app PR #92, 106 lines added and 85 removed, about 6 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3358-03.json) <!-- pawl-fix: typescript:S3358:a505227a3523 -->
* [ ] Accept S3358-05 for `typescript:S3358`: target app PR #93, 20 lines added and 19 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3358-05.json) <!-- pawl-fix: typescript:S3358:572b6298a0ce -->
* [ ] Accept S3358-06 for `typescript:S3358`: target app PR #94, 13 lines added and 13 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3358-06.json) <!-- pawl-fix: typescript:S3358:20a5a0d5c354 -->
* [ ] Accept S3358-07 for `typescript:S3358`: target app PR #95, 20 lines added and 12 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3358-07.json) <!-- pawl-fix: typescript:S3358:5620eea01ce0 -->
* [ ] Accept S3358-08 for `typescript:S3358`: target app PR #96, 17 lines added and 14 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3358-08.json) <!-- pawl-fix: typescript:S3358:916a115e5e99 -->
* [ ] Accept S3735-01 for `typescript:S3735`: target app PR #97, 10 lines added and 3 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S3735-01.json) <!-- pawl-fix: typescript:S3735:d88871935371 -->
* [ ] Accept S4624-01 for `typescript:S4624`: target app PR #98, 3 lines added and 2 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S4624-01.json) <!-- pawl-fix: typescript:S4624:ab830fa79e27 -->
* [ ] Accept S7773-01 for `typescript:S7773`: target app PR #99, 5 lines added and 5 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/receipts/S7773-01.json) <!-- pawl-fix: typescript:S7773:87d71465e57a -->

* Switch on `typescript:S1854`: merge target app PR #100 to turn `sonarjs/no-dead-store` on as an error. Main has no open violation, ESLint passes with it on, reverting a merged fix makes ESLint fail, and 277 of 278 tests passed on main.

## Three numbers

1. Violations removed tonight: **55**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **1** demoted.
3. Cost: **$0.23 per verified fix**, $2.06 in total.

## What went wrong

* S9383-01 refused: trajectory: score 0.75 is below 0.8

<details>
<summary>Trust</summary>

## Trust

* `typescript:S3358`: 15 of 15 accepted, 0 reverts
* `typescript:S4624`: 4 of 4 accepted, 0 reverts
* `typescript:S1854`: 1 of 1 accepted, 0 reverts
* `typescript:S4043`: 1 of 1 accepted, 0 reverts
* `typescript:S3735`: 1 of 1 accepted, 0 reverts
* `typescript:S5843`: 1 of 1 accepted, 0 reverts
* `typescript:S4634`: 1 of 1 accepted, 0 reverts
* `typescript:S4144`: 1 of 1 accepted, 0 reverts
* `typescript:S9383`: 4 of 4 accepted, 0 reverts

* `typescript:S9383` moved from promoted to demoted because a check failed on a promoted rule: trajectory: score 0.75 is below 0.8

* `typescript:S3358` is promoted
* `typescript:S4624` is promoted
* `typescript:S1854` is probation
* `typescript:S4043` is probation
* `typescript:S3735` is probation
* `typescript:S5843` is probation
* `typescript:S4634` is probation
* `typescript:S4144` is probation
* `typescript:S3776` is probation
* `typescript:S9383` is demoted
* `typescript:S7773` is probation
* `typescript:S6848` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S3358`: average trajectory score 0.99 over 6 runs
* `typescript:S3735`: average trajectory score 1 over 1 run
* `typescript:S4624`: average trajectory score 1 over 1 run
* `typescript:S7773`: average trajectory score 1 over 1 run
* `typescript:S9383`: average trajectory score 0.75 over 1 run

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-22T17:30:00.035Z
* 0 crashes, 1 resume
* Handed over to a fresh start at 2026-12-22T22:01:13.010Z, as planned, and went on from the saved state
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2026-12-23T00:30:00.007Z, because no batch was left in the queue at 2026-12-23T00:10:44.242Z, then the window closed
* 7h 0m unattended, 16 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-23 -->
