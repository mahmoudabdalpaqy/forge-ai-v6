# ADR-P6-03: project-type rule and a rule-based Test Plan that lists gaps
Status: DRAFT r2 - proposed (revised after two design reviews)
Phase: P6 (Quality Engine)
Supersedes: none

## Context
detectProject returns no project type, so "Test Plan by project type" had no input. A plan with no required kinds would be satisfied by nothing.

## Decision
A pure project-type rule over detect's output and manifests (web-app, node-library, python-project, go-module, c/c++ build, unknown) with its own tests and the evidence for its answer. A deterministic table maps type and languages to required check kinds, each resolved to a CheckSpec or an explicit gap `no-command-detected`. `unknown` or an empty required set yields `incomplete`, never `pass`. The plan states what it does not cover. Defaults are conservative; the required set changes only through a recorded waiver (reason, actor).

## Consequences
- Misdetection cannot become a pass (Q12).
- The rule table is policy data and testable; it says nothing about test quality.

## r2 additions
- A `no-command-detected` gap can be waived (valid waiver) but never becomes pass.
