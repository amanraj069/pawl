# Security

## Reporting a problem

Please report a security or privacy problem in private, through [GitHub private vulnerability reporting](https://github.com/amanraj069/pawl/security/advisories/new). Do not open a public issue for it.

Say what you found, how to see it and what it could lead to. You will get an answer within a few days.

## What Pawl guards

* Tokens live only in a local `.env` file that is never committed, or in GitHub Actions secrets.
* Tirion never receives Pawl's GitHub or SonarQube tokens.
* Everything the crew writes to `runs/` passes through a scrubber that removes tokens and the name of the app it works on.
* The tool firewall is default deny, and the crew never pushes to a main branch or merges its own pull requests.

A token or a private name that shows up in a log, a receipt, a report or the dashboard is a bug worth reporting.
