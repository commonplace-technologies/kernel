"""Independent check of the DXF files kernel-dxf writes, with ezdxf.

`packages/kernel-dxf/src/dxf.test.ts`, run with DXF_CHECK_DIR set, leaves
each file it writes (NAME.dxf) beside the drawing it should hold
(NAME.json). This reads every file with ezdxf (https://ezdxf.mozman.at,
MIT), a reader that shares no code with the kernel, and checks that:

1. it reads in ezdxf's strict reader and its auditor finds no errors;
2. the version is AutoCAD 2000 (AC1015) and $INSUNITS the drawing's unit;
3. model space holds the drawing's entities in order, each of the type
   it should be, on its layer, with the same defining numbers;
4. each curve starts and ends, by ezdxf's own construction tools, where
   the drawing says it does.

Usage: python scripts/dxf/check.py DIR
"""
import json
import math
import sys
from pathlib import Path

import ezdxf
from ezdxf.lldxf.encoding import decode_dxf_unicode

TOL = 1e-9
INSUNITS = {"unitless": 0, "in": 1, "ft": 2, "mm": 4, "cm": 5, "m": 6}
TYPE = {"line": "LINE", "circle": "CIRCLE", "arc": "ARC", "ellipse": "ELLIPSE",
        "spline": "SPLINE", "polyline": "LWPOLYLINE", "text": "TEXT"}


def close(a, b, what, scale=1.0):
    if abs(a - b) > TOL * max(1.0, scale):
        raise AssertionError(f"{what}: {a} != {b}")


def close_pt(p, q, what, scale=1.0):
    close(p[0], q[0], what + " x", scale)
    close(p[1], q[1], what + " y", scale)


def check_entity(e, want, i):
    where = f"entity {i} ({want['kind']})"
    want_type = "MTEXT" if want["kind"] == "text" and "\n" in want["text"] else TYPE[want["kind"]]
    if e.dxftype() != want_type:
        raise AssertionError(f"{where}: ezdxf read a {e.dxftype()}")
    if e.dxf.layer != want["layer"]:
        raise AssertionError(f"{where}: layer {e.dxf.layer}, not {want['layer']}")
    k = want["kind"]
    if k == "line":
        close_pt(e.dxf.start, want["from"], where + " start")
        close_pt(e.dxf.end, want["to"], where + " end")
    elif k in ("circle", "arc"):
        close_pt(e.dxf.center, want["center"], where + " center")
        close(e.dxf.radius, want["radius"], where + " radius")
        if k == "arc":
            c, r = want["center"], want["radius"]
            a0, a1 = math.radians(want["startDegrees"]), math.radians(want["endDegrees"])
            close_pt(e.start_point, (c[0] + r * math.cos(a0), c[1] + r * math.sin(a0)), where + " start point", r)
            close_pt(e.end_point, (c[0] + r * math.cos(a1), c[1] + r * math.sin(a1)), where + " end point", r)
    elif k == "ellipse":
        close_pt(e.dxf.center, want["center"], where + " center")
        close_pt(e.dxf.major_axis, want["majorAxis"], where + " major axis")
        close(e.dxf.ratio, want["ratio"], where + " ratio")
        c, m, r = want["center"], want["majorAxis"], want["ratio"]
        for t, p in ((want["startParam"], e.start_point), (want["endParam"], e.end_point)):
            q = (c[0] + math.cos(t) * m[0] - math.sin(t) * m[1] * r, c[1] + math.cos(t) * m[1] + math.sin(t) * m[0] * r)
            close_pt(p, q, where + f" point at {t}", math.hypot(*m))
    elif k == "spline":
        if e.dxf.degree != want["degree"]:
            raise AssertionError(f"{where}: degree {e.dxf.degree}")
        knots = list(e.knots)
        if len(knots) != len(want["knots"]):
            raise AssertionError(f"{where}: {len(knots)} knots")
        for a, b in zip(knots, want["knots"]):
            close(a, b, where + " knot")
        pts = list(e.control_points)
        if len(pts) != len(want["controls"]):
            raise AssertionError(f"{where}: {len(pts)} controls")
        for a, b in zip(pts, want["controls"]):
            close_pt(a, b, where + " control")
        w = list(e.weights)
        if "weights" in want:
            for a, b in zip(w, want["weights"]):
                close(a, b, where + " weight")
        elif w and any(x != 1 for x in w):
            raise AssertionError(f"{where}: weighted, should not be")
        # A clamped spline starts and ends on its end controls.
        curve = e.construction_tool()
        close_pt(curve.point(curve.max_t * 0), want["controls"][0], where + " start")
        close_pt(curve.point(curve.max_t), want["controls"][-1], where + " end")
    elif k == "polyline":
        pts = list(e.get_points("xyb"))
        if len(pts) != len(want["points"]):
            raise AssertionError(f"{where}: {len(pts)} points")
        bulges = want.get("bulges") or [0] * len(pts)
        for (x, y, b), p, wb in zip(pts, want["points"], bulges):
            close_pt((x, y), p, where + " point")
            close(b, wb, where + " bulge")
        if bool(e.closed) != want["closed"]:
            raise AssertionError(f"{where}: closed {e.closed}")
    elif k == "text" and "\n" in want["text"]:
        # Text of more than one line is MTEXT, attached by its middle center.
        close_pt(e.dxf.insert, want["at"], where + " at")
        close(e.dxf.char_height, want["height"], where + " height")
        if e.dxf.attachment_point != 5:
            raise AssertionError(f"{where}: attachment {e.dxf.attachment_point}")
        d = e.dxf.text_direction
        close(math.atan2(d[1], d[0]), math.radians(want["degrees"]), where + " angle")
        got = decode_dxf_unicode(e.plain_text(split=False, fast=False))
        for code, ch in (("%%d", "\u00b0"), ("%%p", "\u00b1"), ("%%c", "\u00d8"), ("%%%", "%")):
            got = got.replace(code, ch)
        if got != want["text"]:
            raise AssertionError(f"{where}: text {got!r}")
    elif k == "text":
        close_pt(e.dxf.align_point, want["at"], where + " at")
        close(e.dxf.height, want["height"], where + " height")
        close(math.radians(e.dxf.rotation), math.radians(want["degrees"]), where + " angle")
        # AutoCAD reads `\\U+XXXX` in any string from AutoCAD 2000 on; ezdxf leaves it to the caller.
        got = decode_dxf_unicode(e.plain_text())
        if got != want["text"]:
            raise AssertionError(f"{where}: text {got!r}")


def check(dxf_path: Path):
    want = json.loads(dxf_path.with_suffix(".json").read_text())
    doc = ezdxf.readfile(dxf_path)
    auditor = doc.audit()
    if auditor.has_errors:
        raise AssertionError("audit: " + "; ".join(str(e.message) for e in auditor.errors))
    if doc.dxfversion != "AC1015":
        raise AssertionError(f"version {doc.dxfversion}")
    if doc.header.get("$INSUNITS") != INSUNITS[want["units"]]:
        raise AssertionError(f"$INSUNITS {doc.header.get('$INSUNITS')}")
    for layer in want["layers"]:
        got = doc.layers.get(layer["name"])
        if got.dxf.color != layer.get("color", 7) or got.dxf.linetype.lower() != layer.get("lineType", "Continuous").lower():
            raise AssertionError(f"layer {layer['name']}: color {got.dxf.color}, line type {got.dxf.linetype}")
    entities = list(doc.modelspace())
    if len(entities) != len(want["entities"]):
        raise AssertionError(f"{len(entities)} entities, not {len(want['entities'])}")
    for i, (e, w) in enumerate(zip(entities, want["entities"])):
        check_entity(e, w, i)
    return len(entities), auditor.has_fixes


def main():
    folder = Path(sys.argv[1])
    files = sorted(folder.glob("*.dxf"))
    if not files:
        print(f"no DXF files in {folder}")
        sys.exit(1)
    failed = 0
    for f in files:
        try:
            n, fixes = check(f)
            print(f"ok    {f.name}: {n} entities{' (ezdxf fixed something)' if fixes else ''}")
        except Exception as ex:  # noqa: BLE001 - report every file
            failed += 1
            print(f"FAIL  {f.name}: {ex}")
    print(f"ezdxf {ezdxf.__version__}: {len(files) - failed} of {len(files)} files pass")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
