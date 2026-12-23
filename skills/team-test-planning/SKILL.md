---
name: team-test-planning
description: Plan and run a verification pass (unit, integration, browser/E2E, load) and report real results, classifying failures as real, flaky or environmental.
---
# Test planning and reporting

## Plan
- List the suites and their commands (package.json, Makefile, CI config). Note duration and what each protects.
- Pick the smallest set that covers the change, then the full pass if asked: fast unit tests, integration, browser/E2E, accessibility, load or soak last.
- Target local or staging only. Never run load or destructive tests against production or third-party services. Never use real credentials or customer data.

## Run
- Long suites in the background with a timeout; save raw logs and screenshots in `test-results/`, not in source folders.
- On a failure, re-run that test once: **real** (fails again with the same error), **flaky** (passes on retry; list it), **environmental** (missing service, port, data).
- Capture for each failure: exact command, exit code, test name, first error, a minimal reproduction.

## Report
| Suite | Command | Duration | Passed | Failed | Skipped |
Then: failures grouped by cause with evidence, flaky tests, coverage gaps, and what you did NOT run and why. Never claim a test ran unless it executed.
