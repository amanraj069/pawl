<h1 align="center">pawl</h1>

<p align="center"><b>Code quality that only moves forward.</b></p>

<p align="center">
  Pawl is an overnight crew of AI agents on Omega that makes a codebase stricter<br>
  one SonarQube rule at a time, proves every fix and asks a human each morning<br>
  whether to switch the rule on for good.
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=sDQ5FtTv0kM"><b>Watch the demo</b></a> ·
  <a href="https://amanraj069.github.io/pawl"><b>Live dashboard</b></a> ·
  <a href="https://sonarcloud.io/project/overview?id=amanraj069_pawl"><b>SonarQube Cloud</b></a> ·
  <a href="#judge-it-in-five-minutes">Judge it in five minutes</a> ·
  <a href="#the-morning-handover">Morning handover</a> ·
  <a href="#how-a-night-runs">How a night runs</a> ·
  <a href="#the-hard-parts">The hard parts</a> ·
  <a href="#the-pull-the-plug-test">Pull the plug</a> ·
  <a href="#run-it">Run it</a>
</p>

<p align="center">
  <a href="https://sonarcloud.io/project/overview?id=amanraj069_pawl"><img alt="SonarQube Cloud quality gate" src="https://sonarcloud.io/api/project_badges/measure?project=amanraj069_pawl&metric=alert_status"></a>
  <a href="https://sonarcloud.io/project/overview?id=amanraj069_pawl"><img alt="Coverage on SonarQube Cloud" src="https://sonarcloud.io/api/project_badges/measure?project=amanraj069_pawl&metric=coverage"></a>
  <a href="https://github.com/amanraj069/pawl/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/amanraj069/pawl/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="Agents run on Omega" src="https://img.shields.io/badge/agents-Omega-1f5f8b">
  <img alt="Fixes written by Tirion" src="https://img.shields.io/badge/fixes-Tirion-1f5f8b">
  <img alt="Proof by SonarQube" src="https://img.shields.io/badge/proof-SonarQube-2f6b3f">
  <img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-555">
</p>

<p align="center">
  <a href="https://amanraj069.github.io/pawl"><img alt="The Pawl dashboard: the morning handover, the totals so far and the ratchet of rules" src="docs/dashboard.png" width="860"></a>
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=sDQ5FtTv0kM"><b>Watch the demo video</b></a>, under three minutes: a night of the crew, the pull the plug test and the morning handover.
</p>

> **Honest by design.** Every fix is real work on a real backlog of a real app. Nothing is staged for the crew to fix. A number on code that is not merged yet is labelled pending. Every refusal, limit and failed night is in the morning report and in [`runs/`](runs), exactly as the crew wrote it.

A pawl is the small catch in a ratchet that lets the wheel turn one way and never slip back. Each rule the crew clears stays cleared.

**So far, as of 23 December 2026.** Across 9 runs on one real app the crew proved 50 fixes that clear 327 violations, and refused 20 batches it could not prove. 42 of those fixes are merged after review, 8 are still open and none was rejected. The first rule is now switched on for good: a person merged its activation PR, so CI fails any change that brings it back. The model cost was $18.30 in total, about $0.37 a proven fix. Every number comes from [`runs/`](runs).

| 50 | 327 | 20 | 1 of 12 | $0.37 | 8h 41m |
| :---: | :---: | :---: | :---: | :---: | :---: |
| fixes proved | violations cleared | batches refused with a reason | rules enforced for good | model cost per proven fix | longest night with nobody touching it |

## Judge it in five minutes

Each claim has one place that proves it.

| Claim | Proof |
| --- | --- |
| Six hours with nobody touching the crew | `npm run verify-log` reads the hash chained logs. The night of 2026-12-23 shows a longest unattended stretch of 8h 41m with 0 human input events. Its log is [`runs/2026-12-23/ledger.json`](runs/2026-12-23/ledger.json). |
| It survives a pulled plug | [`plug-test.json`](plug-test.json) holds the last result, 20 clean runs out of 20. Run it yourself with `npm run plug-test`. The Night workflow also hands every night from one machine to a fresh one halfway through. |
| Fixes are proven, not claimed | One receipt per batch in [`runs/2026-12-23/receipts`](runs/2026-12-23/receipts), each with the SonarQube analysis that counted the violations before and after. |
| A rule is switched on for good | `typescript:S1854` is enforced in [`ladder.json`](ladder.json). The crew proved main was clear and opened the activation PR. A person merged it. The crew never merges its own work. |
| It recovered from a real crash | In [the day run at noon on 2026-12-23](runs/2026-12-23-trial-noon/morning-report.md) the crew stopped with an error, was started again once, went on from its last saved step and said so under "What went wrong". |
| The crew turns down its own work | [`S9383-01`](runs/2026-12-23/receipts/S9383-01.json) passed every other check, but its trajectory eval scored 0.75 against a threshold of 0.8 set before the night. The fix was refused and the rule lost a step on the trust ladder. |
| It stops at its budget | In [the day run of 2026-12-22](runs/2026-12-22-trial-day/morning-report.md) one rule stopped at its $2.00 budget, because the next batch would have brought it to $2.09. |
| The morning report is honest | [The report of 2026-12-23](https://github.com/amanraj069/pawl/issues/63) says what got done, what needs you first and what went wrong. |
| This repo holds its own quality gate | [SonarQube Cloud](https://sonarcloud.io/project/overview?id=amanraj069_pawl) gates every push to main. |

## The problem

Every team has SonarQube rules it would like to switch on and cannot, because the code already breaks them hundreds of times. Nobody wants to spend a week untangling nested ternaries. So the rule stays off and the count grows.

Pawl takes that backlog at night. It picks one rule, fixes its violations in small batches, proves each fix with a fresh SonarQube analysis and the app's own tests, and opens a draft pull request for each batch. In the morning you get one report and one question per fix. When a rule has no violations left on main, Pawl asks whether to enforce it in CI so it can never come back.

## How a night runs

```mermaid
flowchart TD
    A[Plan] --> B[Solve<br/>with Tirion]
    B --> C{Verify with<br/>SonarQube}
    C -->|Proven| D[Receipt and<br/>draft PR]
    C -->|Not proven| E[Refused<br/>with reason]
    D --> F[Morning<br/>report]
    E --> F
    F --> G{You decide}
    G -->|Accept| H[Rule gains<br/>trust]
    G -->|Reject| I[Rule loses<br/>trust]
    H -->|Rule clear| J[Enforced<br/>in CI]
```

| Who | What they do in Pawl |
| --- | --- |
| **Planner** | Reads the open issues from SonarQube, ranks the candidate rules in [`sonar/candidates.yaml`](sonar/candidates.yaml) and cuts the work into batches of a few files. Rules a night can finish go first. |
| **Solver** | Runs Tirion headless on one batch, in its own git worktree, under Omega's subagent supervisor. Tirion gets the task, the file list and the skill in [`skills/pawl-fix/SKILL.md`](skills/pawl-fix/SKILL.md). It gets no tokens. |
| **Verifier** | Trusts nothing Tirion says. Sends a fresh SonarQube analysis of the changed code, runs the app's type check and tests, checks the quality gate and looks for gaming. Scores the run against thresholds written down in [`pawl.config.yaml`](pawl.config.yaml). |
| **Reporter** | Writes a receipt for every batch, opens a draft pull request for each proven fix, then posts the morning report and sends the morning handover to your phone once the quiet hours end. |
| **Keeper** | Proves a rule has no violations left on main, opens the activation PR and keeps the enforced rule profile in step with what you merged. |
| **You** | Tick a box in the report, or merge or close the draft PR. Only your merge switches a rule on. |

Each of the five agents acts under its own Omega identity and may use only the tools its job needs. The run log shows which agent made every tool call.

**The receipt.** Every batch ends with one. It holds the diff size, the analysis that counted the removed violations, the cost and the verdict. A refusal gets a receipt too, with its reason.

**The trust ladder.** Each decision you make is recorded as an accept or a reject for the rule in [`ladder.json`](ladder.json). Rules earn trust from accepted fixes and lose it from rejected ones. A rule with no violations left on main gets an activation PR that enforces it in CI.

## The morning handover

You wake up to one message. It is the handover read aloud, with the same handover written under it. This is the one from the night of 2026-12-23, as it arrived on Telegram. Report and Dashboard buttons sit under it.

<p align="center">
  <img alt="The morning handover on Telegram: a 43 second voice note, then Done, Needs you, Went wrong and Ladder, with Report and Dashboard buttons" src="docs/telegram.png" width="420">
</p>

**[Hear it and see it on the page of that night](https://amanraj069.github.io/pawl/night/2026-12-23/).** The page plays the voice note, shows the written handover and the message as the phone showed it, and lists every batch with its receipt.

The same handover as text:

```text
Pawl handover, Night 2026-12-23

Done
9 fixes proved, clearing 55 violations of 4 rules, pending your merge.

Needs you
Merge target app PR #100 to switch S1854 on for good. Then review 9 fixes, about 15 minutes.

Went wrong
• S9383-01 refused: trajectory: score 0.75 is below 0.8

Ladder
S9383 demoted
```

- **One handover, three places.** The report issue, the phone message and the card on the [dashboard](https://amanraj069.github.io/pawl) are built from the same facts in `src/handover.ts`, so they can never disagree.
- **What needs you comes first.** A rule that is ready to switch on leads, then the fixes to review with the minutes they take.
- **What went wrong is never hidden.** Refusals are grouped by reason, and limits, failed steps and restarts are listed in plain words. A quiet night says "Nothing".
- **A voice note.** The crew reads the handover aloud in about 40 seconds, so you can hear it before you open a laptop. The speech is made on the runner by [Piper](https://github.com/OHF-Voice/piper1-gpl), an open source engine, with the Joe voice (CC0). No cloud speech service hears your report. The dashboard plays the same recording and shows its transcript.
- **Morning only.** The firewall denies the phone tool during the quiet hours, so nothing can wake you. If the audio cannot be made, the written handover goes out on its own.
- **Ready to paste.** The dashboard card has a copy button for Slack or Discord.

## See it

| What | Where |
| --- | --- |
| Demo video | https://www.youtube.com/watch?v=sDQ5FtTv0kM |
| Dashboard with every night, receipt and log | https://amanraj069.github.io/pawl |
| SonarQube Cloud project for this repo | https://sonarcloud.io/project/overview?id=amanraj069_pawl |
| Morning reports | [The night of 2026-12-23](https://github.com/amanraj069/pawl/issues/63), and [every report](https://github.com/amanraj069/pawl/issues?q=is%3Aissue+%22Pawl+morning+report%22) |
| Run logs, receipts and reports of every night | [`runs/`](runs) |
| Night runs on GitHub Actions | [Night workflow](https://github.com/amanraj069/pawl/actions/workflows/night.yml) |
| Trust state of every rule | [`ladder.json`](ladder.json) |

### Screens

Every screen is built from [`runs/`](runs), [`ladder.json`](ladder.json) and [`pawl.config.yaml`](pawl.config.yaml). Nothing on them is typed in by hand.

| | |
| --- | --- |
| <a href="https://amanraj069.github.io/pawl/morning"><img alt="The Morning page: the handover card, the fixes waiting for a decision and the numbers of the run" src="docs/morning.png"></a><br>**Morning.** The handover, then one row per fix waiting for your decision. | <a href="https://amanraj069.github.io/pawl/night"><img alt="The Night page: a timeline of the run and one row per batch with its six checks, verdict and cost" src="docs/night.png"></a><br>**Night.** Every batch on a timeline, with its six checks, verdict and cost. |
| <img alt="A receipt: the violation counts before and after, the SonarQube analysis, the Tirion session, the Omega run, the trace id and the cost" src="docs/receipt.png"><br>**Receipt.** The proof for one fix: counts before and after, the analysis, the Tirion session and the trace. | <a href="https://amanraj069.github.io/pawl/rules"><img alt="The Rules page: 12 rules on the trust ladder, 1 enforced, with the next step for each" src="docs/rules.png"></a><br>**Rules.** The trust ladder, and what each rule needs next. |
| <a href="https://amanraj069.github.io/pawl/plug-test"><img alt="The Plug test page: 20 clean runs in a row, 100 kills with SIGKILL, and the pass table" src="docs/plug-test.png"></a><br>**Plug test.** Where the plug is pulled, and the pass table of the last run. | <a href="https://amanraj069.github.io/pawl/log"><img alt="The Log page: the hash chain of a run and the unattended stretch of every run" src="docs/log.png"></a><br>**Log.** The hash chain, and how long each run went with nobody touching it. |
| <a href="https://amanraj069.github.io/pawl/settings"><img alt="The Safety file page: the tool firewall, the budgets and the eval thresholds" src="docs/safety.png"></a><br>**Safety file.** The tool firewall, the budgets and the quality bars, read only. | |

## The hard parts

These are the places where the code has to be right, and where to read it.

- **No step runs twice.** Every finished step is checkpointed in Omega's durable run store, and batches are leased from a work queue. A night that is killed and started again skips what it already did, and a crashed batch goes back to the queue. See `src/workflow.ts` and `src/queue.ts`.
- **No second PR for the same work.** Each PR carries a key made of the rule and a hash of its files. The crew looks for that key before it opens anything. See `src/prs.ts`.
- **A fix is proven, not claimed.** The count of removed violations comes from a fresh SonarQube analysis of the changed code, never from what the agent says. See `src/verifier.ts`.
- **Gaming is caught.** A silenced warning, an `any` cast, a changed or skipped test, or a file outside the batch fails the fix. See `src/antiGaming.ts`.
- **Nobody is asked anything at night.** If Tirion asks for a permission the batch is refused with that reason. Every approval waits for the morning. See `src/solver.ts`.
- **Default deny.** A tool that is not on the allow list in the safety file is denied, and the list is shorter at night than in the morning. SonarQube writes are never allowed at night. See `src/workflow.ts`.
- **The log cannot be quietly edited.** Every entry is hash chained on Omega's audit log, and `npm run verify-log` checks the chain. See `src/ledger.ts`.
- **Names and tokens stay out.** Everything written to `runs/` passes through a scrubber first, and Tirion never sees Pawl's tokens. See `src/scrub.ts`.
- **Only a human switches a rule on.** The crew never pushes to the app's main branch and never merges its own pull requests. See `src/activation.ts`.

## What is real and what is not yet

| Label | Meaning | Where |
| --- | --- | --- |
| Pending | Proven by a fresh analysis, waiting for your merge | Violations removed by fixes whose PRs are still open |
| Merged | On the app's main branch | Fixes you accepted |
| Refused | The crew stopped and said why | Fixes over the line cap, outside the allowed paths, not proven, or where Tirion asked for a permission |
| Day run | A supervised run in the daytime | Night folders whose name has `trial` in it |
| Test double | A stand in that says so in its name | Tirion, SonarQube and GitHub in `npm run plug-test` only |

There are no invented issues, commits or gates. The app the crew works on is a private app of the repo owner, called the target app here. Its name is scrubbed from every log.

## Built on Omega

| Omega part | Its job in Pawl |
| --- | --- |
| **Durable run store** | Checkpoints every finished step, so a restart goes on from the last one. |
| **Work queue with leases** | Hands out batches, and takes back the batch of a crew that died. |
| **Subagent supervisor** | Runs Tirion as a supervised command with a timeout and a saved session. |
| **Access policy** | The tool firewall. Default deny, with a shorter list at night. |
| **Spend budgets** | A dollar limit for the whole night and for each rule. |
| **Audit log** | The hash chained run log in each night folder. |
| **Verified task tree** | The verifier's checks run as a tree that must certify before a fix counts. |
| **Promotion rules** | Decide when a rule moves up or down the trust ladder. |
| **Gateway** | Sends the written handover through Telegram. |

Every batch of a night is one trace in Future AGI Observe when `FI_API_KEY` and `FI_SECRET_KEY` are both set. The trace carries the rule, the verdict, the violation counts, the cost, the trajectory score and the ids of the Tirion session and the SonarQube analysis, and its id is saved in the batch's receipt. It never carries code or file names. Without the keys Pawl logs one line saying tracing is off and carries on. Runs before the day run of 23 December 2026 sent no traces, so their receipts mark the trace as pending.

## Tirion and SonarQube

| Tool | Its job in Pawl |
| --- | --- |
| **Tirion** | The main tool this repo was built with, and the agent that writes every fix at night. |
| **SonarQube Cloud** | Gates every push to this repo. |
| **Local SonarQube** | Holds the stricter candidate rules and tells the planner what to fix. |
| **A fresh analysis per batch** | The proof that a fix removed the violations it claims, with nothing new added. |

The agent's work is never accepted on its own word. A fix counts only when SonarQube says so.

Vortex is optional and was off for the recorded runs, because it needs a paid SonarQube plan and every service Pawl uses stays on a free tier. With Vortex off, the fresh SonarQube analysis of each batch does the checking, and each pull request says so. Set `VORTEX_TOKEN` to turn it on.

## Safety

The safety file is [`pawl.config.yaml`](pawl.config.yaml). It is checked on every start.

* The crew may change only the paths listed there, and never tests or CI files.
* A pull request over 200 changed lines is refused.
* A real night starts its batches at even gaps across the work hours. The model plan's rate limits, the SonarQube analysis queue and the app's CI are never hit in one burst, and a problem early in the night costs one batch.
* Any tool not on the allow list is denied. SonarQube writes are never allowed at night.
* The crew never pushes to the target app's main branch and never merges its own pull requests.
* Nothing asks a human for anything during the quiet hours of 23:00 to 07:00. If Tirion asks for a permission, the batch is refused and the reason goes in the report.
* Adding the `pawl-pause` label to a report issue pauses the crew between steps.

## The pull the plug test

A crash at 3 AM must cost nothing. There are three ways to check that, from quick to real.

```
npm run dry-run
```

Starts a two step run, kills it in the middle of step two, starts it again and checks that step one did not run twice. It takes seconds and writes to a temp folder, never to `runs/`.

```
npm run plug-test -- --times 3
```

Runs the real crew with its real queue, checkpoints and verifier, and kills it at each of the risky points in a batch, such as in the middle of a Tirion run, between verify and PR, and while an analysis is pending. After each kill it starts the crew again and checks that the batch finished, nothing ran twice, no second PR was opened and the lease came back. In this mode Tirion, SonarQube and GitHub are test doubles, and every name they use says so. The last result is in [`plug-test.json`](plug-test.json).

On a live night, stop the process any way you like and run the same command again. The crew logs a resume, goes on from the last saved step and says so in the morning report timeline. The Night workflow does this on purpose every night, because it hands the night from one machine to a fresh one halfway through.

## Run it

Pawl needs Node 22.18 or newer.

### Check the repo

```
npm install
npm run lint         # type check and eslint
npm test             # every module in src, with coverage
npm run dry-run      # kill and restart, in seconds
npm run verify-log   # the hash chain of every run log
```

`npm run verify-log` checks the hash chain of every run log in `runs/` and prints how long each run went without human input.

### Try it on your own repo

Pawl works on a TypeScript app on GitHub that has a `package-lock.json` and passes its own type check. You need Docker, a GitHub token for that repo and a model provider that Tirion can sign in to.

1. **Fill in the settings.**

   ```
   cp .env.example .env
   ```

   Set the target repo, its GitHub token and the repo where the morning report should open. [`.env.example`](.env.example) explains each value.

2. **Start SonarQube and set it up.**

   ```
   docker compose up -d sonarqube
   docker compose run --rm pawl npm run setup-sonar
   ```

   `setup-sonar` creates the stricter rule profile and the projects on the local SonarQube. It is safe to run again.

3. **Sign Tirion in.**

   ```
   docker compose run --rm pawl tirion auth login --setup --no-browser
   ```

4. **Look at the plan before anything runs.**

   ```
   docker compose run --rm pawl npm run plan
   ```

   This prints the rules Pawl would pick and the batches it would cut, from your repo's real issues. It changes nothing.

5. **Watch one supervised half hour.**

   ```
   docker compose run --rm pawl npm run night -- --trial 30
   ```

   You get draft pull requests on your repo, a receipt for each batch in `runs/` and a morning report issue. Close the pull requests you do not want. Nothing is merged for you.

6. **Leave it running.**

   ```
   docker compose up -d pawl
   ```

   The crew waits for the night window and runs every night. Change what it may touch, how many pull requests it may open and what it may spend in [`pawl.config.yaml`](pawl.config.yaml).

### Without Docker

```
npm run setup-sonar
npm run plan
npm run night -- --trial 30
npm run night -- --scheduled
```

`--trial 30` is a supervised half hour that starts now. `--scheduled` is the real night.

### On GitHub Actions

The [Night workflow](.github/workflows/night.yml) runs the night on GitHub's machines, so no laptop has to stay awake. A job may run six hours at most, so the night runs in two parts with a planned hand over between them. The repository secrets it needs are listed at the end of `.env.example`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run plan` | Prints tonight's ranked plan from real SonarQube data |
| `npm run night` | Runs the crew, as a trial or as the scheduled night |
| `npm run solve-one` | Runs one batch by hand |
| `npm run record-decisions` | Turns ticked boxes and merged or closed PRs into trust ladder entries |
| `npm run setup-sonar` | Sets up the local SonarQube profiles and projects |
| `npm run verify-log` | Checks the hash chain of every run log |
| `npm run dry-run` | The quick kill and restart check |
| `npm run plug-test` | The full kill and restart check |

## Layout

| Path | What is in it |
| --- | --- |
| `src/` | The crew: planner, solver, verifier, receipts, PRs, reporter, ladder and the Omega workflow |
| `scripts/` | Command line entry points |
| `test/` | Vitest tests for every module |
| `skills/pawl-fix/` | The skill Tirion follows for every fix |
| `sonar/` | The candidate rules |
| `dashboard/` | The static dashboard, built from `runs/` |
| `runs/` | One folder per night, written by the crew |

## Tools used

| Tool | Role |
| --- | --- |
| Tirion | Main build tool |
| Claude Code | Secondary build tool |

## Contributing, security and licence

See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks every change must pass, and [SECURITY.md](SECURITY.md) for how to report a security or privacy problem. Pawl is released under the [MIT licence](LICENSE).
