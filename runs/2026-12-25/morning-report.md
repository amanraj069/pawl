# Pawl morning report 2026-12-25: 4 fixes verified, 4 refused

**Night 2026-12-25: 29 violations of 3 rules fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 4 fixes wait for you.**

The crew cleared 29 violations while you slept and turned down 4 batches it could not stand behind. The heaviest lift was S6324-01 at 32 changed lines. The lightest was S9379-03 at 3. The bill is $0.90, which is $0.22 a fix. Nothing is merged yet. That part is yours.

**Needs you:** Review 4 fixes, about 4 minutes. Merge the ones you accept and close the rest.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S2871-01 for `typescript:S2871`: target app PR #119, 4 lines added and 4 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-25/receipts/S2871-01.json) <!-- pawl-fix: typescript:S2871:b152e78e576e -->
* [ ] Accept S6324-01 for `typescript:S6324`: target app PR #116, 16 lines added and 16 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-25/receipts/S6324-01.json) <!-- pawl-fix: typescript:S6324:d8f20fb17d55 -->
* [ ] Accept S9379-02 for `typescript:S9379`: target app PR #117, 0 lines added and 5 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-25/receipts/S9379-02.json) <!-- pawl-fix: typescript:S9379:adcf6f605dd7 -->
* [ ] Accept S9379-03 for `typescript:S9379`: target app PR #118, 0 lines added and 3 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-25/receipts/S9379-03.json) <!-- pawl-fix: typescript:S9379:979edb24ba8f -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **29**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.22 per verified fix**, $0.90 in total.

## What went wrong

* 3 batches refused: Tirion finished without changing any file (S7773-01, S7773-02, S7773-03)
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

* `typescript:S6324` moved from nothing to probation because a new rule starts on probation
* `typescript:S9379` moved from nothing to probation because a new rule starts on probation
* `typescript:S2871` moved from nothing to probation because a new rule starts on probation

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
* `typescript:S6324` is probation
* `typescript:S9379` is probation
* `typescript:S2871` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S2871`: average trajectory score 1 over 1 run
* `typescript:S6324`: average trajectory score 1 over 1 run
* `typescript:S7773`: average trajectory score 1 over 3 runs
* `typescript:S9379`: average trajectory score 1 over 3 runs

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-24T20:40:09.366Z
* 0 crashes, 0 resumes
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2026-12-25T00:30:00.035Z, because no batch was left in the queue at 2026-12-25T00:06:23.254Z, then the window closed
* 3h 50m unattended, 16 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-25/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-25 -->
