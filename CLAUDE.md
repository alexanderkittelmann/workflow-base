# workflow-base

Reusable GitHub Actions workflows + composite actions shared by the HotStox repos
(`alexanderkittelmann/*`). No application code. Its own CI (`.github/workflows/ci.yml`, workflow-base#34) runs the action tests and
parses every `action.yml` + workflow on each PR and `push:main` (GitHub-hosted runner; the repo is public).

## Shared conventions (read first)

The cross-repo rules (session start/end, HANDOVER format, commit style, docs-only-to-main, worktrees,
PR + CI, GitHub auth, Board #6 hygiene + field IDs, the contract-major rule, Renovate/Dependabot gotchas,
Sonar setup) live **once** in the docs repo:
[`HotStox/CLAUDE-shared.md`](https://github.com/alexanderkittelmann/docs/blob/main/HotStox/CLAUDE-shared.md)
(sibling checkout: `docs/HotStox/CLAUDE-shared.md`). A SessionStart hook (`.claude/hooks/shared-claude.sh`,
wired in `.claude/settings.json`) locates it and tells you its path: **read it completely before starting.** If the
hook reports it missing, a UserPromptSubmit hook **blocks every prompt** until the user resends one containing
`OHNE-SHARED-WEITER`; if you still cannot read the file, stop and ask the user before doing anything. The essentials:

- Commit subject `#<issue>: <type>(<scope>): <subject>`; cross-repo work gets a sibling issue in every
  repo that gets code; `#0` only for no-issue chores and docs.
- Docs-only edits go **directly to `main`**; workflow/action changes go through branch + PR, then a `vX.Y.Z` release.
- Every issue **and** every PR goes on Project Board #6 with Status + Roadmap-Phase (board calls run
  without the `GH_TOKEN=` wrapper).
- Issues in German (since 2026-12-17), PRs in English; PR body with `## Summary`, a `## Test plan` checklist and `Closes #<issue>`.
- `.claude/HANDOVER.md`: ≤ 150 lines, only open items, staged in the same commit as the change.

Everything below is specific to **workflow-base**.

**This repo is PUBLIC:** never copy private details (board IDs, internal hosts beyond the Sonar URL already in the workflows, tokens) into it.

## Layout

| Path | What | Callers |
|---|---|---|
| `.github/workflows/build-java-maven-snapshot-docker.yml` | PR + `push:main` build: `mvn clean package verify`, self-hosted SonarQube scan, snapshot image | hotstox-backend `build-snapshot.yml` (+ other Java repos) |
| `.github/workflows/build-java-maven-release-docker.yml` | `release: created` build: `release:prepare/perform`, release image | hotstox-backend `build-release.yml` |
| `.github/actions/sonar-pr-new-issues/` | Composite action: fail a PR on SonarQube issues on changed lines (Node, `check.mjs`) | hotstox-backend, hotstox-frontend |
| `.github/workflows/ci.yml` | This repo's own CI: `node --test .github/actions/*/*.test.mjs` + YAML parse of every `action.yml` / workflow + SHA-pin check (`.github/scripts/check_action_pins.py`) | -- |
| `.github/actions/sonar-gate-tracking-issue/` | Composite action: one open issue while the `main` quality gate is red (Node, `track.mjs`) | hotstox-backend, hotstox-frontend |
| `.github/actions/release-sanity/` | Composite action: refuse a version that is not `X.Y.Z` or not higher than the latest release / an explicit `compare-to`; `require-release` also demands a published Release (Node, `sanity.mjs`, workflow-base#43) | release / prod-bump workflows |
| `.github/actions/commit-tested/` | Composite action: did a commit already pass a given job of a push run on `main`? Any doubt is `false`, it never fails; `wait-minutes` waits for a run that is still going (Node, `tested.mjs`, workflow-base#56/#60) | the release workflow above |
| `.github/actions/heal-workspace/` | Composite action: repair a persistent self-hosted workspace directly before `actions/checkout` (root-owned leftovers, stale sparse-checkout; Bash, `heal.sh`, workflow-base#52) | hotstox-frontend |
| `.github/workflows/doc-drift.yml` + `.github/actions/doc-drift/` | Reusable workflow + composite action: report names in Markdown that no longer exist in the code (paths, classes, tables, API paths, versions); job summary only, red only with `fail-on-findings` (Node, `drift.mjs`, workflow-base#50) | docs, hotstox-backend |

## Versioning + release

- Callers pin **full commit SHA + `# vX.Y.Z` comment** (`@<sha> # v2.1.0`). The comment is what Dependabot's
  `github-actions` updater reads to bump SHA + comment together -- never pin `# main`.
- New inputs are **additive with a default that keeps existing callers unchanged** -> minor bump. Removing or
  retyping an input -> major.
- Release: merge to `main`, then `gh release create vX.Y.Z --target main --generate-notes` (tags `main` HEAD).
  Dependabot then opens the pin bump in each caller.

## Release workflow: optional checks (v2.6.0, off by default)

- `check_version: true` runs `release-sanity` before `release:prepare` commits and tags (workflow-base#48). It refuses a
  leading `v` (`allow-v: 'false'`, workflow-base#60); other callers of `release-sanity` still accept one.
- `tested_by_workflow` + `tested_by_job` skip the tests in "Prepare release" when exactly the checked-out commit passed
  that job on `main` and the whole run was green (workflow-base#56). Red, missing or unreadable: the tests run.
  A run that is still going gets `tested_wait_minutes` (default 20) to finish, then the tests run here (workflow-base#60).
  The release job holds its runner while it waits, so a caller with a single runner sets 0.
  The job name is the full one from the run page (`<caller job> / <job>`); a rename silently brings the tests back.
- The job asks for `actions: read`. A caller that sets `permissions` itself must grant it, or GitHub does not start the run.
- A reusable workflow cannot `uses: ./...` its own actions (that resolves in the caller): check this repo out at
  `job.workflow_sha` first, as this workflow and `doc-drift.yml` do.

## Sonar (self-hosted SonarQube Community Build, infra#597)

- `push:main`: full scan into `<sonar_project_key>` on `sonar_host_url_main`.
- **PR check (workflow-base#28, opt-in `sonar_pr_scan: true`).** Community Build has no PR analysis and the
  mc1arke branch plugin lags the server (plugin 26.5 vs server 26.9), so a same-repo, non-Dependabot PR is scanned
  into a **scratch project `<key>-pr-<N>`** (analysis pinned to the merge commit via `sonar.scm.revision`). The
  workflow exposes `sonar_pr_project_key`; the caller runs `sonar-pr-new-issues` on it in its own job, which
  waits for the analysis, keeps only issues on lines changed by the merge commit (`git diff HEAD^1 HEAD`,
  so it needs `fetch-depth: 2`), annotates them, fails the job, and always deletes the scratch project, also when the
  check itself fails (workflow-base#49); so re-run all jobs, not only this one.
  Server unreachable until `wait-seconds` is over -> warning, never a red PR. The token needs `scan` + `provisioning` (+ project admin to
  delete; a failed delete is only a warning).
- **Red gate on `main` -> tracking issue (workflow-base#30).** `sonar-gate-tracking-issue` waits for the analysis of
  the pushed commit, reads its gate and keeps ONE open issue (label `sonar-gate`, found by an HTML marker in the
  body): red = open/update it with every open new-code finding (`inNewCodePeriod=true`), green = comment + close.
  It never fails on the gate itself (the caller's gate step does); a Sonar outage is a warning. Output `opened`
  is `true` only on the run that opened the issue, so a caller's fix job runs once per red streak, not per push.
  Adding the issue to a Projects v2 board needs `project-token` (a PAT): the job token cannot write user projects.
- Test the actions: `node --test .github/actions/*/*.test.mjs` (also runs in `ci.yml`; a release needs that check green).
- **Every `action.yml` is parsed in CI** (`ci.yml`, PyYAML): an unquoted
  `: ` inside a plain scalar (e.g. a description mentioning `issues: write`) is a YAML error that only surfaces when a
  caller downloads the action (`Mapping values are not allowed in this context`) -- v2.2.0 shipped that way.
- Dry run against real data: in a `git worktree add --no-checkout --detach <dir> <merge-sha>` of a caller repo,
  run `check.mjs` with `SONAR_PROJECT_KEY=<main key> REVISION=<merge-sha> DELETE_PROJECT=false` -- a merged PR's
  main analysis then yields exactly the issues that PR introduced.

## Conventions

- **Every third-party `uses:` in `.github/` is a full commit SHA + `# vX.Y.Z`** (workflow-base#46; `ci.yml` fails on a
  tag or branch, only local `./` paths are exempt). The comment must name the version the SHA really is:
  Dependabot leaves a wrong one (`# v6` on a v7 SHA) untouched when it bumps the SHA. Resolve a tag with
  `git ls-remote --tags https://github.com/<owner>/<repo>` (annotated tag: take the `^{}` line).
- An image in a script (`heal.sh`) is pinned `name:X.Y.Z@sha256:...`; neither the pin check nor Dependabot sees it.
- Self-hosted build runner: `node`, `mvn`, `docker` are on PATH; **no `jq`** (parse JSON in Node).
- Comments in workflows explain the *why* (outages, runner quirks); keep that density.

