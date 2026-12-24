"""Fail when a `uses:` in .github/ is not pinned to an immutable reference (workflow-base#46).

A tag can be moved to other code, and these workflows run on callers' persistent self-hosted runners
with write tokens. So every action / reusable workflow needs a full 40-character commit SHA and every
`docker://` image a sha256 digest. Local `./` paths ship with the checked-out commit and are exempt.

Run: python3 .github/scripts/check_action_pins.py [repo-root]     (needs PyYAML)
"""
import re
import sys
from pathlib import Path

import yaml

PINNED = re.compile(r"[^@\s]+@[0-9a-f]{40}|docker://[^@\s]+@sha256:[0-9a-f]{64}")


def uses_in(doc):
    """Every `uses` value of a workflow (jobs + their steps) or a composite action (runs.steps)."""
    doc = doc if isinstance(doc, dict) else {}
    blocks = [*(doc.get("jobs") or {}).values(), doc.get("runs") or {}]
    for block in blocks:
        for item in [block, *(block.get("steps") or [])]:
            if "uses" in item:
                yield str(item["uses"])


def is_pinned(ref):
    return ref.startswith("./") or PINNED.fullmatch(ref) is not None


def main(root):
    files = sorted(p for p in (root / ".github").rglob("*") if p.suffix in (".yml", ".yaml"))
    total = bad = 0
    for path in files:
        name = path.relative_to(root).as_posix()
        for ref in uses_in(yaml.safe_load(path.read_text(encoding="utf-8"))):
            total += 1
            if not is_pinned(ref):
                bad += 1
                print(f"::error file={name}::'{ref}' is not pinned to a full commit SHA")
    print(f"{total} uses: in {len(files)} files, {bad} not pinned")
    # Nothing found means the check looked in the wrong place, not that everything is pinned.
    return 1 if bad or not total else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else ".")))
