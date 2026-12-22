# Pawl morning report 2026-12-22-trial-day: 5 fixes verified, 8 refused

**Trial 2026-12-22 day: 33 violations of 2 rules fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 5 fixes wait for you.**

The crew cleared 33 violations while you slept and turned down 8 batches it could not stand behind. The heaviest lift was S3358-04 at 146 changed lines. The lightest was S9383-05 at 6. Halfway through it moved to a fresh machine and carried on from its own notes. The bill is $3.22, which is $0.64 a fix. Nothing is merged yet. That part is yours.

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S3358-04 for `typescript:S3358`: target app PR #82, 79 lines added and 67 removed, about 5 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22-trial-day/receipts/S3358-04.json) <!-- pawl-fix: typescript:S3358:2e7dfd3a19e8 -->
* [ ] Accept S9383-01 for `typescript:S9383`: target app PR #83, 3 lines added and 3 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22-trial-day/receipts/S9383-01.json) <!-- pawl-fix: typescript:S9383:34b0eaa00562 -->
* [ ] Accept S9383-03 for `typescript:S9383`: target app PR #84, 3 lines added and 3 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22-trial-day/receipts/S9383-03.json) <!-- pawl-fix: typescript:S9383:48a1e344ba9d -->
* [ ] Accept S9383-04 for `typescript:S9383`: target app PR #85, 11 lines added and 11 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22-trial-day/receipts/S9383-04.json) <!-- pawl-fix: typescript:S9383:0c42e07ded64 -->
* [ ] Accept S9383-05 for `typescript:S9383`: target app PR #86, 3 lines added and 3 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22-trial-day/receipts/S9383-05.json) <!-- pawl-fix: typescript:S9383:0da77625358a -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **33**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.64 per verified fix**, $3.22 in total.

## What went wrong

* Refused S6848-01 for `typescript:S6848`: Tirion failed: incomplete
* Refused S6848-02 for `typescript:S6848`: Tirion failed: incomplete
* Refused S6848-03 for `typescript:S6848`: Tirion failed: incomplete
* Refused S6848-04 for `typescript:S6848`: Tirion failed: incomplete
* Refused S7773-01 for `typescript:S7773`: Tirion failed: incomplete
* Refused S7773-02 for `typescript:S7773`: Tirion failed: incomplete
* Refused S7773-03 for `typescript:S7773`: Tirion failed: incomplete
* Refused S9383-06 for `typescript:S9383`: Tirion failed: incomplete
* Limit hit. Budget: Budget limit hit for rule typescript:S6848: Projected run cost $2.0905 would exceed budget $2.0000 (spent $1.6061 + estimated $0.4844).
* The activation step failed and the night went on without it: Playwright wrote no report for 3 specs within 18 minutes: Running 37 tests using 2 workers
××××FT×××F×××T××FF××××F×T×××FF××××FT×××F××F×××TF××F××F××F××F××F××F××F××F×
* The activation step failed and the night went on without it: Playwright wrote no report for 3 specs within 18 minutes: Running 37 tests using 2 workers
××××FT×××F×××T××FF××××F×T×××FF××××FT×××F××F×××TF××F××F××F××F××F××F××F××F×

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

* `typescript:S3358` is promoted
* `typescript:S4624` is promoted
* `typescript:S1854` is probation
* `typescript:S4043` is probation
* `typescript:S3735` is probation
* `typescript:S5843` is probation
* `typescript:S4634` is probation
* `typescript:S4144` is probation
* `typescript:S3776` is probation
* `typescript:S9383` is probation
* `typescript:S7773` is probation
* `typescript:S6848` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S3358`: average trajectory score 0.97 over 1 run
* `typescript:S6848`: average trajectory score 1 over 4 runs
* `typescript:S7773`: average trajectory score 1 over 3 runs
* `typescript:S9383`: average trajectory score 1 over 5 runs

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-22T06:16:46.616Z
* 0 crashes, 1 resume
* Handed over to a fresh start at 2026-12-22T09:35:35.369Z, as planned, and went on from the saved state
* Batches started at even gaps across the work hours, as the safety file sets
* Ended 2026-12-22T12:31:47.516Z, because no batch was left in the queue
* 6h 15m unattended, 19 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-22-trial-day/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-22-trial-day -->
