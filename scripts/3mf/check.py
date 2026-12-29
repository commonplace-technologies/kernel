"""Independent check of the 3MF files kernel-3mf writes, with lib3mf.

`packages/kernel-3mf/src/threeMfApi.test.ts`, run with THREE_MF_CHECK_DIR
set, leaves each file it writes (NAME.3mf) beside what it should hold
(NAME.json). This reads every file with lib3mf
(https://github.com/3MFConsortium/lib3mf, BSD-2-Clause), the 3MF
Consortium's reference implementation, which shares no code with the
kernel, in its strict mode, and checks that:

1. it reads with no warnings;
2. the model states the unit it should;
3. the build places each part once, in order, each a mesh object with the
   name, type and triangle count it should have;
4. a `model` part is manifold and oriented by lib3mf's own test, and
   encloses the volume it should, computed here from lib3mf's vertices;
5. the base materials carry the display colors they should, and each
   triangle of a part takes the color it should, as lib3mf resolves its
   material (the triangle's own, or else its part's).

Usage: python scripts/3mf/check.py DIR
"""
import json
import sys
from pathlib import Path

import lib3mf

UNITS = {
    lib3mf.ModelUnit.MicroMeter: "micron", lib3mf.ModelUnit.MilliMeter: "millimeter",
    lib3mf.ModelUnit.CentiMeter: "centimeter", lib3mf.ModelUnit.Inch: "inch",
    lib3mf.ModelUnit.Foot: "foot", lib3mf.ModelUnit.Meter: "meter",
}
TYPES = {lib3mf.ObjectType.Model: "model", lib3mf.ObjectType.Surface: "surface",
         lib3mf.ObjectType.Support: "support", lib3mf.ObjectType.SolidSupport: "solidsupport",
         lib3mf.ObjectType.Other: "other"}
# lib3mf keeps vertices as 32-bit floats, so the volume it reads agrees to float32 precision.
VOLUME_REL = 1e-6


def volume(mesh):
    verts = mesh.GetVertices()
    six = 0.0
    for t in mesh.GetTriangleIndices():
        a, b, c = (verts[i].Coordinates for i in t.Indices)
        six += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
    return six / 6


def check(path: Path, expected: dict) -> None:
    wrapper = lib3mf.get_wrapper()
    model = wrapper.CreateModel()
    reader = model.QueryReader("3mf")
    reader.SetStrictModeActive(True)
    reader.ReadFromFile(str(path))
    warnings = [reader.GetWarning(i) for i in range(reader.GetWarningCount())]
    if warnings:
        raise AssertionError(f"lib3mf warnings: {warnings}")
    unit = UNITS[model.GetUnit()]
    if unit != expected["unit"]:
        raise AssertionError(f"unit {unit}, not {expected['unit']}")
    items = model.GetBuildItems()
    parts = []
    while items.MoveNext():
        item = items.GetCurrent()
        obj = item.GetObjectResource()
        if not obj.IsMeshObject():
            raise AssertionError("a build item is not a mesh object")
        parts.append(model.GetMeshObjectByID(obj.GetResourceID()))
    if len(parts) != len(expected["parts"]):
        raise AssertionError(f"{len(parts)} parts, not {len(expected['parts'])}")
    for mesh, want in zip(parts, expected["parts"]):
        where = f"part {want['name']!r}"
        if mesh.GetName() != want["name"]:
            raise AssertionError(f"{where}: named {mesh.GetName()!r}")
        kind = TYPES[mesh.GetType()]
        if kind != want["type"]:
            raise AssertionError(f"{where}: type {kind}, not {want['type']}")
        if mesh.GetTriangleCount() != want["triangles"]:
            raise AssertionError(f"{where}: {mesh.GetTriangleCount()} triangles, not {want['triangles']}")
        if kind == "model":
            if not mesh.IsManifoldAndOriented():
                raise AssertionError(f"{where}: not manifold and oriented")
            v = volume(mesh)
            if abs(v - want["volume"]) > VOLUME_REL * abs(want["volume"]):
                raise AssertionError(f"{where}: volume {v}, not {want['volume']}")
        if "triangleColors" in want:
            counts = {}
            for i in range(mesh.GetTriangleCount()):
                p = mesh.GetTriangleProperties(i)
                if p.ResourceID == 0:
                    key = "none"
                else:
                    c = model.GetBaseMaterialGroupByID(p.ResourceID).GetDisplayColor(p.PropertyIDs[0])
                    key = f"#{c.Red:02X}{c.Green:02X}{c.Blue:02X}"
                counts[key] = counts.get(key, 0) + 1
            if counts != want["triangleColors"]:
                raise AssertionError(f"{where}: triangle colors {counts}, not {want['triangleColors']}")
    colors = []
    groups = model.GetBaseMaterialGroups()
    while groups.MoveNext():
        group = model.GetBaseMaterialGroupByID(groups.GetCurrent().GetResourceID())
        for pid in group.GetAllPropertyIDs():
            c = group.GetDisplayColor(pid)
            colors.append(f"#{c.Red:02X}{c.Green:02X}{c.Blue:02X}")
    if colors != expected["colors"]:
        raise AssertionError(f"colors {colors}, not {expected['colors']}")


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    files = sorted(Path(sys.argv[1]).glob("*.3mf"))
    if not files:
        print(f"check.py: no .3mf files in {sys.argv[1]}")
        return 1
    failed = 0
    for path in files:
        try:
            check(path, json.loads(path.with_suffix(".json").read_text()))
            print(f"ok    {path.name}")
        except Exception as e:  # noqa: BLE001 — report every file, then fail
            failed += 1
            print(f"FAIL  {path.name}: {e}")
    print(f"check.py: {len(files) - failed} of {len(files)} files pass lib3mf {'.'.join(map(str, lib3mf.get_wrapper().GetLibraryVersion()[:3]))}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
