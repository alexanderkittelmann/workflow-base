# workflow-base — Session Handover

Read at session start, update at session end. Format + rules: `docs/HotStox/CLAUDE-shared.md`
("Session end + the HANDOVER file"): ≤ 150 lines, only open items, merged work is deleted.

---

## In flight — checked 2026-12-28 against GitHub

Latest release: **v2.6.0**. Do not copy the callers' pins here; read them from their workflows.

- **workflow-base#56 (released, callers pinned):** watch the first hotstox-backend release on v2.6.0. The log of
  "Tests already green on main?" names the run and "Prepare release" skips the tests.
- **`CLAUDE.md`** does not mention `commit-tested`, `check_version` and `tested_by_*` yet (needs the owner's OK).
- **PR #45** (Dependabot, setup-node 7.2.0): bumps the SHA in `ci.yml` but leaves its wrong comment `# v6`. **Next:**
  after it is merged, correct the comment to `# v7.2.0`.
