"""Vertical fixtures from the bSI Alignment-atomic-testset (local use only; the repo has no license)."""
import json, os, sys, glob, re
import ifcopenshell
D = sys.argv[1]; OUT = sys.argv[2]

def load(path):
    txt = open(path, encoding="utf-8", errors="replace").read()
    txt = re.sub(r"FILE_SCHEMA\s*\(\s*\(\s*'IFC4X3[^']*'\s*\)\s*\)", "FILE_SCHEMA(('IFC4X3_ADD2'))", txt)
    return ifcopenshell.file.from_string(txt)

n = 0
for path in sorted(glob.glob(os.path.join(D, "GENERATED__VerticalAlignment_*.ifc"))):
    f = load(path); name = os.path.basename(path)[:-4]
    v = f.by_type("IfcAlignmentVertical")[0]
    design = []
    for rel in v.IsNestedBy:
        for s in rel.RelatedObjects:
            p = s.DesignParameters
            design.append({"kind": p.PredefinedType, "startDistAlong": p.StartDistAlong, "horizontalLength": p.HorizontalLength, "startHeight": p.StartHeight,
                           "startGradient": p.StartGradient, "endGradient": p.EndGradient, "radiusOfCurvature": p.RadiusOfCurvature})
    poly = None
    pf = path.replace("GENERATED__Vertical", "GENERATED__INDEXEDPOLYCURVE__Vertical")
    if os.path.exists(pf):
        pl = load(pf).by_type("IfcCartesianPointList3D")
        if pl: poly = [list(map(float, c)) for c in pl[0].CoordList]
    json.dump({"name": name, "design": design, "polyline": poly}, open(os.path.join(OUT, name + ".json"), "w"))
    n += 1
print(n, "files")
