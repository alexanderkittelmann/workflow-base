#!/usr/bin/env bash
# Two leftovers of an earlier job on the same persistent workspace break the next actions/checkout:
#
# 1. Root-owned files: a container that outlives its killed `docker run` client keeps writing as root,
#    and checkout then dies on EACCES. The runner user is in the docker group but not a sudoer, so a
#    throwaway container hands the files back.
# 2. core.sparseCheckout=true in .git/config after a non-cone sparse checkout. checkout's own
#    "sparse-checkout disable" only writes the worktree config and then drops
#    extensions.worktreeConfig, so the stale local key wins and only the sparse paths appear.
#
# CI_CONTAINER_USER is set to 0:0 on a runner with rootless Docker: there container uid 0 is the runner user, and
# `id -u` would hand the files to a sub-uid the runner cannot touch. Unset = the runner's own uid and gid.
#
# The image is pinned by digest: it runs as root on the workspace, and a tag can be moved to other code
# (workflow-base#60). check_action_pins.py and Dependabot do not see it here, so bump it by hand.
#
# Ownership comes first: with a root-owned .git the second repair could not write.
set -euo pipefail

IMAGE=alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e

cd "$GITHUB_WORKSPACE"

docker run --rm -v "$GITHUB_WORKSPACE":/work "$IMAGE" chown -R "${CI_CONTAINER_USER:-$(id -u):$(id -g)}" /work
echo "Workspace belongs to $(id -un) again."

if [ -d .git ]; then
  # Exit code 5 = the key is not set, the normal case.
  git config --local --unset-all core.sparseCheckout || [ $? -eq 5 ]
  rm -f .git/info/sparse-checkout
  echo "No stale sparse-checkout setting left."
fi
