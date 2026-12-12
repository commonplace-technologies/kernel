"""Reference measures for the `ifc` corpus suite, made with IfcOpenShell.

    python3 scripts/corpus/ifc-reference.py [<id> ...]

IfcOpenShell (LGPL-3.0) is run here, offline, by whoever refreshes the
references; it is never a dependency of the kernel or its packages, and only
the numbers it measured are committed, as OpenCASCADE's are for the STEP
suites. For each element with a body it writes the element's class, its
volume when its triangles close up (openings cut, in cubic meters, in world
coordinates), its triangle area and its box, and the net volume the file's own
quantity sets give it, where they do, to
test-models/corpus/ifc/reference/<id>.json.

Curved faces come out as triangles, so a reference volume of a curved
element is a little short of the exact one; the suite's step allows for it.
Needs `pip install ifcopenshell numpy`; CORPUS_CACHE as for the run.
"""

import json
import multiprocessing
import os
import sys
import time

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
# CORPUS_IFC_SUITE names another IFC suite (ifc-certification, ifc-validation …); the default is `ifc`.
SUITE_NAME = os.environ.get("CORPUS_IFC_SUITE", "ifc")
SUITE = os.path.join(ROOT, "test-models", "corpus", SUITE_NAME)
CACHE = os.path.join(os.environ.get("CORPUS_CACHE", os.path.join(os.path.expanduser("~"), ".cache", "kernel-corpus")), SUITE_NAME)
# Chords no further than 0.1 mm (or 0.1 mm in the file's unit, where the iterator misses the unit) from a curve, and no more than 2 degrees of arc each.
DEFLECTION = 0.0001
ANGULAR = 0.035


def measure(verts: np.ndarray, faces: np.ndarray):
    # About the element's own center: a building placed on a national grid sits millions of meters out, where the volume's sum of tetrahedra would cancel away its digits.
    tri = (verts - verts.mean(0))[faces]
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    area = float(np.linalg.norm(cross, axis=1).sum() / 2)
    # Closed when every edge is used once each way.
    edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    keys = edges[:, 0].astype(np.int64) * (len(verts) + 1) + edges[:, 1]
    rev = edges[:, 1].astype(np.int64) * (len(verts) + 1) + edges[:, 0]
    closed = len(faces) > 0 and np.array_equal(np.sort(keys), np.sort(rev)) and len(np.unique(keys)) == len(keys)
    volume = float(np.einsum("ij,ij->i", tri[:, 0], np.cross(tri[:, 1], tri[:, 2])).sum() / 6) if closed else None
    return area, volume


def reference(ident: str) -> dict:
    import ifcopenshell
    import ifcopenshell.geom
    import ifcopenshell.util.element
    import ifcopenshell.util.unit

    path = os.path.join(CACHE, ident + ".ifc")
    start = time.time()
    model = ifcopenshell.open(path)
    # The geometry iterator converts to meters by the length unit it finds
    # (unit_magnitude), and some files' units it does not find; the unit
    # utility reads them all. Scale by what the iterator left out.
    scale = ifcopenshell.util.unit.calculate_unit_scale(model)
    volume_scale = ifcopenshell.util.unit.calculate_unit_scale(model, "VOLUMEUNIT")
    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    settings.set("weld-vertices", True)
    settings.set("mesher-linear-deflection", DEFLECTION)
    settings.set("mesher-angular-deflection", ANGULAR)
    elements = {}
    failed = 0
    it = ifcopenshell.geom.iterator(settings, model, 1)
    if it.initialize():
        scale /= it.unit_magnitude()
        while True:
            shape = it.get()
            verts = np.array(shape.geometry.verts, dtype=float).reshape(-1, 3) * scale
            faces = np.array(shape.geometry.faces, dtype=np.int64).reshape(-1, 3)
            if len(faces):
                area, volume = measure(verts, faces)
                product = model.by_id(shape.id)
                entry = {"class": product.is_a(), "area": round(area, 9), "min": [round(x, 6) for x in verts.min(0)], "max": [round(x, 6) for x in verts.max(0)]}
                if volume is not None:
                    entry["volume"] = round(abs(volume), 12)
                # The net volume the authoring tool wrote in the element's quantity sets, if any.
                for qto in ifcopenshell.util.element.get_psets(product, qtos_only=True).values():
                    net = next((qto[k] for k in ("NetVolume", "Volume (Net)", "Net Volume") if k in qto), None)
                    if isinstance(net, (int, float)) and net > 0:
                        entry["netVolume"] = round(net * volume_scale, 12)
                        break
                elements[shape.guid] = entry
            if not it.next():
                break
    else:
        failed = 1
    return {"id": ident, "ifcopenshell": ifcopenshell.version, "deflection": DEFLECTION, "angular": ANGULAR, "failed": failed, "seconds": round(time.time() - start, 1), "elements": elements}


def write(ident: str) -> str:
    try:
        ref = reference(ident)
    except Exception as e:  # noqa: BLE001 - a file IfcOpenShell cannot read gets no reference
        return f"{ident}: {type(e).__name__}: {e}"
    out = os.path.join(SUITE, "reference", ident + ".json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        f.write("{\n")
        for key in [k for k in ref if k != "elements"]:
            f.write(f" {json.dumps(key)}: {json.dumps(ref[key])},\n")
        f.write(' "elements": {\n')
        f.write(",\n".join(f"  {json.dumps(g)}: {json.dumps(e)}" for g, e in sorted(ref["elements"].items())))
        f.write("\n }\n}\n")
    return f"{ident}: {len(ref['elements'])} elements, {ref['seconds']} s"


def main() -> None:
    manifest = json.load(open(os.path.join(SUITE, "manifest.json"), encoding="utf-8"))
    ids = sys.argv[1:] or [e["id"] for e in manifest["entries"]]
    with multiprocessing.Pool() as pool:
        for line in pool.imap_unordered(write, ids):
            print(line, flush=True)


if __name__ == "__main__":
    main()
