# Pawl morning report 2026-12-21-trial: 4 fixes verified, 1 refused

**Trial 2026-12-21: 33 violations of 1 rule fixed, pending your merge, no rule ready to switch on yet, 0 demoted, 4 fixes wait for you.**

## Decide

Tick the fixes you accept. Merging or closing a draft PR counts the same way.

* [ ] Accept S3358-08 for `typescript:S3358`: target app PR #60, 59 lines added and 34 removed, about 3 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial/receipts/S3358-08.json) <!-- pawl-fix: typescript:S3358:3d66d9aa3d70 -->
* [ ] Accept S3358-09 for `typescript:S3358`: target app PR #61, 38 lines added and 27 removed, about 2 minutes, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial/receipts/S3358-09.json) <!-- pawl-fix: typescript:S3358:f5472141480e -->
* [ ] Accept S3358-10 for `typescript:S3358`: target app PR #62, 16 lines added and 11 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial/receipts/S3358-10.json) <!-- pawl-fix: typescript:S3358:031f5bf14031 -->
* [ ] Accept S3358-11 for `typescript:S3358`: target app PR #63, 24 lines added and 18 removed, about 1 minute, [receipt](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial/receipts/S3358-11.json) <!-- pawl-fix: typescript:S3358:a31cbbe0367f -->

No rule is ready to switch on yet. A rule is asked about only once it has no open violations left on main.

## Three numbers

1. Violations removed tonight: **33**, pending until the PRs are merged. Each receipt holds the fresh SonarQube analysis that counted them.
2. Rules promoted or demoted: **0** promoted, **0** demoted.
3. Cost: **$0.43 per verified fix**, $1.73 in total.

<details>
<summary>Trust</summary>

## Trust

Acceptance rates start after your first morning review.

* `typescript:S3358` is probation

</details>

<details>
<summary>Agent quality</summary>

## Agent quality

Vortex: not measured, Vortex is unavailable for this SonarQube organization.

Trajectory scores, recorded only until the thresholds are written down:
* `typescript:S3358`: average trajectory score 0.98 over 5 runs

</details>

<details>
<summary>Refusals (1)</summary>

## Refusals

* S3358-07 for `typescript:S3358`: scope: changes 209 lines, over the cap of 200

</details>

<details>
<summary>Limits hit (1)</summary>

## Limits hit

* Budget: Budget limit hit for rule typescript:S3358: Projected run cost $2.2509 would exceed budget $2.0000 (spent $1.7324 + estimated $0.5185).

</details>

<details>
<summary>Timeline</summary>

## Timeline

* Started 2026-12-21T04:52:44.628Z
* 0 crashes, 0 resumes
* Ended 2026-12-21T05:09:27.851Z, because no batch was left in the queue
* 0h 17m unattended, 16 batches
* [Hash chained log](https://github.com/amanraj069/pawl/blob/main/runs/2026-12-21-trial/ledger.json), check it with `npm run verify-log`

</details>

<!-- pawl-report: 2026-12-21-trial -->
