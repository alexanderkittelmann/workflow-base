# Run: python3 -m unittest discover -s .github/scripts
import unittest

import yaml

from check_action_pins import is_pinned, uses_in

SHA = "a" * 40


class CheckActionPinsTest(unittest.TestCase):
    def test_only_immutable_references_and_local_paths_pass(self):
        for ref in (f"o/r@{SHA}", f"o/r/sub/dir@{SHA}", "./.github/actions/x",
                    "docker://alpine@sha256:" + "b" * 64):
            self.assertTrue(is_pinned(ref), ref)
        for ref in ("o/r@v7", "o/r@v7.0.1", "o/r@main", "o/r", "o/r@" + "a" * 39, "o/r@" + "a" * 41,
                    "docker://alpine:3"):
            self.assertFalse(is_pinned(ref), ref)

    def test_finds_uses_in_steps_jobs_and_composite_actions(self):
        workflow = yaml.safe_load("""
            jobs:
              a: {steps: [{run: "echo uses: x/y@v1"}, {"uses": "o/step@v1"}]}
              b: {uses: o/r/.github/workflows/w.yml@v1}
        """)
        self.assertEqual(list(uses_in(workflow)), ["o/step@v1", "o/r/.github/workflows/w.yml@v1"])
        action = yaml.safe_load("runs: {using: composite, steps: [{uses: o/nested@v1}]}")
        self.assertEqual(list(uses_in(action)), ["o/nested@v1"])
        self.assertEqual(list(uses_in(yaml.safe_load("version: 2"))), [])


if __name__ == "__main__":
    unittest.main()
