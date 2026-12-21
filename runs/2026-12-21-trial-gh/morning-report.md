# Pawl morning report 2026-12-21-trial-gh: 4 fixes verified, 2 refused

**Trial 2026-12-21 gh: 30 violations of 1 rule fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 4 fixes wait for you.**

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S3358-16 for `typescript:S3358`: target app PR #78, 27 lines added and 20 removed, about 2 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial-gh/receipts/S3358-16.json) <!-- pawl-fix: typescript:S3358:779bfdaf7eee -->
* [ ] Accept S3358-17 for `typescript:S3358`: target app PR #79, 60 lines added and 40 removed, about 3 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial-gh/receipts/S3358-17.json) <!-- pawl-fix: typescript:S3358:210bd6738fcd -->
* [ ] Accept S3358-18 for `typescript:S3358`: target app PR #80, 47 lines added and 26 removed, about 2 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial-gh/receipts/S3358-18.json) <!-- pawl-fix: typescript:S3358:030d5af50e21 -->
* [ ] Accept S3358-19 for `typescript:S3358`: target app PR #81, 9 lines added and 9 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial-gh/receipts/S3358-19.json) <!-- pawl-fix: typescript:S3358:058794ee61a0 -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **30**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.62 per verified fix**, $2.49 in total.

## What went wrong

* Refused S3358-07 for `typescript:S3358`: Tirion asked for a permission and fail on ask refused it
* Refused S3776-01 for `typescript:S3776`: Tirion asked for a permission and fail on ask refused it
* Limit hit. Budget: Budget limit hit for rule typescript:S3776: Projected run cost $2.5864 would exceed budget $2.0000 (spent $1.2932 + estimated $1.2932).

<details>
<summary>Trust</summary>

## Trust

Acceptance rates start after your first morning review.

* `typescript:S3776` moved from nothing to probation because a new rule starts on probation

* `typescript:S3358` is probation
* `typescript:S4624` is probation
* `typescript:S1854` is probation
* `typescript:S4043` is probation
* `typescript:S3735` is probation
* `typescript:S5843` is probation
* `typescript:S4634` is probation
* `typescript:S4144` is probation
* `typescript:S3776` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: off. Every fix is checked by a fresh SonarQube analysis, the tests and the quality gate.

Trajectory scores, used as a gate:
* `typescript:S3358`: average trajectory score 0.96 over 5 runs
* `typescript:S3776`: average trajectory score 0.78 over 1 run

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-21T09:58:15.928Z
* 0 crashes, 1 resume
* Handed over to a fresh start at 2026-12-21T10:39:50.463Z, as planned, and went on from the saved state
* Ended 2026-12-21T10:48:34.088Z, because no batch was left in the queue
* 0h 50m unattended, 14 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial-gh/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-21-trial-gh -->
