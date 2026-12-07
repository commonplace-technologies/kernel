#!/usr/bin/env python3
"""Build the occt-boolean suite's operands (test-models/corpus/README.md):

    git clone --depth 1 https://github.com/Open-Cascade-SAS/OCCT <dir>
    python scripts/corpus/occt-build.py <dir> --cache-only   # the nightly run: write the operands, keep the manifest
    python scripts/corpus/occt-build.py <dir> [--only <grid/case>]   # draw the manifest again, references included
    python scripts/corpus/occt-build.py <dir> --box-shells   # add the result's box and closed-shell count to each reference

OpenCASCADE's own Boolean tests (`tests/boolean/<grid>/<case>`) are DRAW
scripts. The ones that build both operands from primitives (no shape from
OCCT's data set, which cloud sessions cannot fetch) are replayed here with
OpenCASCADE (OCP):

  box, pcylinder, pcone, psphere, ptorus, copy, ttranslate, trotate,
  nurbsconvert; bop + bopcut | bopfuse | bopcommon | boptuc; bcut | bfuse |
  bcommon; checkprops -s / -v.

For each such case, the two operands are written to one STEP file (object
first, tool second) in the cache ($CORPUS_CACHE/occt-boolean/<grid>/<case>.step,
by default under ~/.cache/kernel-corpus),
and OpenCASCADE runs the same Boolean: its result's area, volume and
centroid (a DRAW unit read as a meter) are the case's
reference, its time the efficiency baseline, and the script's own
`checkprops` value is kept beside it. A script line this replay does not
know leaves the case out. The manifest is written to
test-models/corpus/occt-boolean/manifest.json; then
`CORPUS_WRITE=1 node scripts/corpus/run.mjs occt-boolean` records the kernel's
outcome of each.

OCCT is LGPL-2.1 with the OCCT exception; nothing it ships is committed,
only the manifest (case names, the commit, measured values).
"""
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from importlib.metadata import version
from pathlib import Path

from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert, BRepBuilderAPI_Transform
from OCP.BRep import BRep_Tool
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Bnd import Bnd_Box
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere, BRepPrimAPI_MakeTorus
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_RetDone
from OCP.Interface import Interface_Static
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "test-models" / "corpus" / "occt-boolean" / "manifest.json"
CACHE = Path(os.environ.get("CORPUS_CACHE", Path.home() / ".cache" / "kernel-corpus")) / "occt-boolean"
# A DRAW length unit is read as a meter: the operands are written scaled by 1000 in millimeters,
# and OpenCASCADE's measures of the unscaled shapes are then already in meters.
MM_PER_M = 1000.0
IGNORED = {"puts", "checkview", "dset", "erase", "smallview", "donly", "checknbshapes", "clear", "fit", "axo", "top", "front", "vinit", "vdisplay", "vfit", "vclear", "cpulimit"}
OPS = {"bopcut": "cut", "bopfuse": "fuse", "bopcommon": "common", "boptuc": "tuc", "bcut": "cut", "bfuse": "fuse", "bcommon": "common"}


class Unsupported(Exception):
    pass


def nums(tokens, n=None):
    try:
        v = [float(t) for t in tokens]
    except ValueError as e:
        raise Unsupported(f"non-numeric argument in {tokens}") from e
    if n is not None and len(v) not in (n if isinstance(n, tuple) else (n,)):
        raise Unsupported(f"{len(v)} arguments")
    return v


def count(shape, kind):
    e, n = TopExp_Explorer(shape, kind), 0
    while e.More():
        n += 1
        e.Next()
    return n


def parse(text):
    """The case's operands and Boolean, or Unsupported."""
    shapes, pending, op = {}, None, None
    checks = {}
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip() if not raw.lstrip().startswith("puts") else raw.strip()
        if not line:
            continue
        if "$" in line or "[" in line:
            if line.startswith(("checkview", "puts")):
                continue
            raise Unsupported("variables or command substitution")
        t = line.split()
        cmd, a = t[0], t[1:]
        if cmd in IGNORED:
            continue
        if cmd == "box":
            v = nums(a[1:], (3, 6))
            shapes[a[0]] = BRepPrimAPI_MakeBox(*v).Shape() if len(v) == 3 else BRepPrimAPI_MakeBox(gp_Pnt(*v[:3]), *v[3:]).Shape()
        elif cmd == "pcylinder":
            v = nums(a[1:], (2, 3))
            shapes[a[0]] = (BRepPrimAPI_MakeCylinder(v[0], v[1], math.radians(v[2])) if len(v) == 3 else BRepPrimAPI_MakeCylinder(v[0], v[1])).Shape()
        elif cmd == "pcone":
            v = nums(a[1:], (3, 4))
            shapes[a[0]] = (BRepPrimAPI_MakeCone(v[0], v[1], v[2], math.radians(v[3])) if len(v) == 4 else BRepPrimAPI_MakeCone(v[0], v[1], v[2])).Shape()
        elif cmd == "psphere":
            v = nums(a[1:], 1)
            shapes[a[0]] = BRepPrimAPI_MakeSphere(v[0]).Shape()
        elif cmd == "ptorus":
            v = nums(a[1:], 2)
            shapes[a[0]] = BRepPrimAPI_MakeTorus(v[0], v[1]).Shape()
        elif cmd == "copy":
            shapes[a[1]] = shapes[a[0]]
        elif cmd in ("ttranslate", "trotate"):
            k = 3 if cmd == "ttranslate" else 7
            names, v = a[:-k], nums(a[-k:])
            tr = gp_Trsf()
            if cmd == "ttranslate":
                tr.SetTranslation(gp_Vec(*v))
            else:
                tr.SetRotation(gp_Ax1(gp_Pnt(*v[:3]), gp_Dir(*v[3:6])), math.radians(v[6]))
            for n in names:
                shapes[n] = BRepBuilderAPI_Transform(shapes[n], tr, True).Shape()
        elif cmd == "nurbsconvert":
            shapes[a[1]] = BRepBuilderAPI_NurbsConvert(shapes[a[0]], True).Shape()
        elif cmd == "bop":
            pending = (a[0], a[1])
        elif cmd in ("bopcut", "bopfuse", "bopcommon", "boptuc"):
            if not pending:
                raise Unsupported(f"{cmd} without bop")
            op = (OPS[cmd], *pending)
        elif cmd in ("bcut", "bfuse", "bcommon"):
            op = (OPS[cmd], a[1], a[2])
        elif cmd == "checkprops":
            for flag, key in (("-s", "area"), ("-v", "volume")):
                if flag in a:
                    val = a[a.index(flag) + 1]
                    checks[key] = None if val == "empty" else float(val)
        elif cmd == "puts":
            continue
        else:
            raise Unsupported(f"command {cmd}")
    if not op:
        raise Unsupported("no Boolean")
    kind, x, y = op
    if x not in shapes or y not in shapes:
        raise Unsupported("operand not built")
    return kind, shapes[x], shapes[y], checks


def boolean(kind, obj, tool):
    if kind == "tuc":
        obj, tool = tool, obj
    return {"cut": BRepAlgoAPI_Cut, "tuc": BRepAlgoAPI_Cut, "fuse": BRepAlgoAPI_Fuse, "common": BRepAlgoAPI_Common}[kind](obj, tool).Shape()


def measure(shape):
    a, v = GProp_GProps(), GProp_GProps()
    BRepGProp.SurfaceProperties_s(shape, a, 1e-10)
    out = {"area": a.Mass()}
    if count(shape, TopAbs_SOLID):
        # The Gauss–Kronrod integration computes the center of mass only when
        # asked (CGFlag). Neither it nor the older VolumeProperties places it
        # right on every cut result (a box cut in two, bopcut_simple/A9, is
        # off by 3%), so the centroid is kept only where it agrees with a fine
        # tessellation's.
        BRepGProp.VolumePropertiesGK_s(shape, v, 1e-9, False, False, True, False)
        out["volume"] = v.Mass()
        if abs(out["volume"]) > 0:
            c = v.CentreOfMass()
            got = [c.X(), c.Y(), c.Z()]
            mesh = mesh_centroid(shape)
            if mesh is not None and math.dist(got, mesh) <= 1e-4 * bbox_diagonal(shape):
                out["centroid"] = got
    out.update(box_and_shells(shape))
    return out


def box_and_shells(shape):
    """The box of the faces and the number of closed shells, the run compares the shells with."""
    box = Bnd_Box()
    e = TopExp_Explorer(shape, TopAbs_FACE)
    while e.More():
        BRepBndLib.AddOptimal_s(e.Current(), box, False, False)
        e.Next()
    out = {}
    if not box.IsVoid():
        lo, hi = box.CornerMin(), box.CornerMax()
        out["bbox"] = [[lo.X(), lo.Y(), lo.Z()], [hi.X(), hi.Y(), hi.Z()]]
    shells = []
    e = TopExp_Explorer(shape, TopAbs_SHELL)
    while e.More():
        if not any(e.Current().IsSame(x) for x in shells):
            shells.append(e.Current())
        e.Next()
    out["shells"] = sum(1 for sh in shells if BRep_Tool.IsClosed_s(sh))
    return out


def bbox_diagonal(shape):
    b = Bnd_Box()
    BRepBndLib.Add_s(shape, b)
    return b.CornerMin().Distance(b.CornerMax())


def mesh_centroid(shape):
    """The volume centroid of a fine tessellation (divergence theorem over its triangles)."""
    BRepMesh_IncrementalMesh(shape, 1e-4 * bbox_diagonal(shape), False, 0.05, True)
    vol, acc = 0.0, [0.0, 0.0, 0.0]
    e = TopExp_Explorer(shape, TopAbs_FACE)
    while e.More():
        face = TopoDS.Face(e.Current())
        e.Next()
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is None:
            return None
        tr = loc.Transformation()
        rev = face.Orientation() == TopAbs_REVERSED
        for i in range(1, tri.NbTriangles() + 1):
            n1, n2, n3 = tri.Triangle(i).Get()
            if rev:
                n2, n3 = n3, n2
            a, b, c = ([q.X(), q.Y(), q.Z()] for q in (tri.Node(n).Transformed(tr) for n in (n1, n2, n3)))
            v6 = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
            vol += v6
            for k in range(3):
                acc[k] += v6 * (a[k] + b[k] + c[k]) / 4
    return [x / vol for x in acc] if vol else None


def one(script: Path, step: Path, write_only=False):
    kind, obj, tool, checks = parse(script.read_text(errors="replace"))
    Interface_Static.SetCVal_s("write.step.unit", "MM")
    w = STEPControl_Writer()
    scale = gp_Trsf()
    scale.SetScale(gp_Pnt(0, 0, 0), MM_PER_M)
    for s in (obj, tool):
        w.Transfer(BRepBuilderAPI_Transform(s, scale, True).Shape(), STEPControl_AsIs)
    step.parent.mkdir(parents=True, exist_ok=True)
    if w.Write(str(step)) != IFSelect_RetDone:
        raise RuntimeError("OpenCASCADE could not write the operands")
    # The header's timestamp is the only thing that differs between two writes: fix it, so the file's sha256 holds.
    text = step.read_text()
    step.write_text(re.sub(r"(FILE_NAME\('[^']*',')[^']*'", r"\g<1>2000-01-01T00:00:00'", text, count=1))
    if write_only:
        return {"kind": kind}
    t0 = time.perf_counter()
    r = boolean(kind, obj, tool)
    ms = (time.perf_counter() - t0) * 1000
    faces = count(r, TopAbs_FACE)
    res = measure(r) if faces else {"area": 0.0}
    return {"kind": kind, "checks": checks, "result": res, "faces": faces, "solids": count(r, TopAbs_SOLID), "ms": round(ms, 1)}


def result_box_shells(script: Path):
    """The box and closed-shell count of the Boolean's result, the operands as the script builds them (nothing written)."""
    kind, obj, tool, _ = parse(script.read_text(errors="replace"))
    return box_and_shells(boolean(kind, obj, tool))


def box_shells(occt: Path):
    """Add the result's box and closed-shell count to every step reference that lacks them; the other values stay as they are."""
    manifest = json.loads(MANIFEST.read_text())
    todo = [(e, s) for e in manifest["entries"] for s in e.get("steps", []) if s.get("reference") and not ("bbox" in s["reference"] and "shells" in s["reference"])]

    def run(job):
        e, _ = job
        script = occt / "tests" / "boolean" / e["file"].removesuffix(".step")
        try:
            r = subprocess.run([sys.executable, __file__, "--one-box-shells", str(script)], capture_output=True, text=True, timeout=300)
            return job, (json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else None)
        except subprocess.TimeoutExpired:
            return job, None

    added = 0
    with ThreadPoolExecutor(max_workers=os.cpu_count() or 2) as pool:
        for (e, step), got in pool.map(run, todo):
            if got is None:
                print(f"{e['id']}: OpenCASCADE failed; reference kept without a box", file=sys.stderr)
                continue
            ref = step["reference"]
            step["reference"] = {**{k: v for k, v in ref.items() if k not in ("rel", "from")}, **got, "rel": ref["rel"], "from": ref["from"]}
            added += 1
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"occt-boolean: box and shells added to {added} of {len(todo)} references", file=sys.stderr)


def cache_only(occt: Path):
    """Write the operands of every manifest entry not in the cache yet, and check each against its pinned sha256 (the nightly run)."""
    manifest = json.loads(MANIFEST.read_text())
    cache = CACHE

    def run(e):
        step = cache / e["file"]
        made = False
        if not step.exists():
            script = occt / "tests" / "boolean" / e["file"].removesuffix(".step")
            r = subprocess.run([sys.executable, "-I", __file__, "--write", str(script), str(step)], capture_output=True, text=True, timeout=300)
            if r.returncode != 0:
                return e, False, (r.stderr.strip().splitlines() or ["failed"])[-1]
            made = True
        got = hashlib.sha256(step.read_bytes()).hexdigest()
        if got != e["sha256"]:
            step.unlink()
            return e, made, f"sha256 {got} is not the pinned {e['sha256']} (another OpenCASCADE version?); removed"
        return e, made, None

    made = bad = 0
    with ThreadPoolExecutor(max_workers=os.cpu_count() or 2) as pool:
        for e, wrote, err in pool.map(run, manifest["entries"]):
            made += wrote
            if err:
                print(f"{e['id']}: {err}", file=sys.stderr)
                bad += 1
    print(f"occt-boolean: {made} written, {len(manifest['entries']) - bad} of {len(manifest['entries'])} ready", file=sys.stderr)
    sys.exit(1 if bad else 0)


def main():
    args = sys.argv[1:]
    if args[:1] == ["--write"]:
        print(json.dumps(one(Path(args[1]), Path(args[2]), write_only=True)))
        return
    if args[:1] == ["--one"]:
        print(json.dumps(one(Path(args[1]), Path(args[2]))))
        return
    if args[:1] == ["--one-box-shells"]:
        print(json.dumps(result_box_shells(Path(args[1]))))
        return
    occt = Path(args[0])
    if "--cache-only" in args:
        return cache_only(occt)
    if "--box-shells" in args:
        return box_shells(occt)
    only = args[args.index("--only") + 1] if "--only" in args else None
    commit = subprocess.run(["git", "-C", str(occt), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    cache = CACHE
    tests = occt / "tests" / "boolean"
    old = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {"entries": []}
    keep = {e["id"]: e for e in old["entries"]}
    entries, skipped = [], {}
    jobs = []
    for grid in sorted(p for p in tests.iterdir() if p.is_dir()):
        for script in sorted(p for p in grid.iterdir() if p.is_file() and p.name not in ("begin", "end", "parse.rules")):
            cid = f"{grid.name}/{script.name}"
            if only and cid != only:
                continue
            text = script.read_text(errors="replace")
            if "locate_data_file" in text:
                skipped["needs OCCT's data set"] = skipped.get("needs OCCT's data set", 0) + 1
                continue
            try:
                parse(text)
            except Unsupported as e:
                reason = re.sub(r"\[.*", "", str(e))[:60]
                skipped[reason] = skipped.get(reason, 0) + 1
                continue
            jobs.append((cid, grid, script, text, cache / grid.name / f"{script.name}.step"))

    def run(job):
        cid, grid, script, text, step = job
        try:
            r = subprocess.run([sys.executable, __file__, "--one", str(script), str(step)], capture_output=True, text=True, timeout=300)
            if r.returncode != 0:
                raise RuntimeError((r.stderr.strip().splitlines() or [f"exited {r.returncode}"])[-1])
            return job, json.loads(r.stdout.strip().splitlines()[-1]), None  # OpenCASCADE writes its own messages to stdout first
        except (subprocess.TimeoutExpired, RuntimeError) as e:
            return job, None, e

    with ThreadPoolExecutor(max_workers=os.cpu_count() or 2) as pool:
        for (cid, grid, script, text, step), got, err in pool.map(run, jobs):
            if err is not None:
                why = "timed out" if isinstance(err, subprocess.TimeoutExpired) else str(err)[:50]
                skipped[f"OpenCASCADE failed: {why}"] = skipped.get(f"OpenCASCADE failed: {why}", 0) + 1
                continue
            sha = subprocess.run(["sha256sum", str(step)], capture_output=True, text=True).stdout.split()[0]
            todo = [m.group(1) for m in re.finditer(r'puts\s+"TODO\s+([^"]*)"', text)]
            empty = got["faces"] == 0
            ref = None if empty else {**got["result"], "rel": 1e-6, "from": f"OpenCASCADE (cadquery-ocp {version('cadquery-ocp')}) {got['kind']} of the same operands"}
            entries.append({
                "id": cid.replace("/", "-"), "file": f"{grid.name}/{script.name}.step", "kind": "step", "sha256": sha,
                "license": "LGPL-2.1 with the OCCT exception (the script); operands written by OpenCASCADE",
                "attribution": f"OCCT tests/boolean/{cid} at {commit[:12]}",
                "tags": [grid.name, got["kind"], *(["occt-todo"] if todo else []), *(["empty-result"] if empty else [])],
                # The reference is the Boolean's result, so it goes on the step, not on the read.
                "steps": [{"op": "boolean", "kind": got["kind"], **({"expectEmpty": True} if empty else {"reference": ref})}],
                # The script's own checkprops values (DRAW units, read as meters), beside OpenCASCADE's measure today.
                "oracle": {"solids": got["solids"], "faces": got["faces"], "ms": got["ms"], "checkprops": got["checks"], **({"todo": todo} if todo else {})},
            })
            print(f"{cid}: {got['kind']}, {got['faces']} faces, {got['ms']} ms", file=sys.stderr)
    if only:
        entries = [e for e in keep.values() if e["id"] not in {x["id"] for x in entries}] + entries
        entries.sort(key=lambda e: e["id"])
    manifest = {
        "suite": "occt-boolean",
        "title": "OpenCASCADE Boolean tests (primitive operands)",
        "homepage": "https://github.com/Open-Cascade-SAS/OCCT/tree/master/tests/boolean",
        "occtCommit": commit,
        "ocp": f"cadquery-ocp=={version('cadquery-ocp')}",
        "license": "OCCT is LGPL-2.1 with the OCCT exception. The scripts are replayed with OpenCASCADE and their operands written to STEP in the cache; nothing of OCCT is committed.",
        "sample": {
            "script": "scripts/corpus/occt-build.py", "seed": 0, "size": len(entries), "drawn": time.strftime("%Y-%m-%d"),
            "notes": f"OCCT {commit}: every tests/boolean case whose operands are primitives. Left out: " + "; ".join(f"{k} ({v})" for k, v in sorted(skipped.items(), key=lambda kv: -kv[1])) + ".",
        },
        "generator": "python scripts/corpus/occt-build.py <OCCT checkout>",
        "steps": [],
        "entries": entries,
    }
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"occt-boolean: {len(entries)} cases; left out {sum(skipped.values())}", file=sys.stderr)


if __name__ == "__main__":
    main()
