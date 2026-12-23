# Pawl morning report 2026-12-23-trial-noon: 3 fixes verified, 3 refused

**Trial 2026-12-23 noon: 31 violations of 1 rule fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 3 fixes wait for you.**

The crew cleared 31 violations while you slept and turned down 3 batches it could not stand behind. The heaviest lift was S6848-03 at 87 changed lines. The lightest was S6848-02 at 17. It was started again 1 time and went on from its last saved step. The bill is $1.37, which is $0.46 a fix. Nothing is merged yet. That part is yours.

**Needs you:** Review 3 fixes, about 5 minutes. Merge the ones you accept and close the rest.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S6848-01 for `typescript:S6848`: target app PR #106, 23 lines added and 2 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-noon/receipts/S6848-01.json) <!-- pawl-fix: typescript:S6848:9f927ca183d1 -->
* [ ] Accept S6848-02 for `typescript:S6848`: target app PR #107, 17 lines added and 0 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-noon/receipts/S6848-02.json) <!-- pawl-fix: typescript:S6848:a1707beaa664 -->
* [ ] Accept S6848-03 for `typescript:S6848`: target app PR #108, 86 lines added and 1 removed, about 3 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-noon/receipts/S6848-03.json) <!-- pawl-fix: typescript:S6848:2e7e0add8497 -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **31**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.46 per verified fix**, $1.37 in total.

## What went wrong

* 3 batches refused: Tirion finished without changing any file (S7773-01, S7773-02, S7773-03)
* The crew stopped with an error: Cannot fail: lease lease-c1ea4010-b4c2-4eca-875f-27e8c4f9c026 is stale (superseded or already settled).
* The crew was started again 1 time and went on from its last saved step

<details>
<summary>Trust</summary>

## Trust

* `typescript:S3358`: 20 of 20 accepted, 0 reverts
* `typescript:S4624`: 5 of 5 accepted, 0 reverts
* `typescript:S1854`: 1 of 1 accepted, 0 reverts
* `typescript:S4043`: 1 of 1 accepted, 0 reverts
* `typescript:S3735`: 2 of 2 accepted, 0 reverts
* `typescript:S5843`: 1 of 1 accepted, 0 reverts
* `typescript:S4634`: 1 of 1 accepted, 0 reverts
* `typescript:S4144`: 1 of 1 accepted, 0 reverts
* `typescript:S9383`: 4 of 4 accepted, 0 reverts
* `typescript:S7773`: 1 of 1 accepted, 0 reverts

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
* `typescript:S6848`: average trajectory score 1 over 3 runs
* `typescript:S7773`: average trajectory score 1 over 3 runs

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-23T05:06:12.127Z
* 1 crash, 1 resume
* Ended 2026-12-23T05:34:32.163Z, because the window closed
* 0h 28m unattended, 1 batch
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-noon/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-23-trial-noon -->
