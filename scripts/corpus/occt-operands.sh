#!/usr/bin/env bash
# Make the occt-boolean suite's operands with OpenCASCADE, at the versions
# its manifest pins: cadquery-ocp in a virtual environment, and OpenCASCADE's
# tests/boolean at the manifest's commit. What is in the cache already is
# kept and checked against its pinned hash.
set -euo pipefail
manifest=test-models/corpus/occt-boolean/manifest.json
venv="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ocp"
src="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/occt"
python3 -m venv "$venv"
"$venv/bin/pip" install --quiet "$(node -p "require('./$manifest').ocp")"
commit=$(node -p "require('./$manifest').occtCommit")
if [ "$(git -C "$src" rev-parse HEAD 2>/dev/null)" != "$commit" ]; then
  rm -rf "$src"
  git init -q "$src"
  git -C "$src" remote add origin https://github.com/Open-Cascade-SAS/OCCT
  git -C "$src" sparse-checkout set tests/boolean
  git -C "$src" fetch -q --depth 1 --filter=blob:none origin "$commit"
  git -C "$src" checkout -q FETCH_HEAD
fi
"$venv/bin/python" -I scripts/corpus/occt-build.py "$src" --cache-only
