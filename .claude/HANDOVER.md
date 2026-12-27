# workflow-base — Session Handover

Read at session start, update at session end. Format + rules: `docs/HotStox/CLAUDE-shared.md`
("Session end + the HANDOVER file"): ≤ 150 lines, only open items, merged work is deleted.

---

## In flight — checked 2026-12-27 against GitHub

Latest release: **v2.4.0**. Do not copy the callers' pins here; read them from their workflows.

- **workflow-base#47** (branch `claude/47-audit-p100`): audit findings P100. **Next:** merge, release as v2.5.0, bump
  the pins in hotstox-backend + hotstox-frontend. Then in hotstox-backend: set `docker_platforms: 'linux/amd64'` in
  `build-snapshot.yml`, and after the first release on the new pin drop the "cut releases as a human" exception from
  its `CLAUDE.md` (and from `CLAUDE-shared.md`).
- **PR #45** (Dependabot, setup-node 7.2.0): bumps the SHA in `ci.yml` but leaves its wrong comment `# v6`. **Next:**
  after it is merged, correct the comment to `# v7.2.0`.
- Ideas, not started: **#48** (`release-sanity` before `release:prepare`), **#49** (delete the Sonar scratch project in
  a `finally`).
