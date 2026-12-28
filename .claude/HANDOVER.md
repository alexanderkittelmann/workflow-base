# workflow-base — Session Handover

Read at session start, update at session end. Format + rules: `docs/HotStox/CLAUDE-shared.md`
("Session end + the HANDOVER file"): ≤ 150 lines, only open items, merged work is deleted.

---

## In flight — checked 2026-12-28 against GitHub

Latest release: **v2.5.0**. Do not copy the callers' pins here; read them from their workflows.

- **workflow-base#48, #49, #56** (one PR, branch `claude/56-release-skip-tests`): **Next:** merge, release as v2.6.0,
  bump the pins in hotstox-backend + hotstox-frontend. hotstox-backend `build-release.yml` then sets
  `check_version: true`, `tested_by_workflow: 'build-snapshot.yml'` and
  `tested_by_job: 'build-snapshot / build-java-maven-snapshot'`. Watch the first backend release after that: the log
  of "Tests already green on main?" names the run, "Prepare release" is much shorter.
- **PR #45** (Dependabot, setup-node 7.2.0): bumps the SHA in `ci.yml` but leaves its wrong comment `# v6`. **Next:**
  after it is merged, correct the comment to `# v7.2.0`.
