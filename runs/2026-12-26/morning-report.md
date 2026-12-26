# Pawl morning report 2026-12-26: 4 fixes verified, 4 refused

**Night 2026-12-26: 18 violations of 2 rules fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 4 fixes wait for you.**

The crew cleared 18 violations while you slept and turned down 4 batches it could not stand behind. The heaviest lift was S8786-01 at 39 changed lines. The lightest was S2871-02 at 2. The bill is $1.18, which is $0.30 a fix. Nothing is merged yet. That part is yours.

**Needs you:** Review 4 fixes, about 4 minutes. Merge the ones you accept and close the rest.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S2871-02 for `typescript:S2871`: target app PR #120, 1 lines added and 1 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-26/receipts/S2871-02.json) <!-- pawl-fix: typescript:S2871:d3364bff2aae -->
* [ ] Accept S8786-01 for `typescript:S8786`: target app PR #121, 26 lines added and 13 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-26/receipts/S8786-01.json) <!-- pawl-fix: typescript:S8786:6b9cc87da5dc -->
* [ ] Accept S8786-02 for `typescript:S8786`: target app PR #122, 19 lines added and 5 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-26/receipts/S8786-02.json) <!-- pawl-fix: typescript:S8786:398741dbfd7a -->
* [ ] Accept S8786-03 for `typescript:S8786`: target app PR #123, 2 lines added and 2 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-26/receipts/S8786-03.json) <!-- pawl-fix: typescript:S8786:b097960fa9de -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **18**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.30 per verified fix**, $1.18 in total.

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

* `typescript:S9379` moved from nothing to probation because a new rule starts on probation
* `typescript:S2871` moved from nothing to probation because a new rule starts on probation
* `typescript:S8786` moved from nothing to probation because a new rule starts on probation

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
* `typescript:S2871` is probation
* `typescript:S8786` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S2871`: average trajectory score 1 over 1 run
* `typescript:S7773`: average trajectory score 1 over 3 runs
* `typescript:S8786`: average trajectory score 1 over 3 runs
* `typescript:S9379`: average trajectory score 1 over 1 run

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-25T20:34:20.218Z
* 0 crashes, 0 resumes
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2026-12-26T00:30:00.025Z, because no batch was left in the queue at 2026-12-26T00:05:27.094Z, then the window closed
* 3h 56m unattended, 16 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-26/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-26 -->
