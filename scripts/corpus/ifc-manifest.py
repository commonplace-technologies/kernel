"""Write the `ifc` corpus suite's manifest from a clone of the sample repository.

    git clone --filter=blob:none https://github.com/buildingsmart-community/Community-Sample-Test-Files.git
    python3 scripts/corpus/ifc-manifest.py <clone>

The repository keeps every IFC file in Git LFS, so the clone holds pointer
files: each names its file's SHA-256 and size, and the manifest pins those.
Each file is fetched from the commit the clone is at. Left out:
Schependomlaan, whose README limits it to scientific and academic use, and
any file over MAX_BYTES (a 395 MB property-set example with no geometry to
speak of), each named in the manifest's `left_out`.
"""

import json
import os
import re
import subprocess
import sys
from urllib.parse import quote

REPO = "buildingsmart-community/Community-Sample-Test-Files"
MAX_BYTES = 100_000_000
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "test-models", "corpus", "ifc", "manifest.json")


def slug(text: str) -> str:
    text = re.sub(r"\(.*?\)", "", text)
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def main() -> None:
    clone = sys.argv[1]
    commit = subprocess.run(["git", "-C", clone, "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    files = subprocess.run(["git", "-C", clone, "ls-files"], capture_output=True, text=True, check=True).stdout.splitlines()
    entries, left_out = [], []
    for path in sorted(f for f in files if f.lower().endswith(".ifc")):
        if "/Schependomlaan/" in path:
            continue
        pointer = open(os.path.join(clone, path), encoding="utf-8", errors="replace").read()
        sha = re.search(r"oid sha256:([0-9a-f]{64})", pointer)
        size = re.search(r"size (\d+)", pointer)
        if not sha or not size:
            raise SystemExit(f"{path}: not a Git LFS pointer")
        parts = path.split("/")
        ident = f"{slug(parts[-2])}/{slug(os.path.splitext(parts[-1])[0])}"
        if int(size.group(1)) > MAX_BYTES:
            left_out.append({"path": path, "why": f"{int(size.group(1)) // 1_000_000} MB, over the suite's {MAX_BYTES // 1_000_000} MB"})
            continue
        entries.append({
            "id": ident,
            "file": ident + ".ifc",
            "url": f"https://media.githubusercontent.com/media/{REPO}/{commit}/{quote(path)}",
            "sha256": sha.group(1),
            "bytes": int(size.group(1)),
            "kind": "ifc",
        })
    ids = [e["id"] for e in entries]
    if len(ids) != len(set(ids)):
        raise SystemExit("two files share an id")
    manifest = {
        "suite": "ifc",
        "title": "buildingSMART community sample files (IFC2X3, IFC4, IFC4X3)",
        "homepage": f"https://github.com/{REPO}",
        "credit": "buildingSMART International community sample test files, CC-BY 4.0. Duplex Apartment: BSI (2020) Duplex Apartment Test Files. Medical-Dental Clinic: BSI (2020) Medical-Dental Test Files. Esplanades: (c) Esplan. ISO specification examples: geometryGym and Constructivity.",
        "sample": f"Every IFC file in the repository at commit {commit[:10]}, but Schependomlaan (licensed for scientific and academic use only) and the files in left_out.",
        "commit": commit,
        "left_out": left_out,
        "steps": [{"op": "import"}, {"op": "reference"}, {"op": "quantities"}, {"op": "placement"}, {"op": "subtract-box"}],
        "entries": entries,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write("{\n")
        for key in [k for k in manifest if k != "entries"]:
            f.write(f" {json.dumps(key)}: {json.dumps(manifest[key], ensure_ascii=False)},\n")
        f.write(' "entries": [\n')
        f.write(",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in entries))
        f.write("\n ]\n}\n")
    print(f"{len(entries)} files, {len(left_out)} left out -> {OUT}")


if __name__ == "__main__":
    main()
