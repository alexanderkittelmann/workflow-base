# workflow-base — Session Handover

Read at session start, update at session end. Format + rules: `docs/HotStox/CLAUDE-shared.md`
("Session end + the HANDOVER file"): ≤ 150 lines, only open items, merged work is deleted.

---

## In flight — checked 2026-12-24 against GitHub

- **workflow-base#46** (branch `claude/46-pin-actions`): all actions SHA-pinned + CI check. **Next:** merge, release,
  then bump the pins in hotstox-backend + hotstox-frontend (they are on v2.3.0).
- **PR #45** (Dependabot, setup-node 7.2.0): bumps the SHA in `ci.yml` but leaves its wrong comment `# v6`. **Next:**
  after it is merged, correct the comment to `# v7.2.0`.
- **#1** "Add base workflow for java" (2025): the Java workflows exist, probably done; confirm with the owner and close.
