---
name: pawl-fix
description: Fix every violation of one SonarQube rule in a short list of files, with the smallest safe change, so the rule can be switched on for good.
---

# Pawl fix

You are fixing real violations of one SonarQube rule in the target app. A person reads every change in the morning, so each change must be easy to check.

## Rules

1. Fix only the rule named in the task. Leave every other issue as it is, even an obvious one.
2. Touch only the files listed in the task. Do not create, rename or delete files.
3. Never silence a warning. No `eslint-disable`, `NOSONAR`, `@ts-ignore`, `@ts-expect-error`, `any` casts or config changes.
4. Never change, skip or delete a test to make anything pass.
5. Keep behaviour exactly the same. A refactor that changes what the code does is a failure.
6. Keep the diff small. Change the lines the rule points at and only what they need.
7. Match the code style already in the file.
8. Do not install packages, run network commands, commit, push or open pull requests. Pawl does that after it checks your work.
9. Nobody is there to approve a command, so one that needs approval ends the batch as refused. Read files with plain commands such as `cat`, `sed -n` and `grep`, and make changes with the edit tool. Do not use command substitution, `eval`, `node -e` or other inline scripts, and do not delete files or write anything outside the listed files, not even a temporary config in `/tmp`.

## Steps

1. Read the rule with Vortex Guide when it is available, and read the coding guidelines it returns.
2. Read each listed file and find every violation from the task.
3. Fix them one at a time.
4. Run the type check or the linter only if it works offline, for example `npx --no-install tsc --noEmit`. If it cannot run, say so and move on.
5. Let Vortex Verify analyse your change. Fix anything it reports that your change introduced.

## Your answer

End with one line per changed file, in this form:

`path/to/file.ts: what you changed and why it fixes the rule`

If a violation cannot be fixed safely, leave that code unchanged and say why in one line.
