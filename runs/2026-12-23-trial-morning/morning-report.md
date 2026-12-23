# Pawl morning report 2026-12-23-trial-morning: 5 fixes verified, 1 refused

**Trial 2026-12-23 morning: 24 violations of 3 rules fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 5 fixes wait for you.**

The crew cleared 24 violations while you slept and turned down 1 batch it could not stand behind. The heaviest lift was S3358-04 at 45 changed lines. The lightest was S4624-01 at 3. Halfway through it moved to a fresh machine and carried on from its own notes. The bill is $0.77, which is $0.15 a fix. Nothing is merged yet. That part is yours.

**Needs you:** Review 5 fixes, about 6 minutes. Merge the ones you accept and close the rest.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S3358-04 for `typescript:S3358`: target app PR #101, 29 lines added and 16 removed, about 2 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-morning/receipts/S3358-04.json) <!-- pawl-fix: typescript:S3358:e3d41edb4726 -->
* [ ] Accept S3358-05 for `typescript:S3358`: target app PR #102, 10 lines added and 2 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-morning/receipts/S3358-05.json) <!-- pawl-fix: typescript:S3358:847f79ee2696 -->
* [ ] Accept S4624-01 for `typescript:S4624`: target app PR #103, 2 lines added and 1 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-morning/receipts/S4624-01.json) <!-- pawl-fix: typescript:S4624:5af5e1dad974 -->
* [ ] Accept S7773-02 for `typescript:S7773`: target app PR #104, 9 lines added and 9 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-morning/receipts/S7773-02.json) <!-- pawl-fix: typescript:S7773:1d3d4f1ef757 -->
* [ ] Accept S7773-03 for `typescript:S7773`: target app PR #105, 3 lines added and 3 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-morning/receipts/S7773-03.json) <!-- pawl-fix: typescript:S7773:31fd4e781641 -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **24**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.15 per verified fix**, $0.77 in total.

## What went wrong

* S7773-01 refused: Tirion finished without changing any file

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
* `typescript:S3358`: average trajectory score 1 over 2 runs
* `typescript:S4624`: average trajectory score 1 over 1 run
* `typescript:S7773`: average trajectory score 1 over 3 runs

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-23T02:38:45.886Z
* 0 crashes, 1 resume
* Handed over to a fresh start at 2026-12-23T02:56:13.771Z, as planned, and went on from the saved state
* Ended 2026-12-23T03:09:20.791Z, because the window closed
* 0h 31m unattended, 12 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-23-trial-morning/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-23-trial-morning -->
