# pawl

Code quality that only moves forward.

Pawl is an overnight crew of AI agents on Omega that makes a codebase stricter one SonarQube rule at a time, proves every fix and asks a human each morning whether to switch the rule on for good.

## Run it locally

Pawl needs Node 22.18 or newer.

```
npm install
npm run lint
npm test
npm run dry-run
npm run verify-log
```

`npm run dry-run` starts a two step run, kills it in the middle of step two, starts it again and checks that step one did not run twice. It writes to a temp folder, never to `runs/`.

Tracing to Future AGI Observe turns on only when `FI_API_KEY` and `FI_SECRET_KEY` are both set. Without them Pawl logs one line saying tracing is off and carries on.

## Tools used

| Tool | Role |
| --- | --- |
| Tirion | Main build tool |
| Claude Code | Secondary build tool |
