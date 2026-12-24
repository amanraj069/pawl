# Pawl morning report 2026-12-24: 5 fixes verified, 3 refused

**Night 2026-12-24: 38 violations of 2 rules fixed, pending your merge, 1 rule ready to switch on, 0 demoted, 5 fixes wait for you.**

The crew cleared 38 violations while you slept and turned down 3 batches it could not stand behind. The heaviest lift was S6853-01 at 110 changed lines. The lightest was S6848-06 at 2. The bill is $1.46, which is $0.29 a fix. 1 rule has nothing left to fix. Say the word and it stays that way.

**Needs you:** Merge target app PR #115 to switch S4624 on for good. Then review 5 fixes, about 8 minutes.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S6848-04 for `typescript:S6848`: target app PR #110, 22 lines added and 7 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-24/receipts/S6848-04.json) <!-- pawl-fix: typescript:S6848:d3cd1664d205 -->
* [ ] Accept S6848-05 for `typescript:S6848`: target app PR #111, 12 lines added and 0 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-24/receipts/S6848-05.json) <!-- pawl-fix: typescript:S6848:b4706d3f7c4e -->
* [ ] Accept S6848-06 for `typescript:S6848`: target app PR #112, 2 lines added and 0 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-24/receipts/S6848-06.json) <!-- pawl-fix: typescript:S6848:5a10e0e8dbeb -->
* [ ] Accept S6853-01 for `typescript:S6853`: target app PR #113, 81 lines added and 29 removed, about 4 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-24/receipts/S6853-01.json) <!-- pawl-fix: typescript:S6853:8368603e6bc7 -->
* [ ] Accept S6853-02 for `typescript:S6853`: target app PR #114, 18 lines added and 8 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-24/receipts/S6853-02.json) <!-- pawl-fix: typescript:S6853:16eecba1135e -->

* Switch on `typescript:S4624`: merge target app PR #115 to turn `sonarjs/no-nested-template-literals` on as an error. Main has no open violation, ESLint passes with it on, reverting a merged fix makes ESLint fail, and 327 of 328 tests passed on main.

## Three numbers

1. Violations removed tonight: **38**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.29 per verified fix**, $1.46 in total.

## What went wrong

* 3 batches refused: Tirion finished without changing any file (S7773-01, S7773-02, S7773-03)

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

* `typescript:S6853` moved from nothing to probation because a new rule starts on probation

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
* `typescript:S6853` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S6848`: average trajectory score 1 over 3 runs
* `typescript:S6853`: average trajectory score 1 over 2 runs
* `typescript:S7773`: average trajectory score 1 over 3 runs

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-23T20:40:55.194Z
* 0 crashes, 0 resumes
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2026-12-24T00:30:00.006Z, because no batch was left in the queue at 2026-12-24T00:05:53.443Z, then the window closed
* 3h 49m unattended, 16 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-24/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-24 -->
