"""Fixtures from the bSI Alignment-atomic-testset (local use only; the repo has no license)."""
import json, os, sys, glob, math
import numpy as np
import ifcopenshell, ifcopenshell.geom
W = ifcopenshell.ifcopenshell_wrapper
D = sys.argv[1]; OUT = sys.argv[2]
st = ifcopenshell.geom.settings()

def opt(v): return None if v is None else float(v)

def placement2(p):
    if p is None: return None
    loc = list(p.Location.Coordinates)[:2]
    d = p.RefDirection.DirectionRatios if p.RefDirection else (1.0, 0.0)
    return {"location": loc, "direction": math.atan2(d[1], d[0])}

def measure(m):
    t = m.is_a()
    return {"kind": "parameter", "parameter": m.wrappedValue} if t == "IfcParameterValue" else {"kind": "length", "length": m.wrappedValue}

def parent(c):
    t = c.is_a()
    if t == "IfcLine":
        d = c.Dir.Orientation.DirectionRatios; m = c.Dir.Magnitude
        return {"kind": "line", "point": list(c.Pnt.Coordinates)[:2], "direction": [d[0]*m, d[1]*m]}
    pos = placement2(c.Position)
    if t == "IfcCircle": return {"kind": "circle", "position": pos, "radius": c.Radius}
    if t == "IfcClothoid": return {"kind": "clothoid", "position": pos, "clothoidConstant": c.ClothoidConstant}
    if t == "IfcSecondOrderPolynomialSpiral": return {"kind": "polynomialSpiral", "position": pos, "terms": [opt(c.ConstantTerm), opt(c.LinearTerm), opt(c.QuadraticTerm)]}
    if t == "IfcThirdOrderPolynomialSpiral": return {"kind": "polynomialSpiral", "position": pos, "terms": [opt(c.ConstantTerm), opt(c.LinearTerm), opt(c.QuadraticTerm), opt(c.CubicTerm)]}
    if t == "IfcSeventhOrderPolynomialSpiral": return {"kind": "polynomialSpiral", "position": pos, "terms": [opt(getattr(c, a)) for a in ["ConstantTerm","LinearTerm","QuadraticTerm","CubicTerm","QuarticTerm","QuinticTerm","SexticTerm","SepticTerm"]]}
    if t == "IfcCosineSpiral": return {"kind": "cosineSpiral", "position": pos, "cosineTerm": c.CosineTerm, "constantTerm": opt(c.ConstantTerm)}
    if t == "IfcSineSpiral": return {"kind": "sineSpiral", "position": pos, "sineTerm": c.SineTerm, "linearTerm": opt(c.LinearTerm), "constantTerm": opt(c.ConstantTerm)}
    if t == "IfcPolynomialCurve": return {"kind": "polynomialCurve", "position": pos, "coefficientsX": list(c.CoefficientsX), "coefficientsY": list(c.CoefficientsY)}
    raise Exception(t)

import re
def load(path):
    txt = open(path, encoding="utf-8", errors="replace").read()
    txt = re.sub(r"FILE_SCHEMA\s*\(\s*\(\s*'IFC4X3[^']*'\s*\)\s*\)", "FILE_SCHEMA(('IFC4X3_ADD2'))", txt)
    return ifcopenshell.file.from_string(txt)

def ios_eval(seg, us):
    try:
        fi = W.function_item_evaluator(st, W.map_shape(st, seg))
        out = []
        for u in us:
            m = np.array(fi.evaluate(u))
            out.append([u, m[0][3], m[1][3], math.atan2(m[1][0], m[0][0])])
        return out
    except Exception as e:
        return None

n = 0
for path in sorted(glob.glob(os.path.join(D, "GENERATED__HorizontalAlignment_*.ifc"))):
    f = load(path)
    name = os.path.basename(path)[:-4]
    h = f.by_type("IfcAlignmentHorizontal")[0]
    design = []
    for rel in h.IsNestedBy:
        for s in rel.RelatedObjects:
            p = s.DesignParameters
            design.append({"kind": p.PredefinedType, "start": list(p.StartPoint.Coordinates), "startDirection": p.StartDirection,
                           "startRadius": p.StartRadiusOfCurvature, "endRadius": p.EndRadiusOfCurvature, "length": p.SegmentLength,
                           "gravityCenterLineHeight": opt(p.GravityCenterLineHeight)})
    cant = None
    for c in f.by_type("IfcAlignmentCant"):
        cs = []
        for rel in c.IsNestedBy:
            for sg in rel.RelatedObjects:
                p = sg.DesignParameters
                cs.append({"kind": p.PredefinedType, "startDistAlong": p.StartDistAlong, "horizontalLength": p.HorizontalLength,
                           "startCantLeft": p.StartCantLeft, "endCantLeft": opt(p.EndCantLeft), "startCantRight": p.StartCantRight, "endCantRight": opt(p.EndCantRight)})
        cant = {"railHeadDistance": c.RailHeadDistance, "segments": cs}
    # IfcOpenShell 0.9's own mapping of each design segment, and its evaluation of what it maps to.
    from ifcopenshell.api.alignment._map_alignment_horizontal_segment import _map_alignment_horizontal_segment
    mapped = []
    for rel in h.IsNestedBy:
        for sg in rel.RelatedObjects:
            if sg.DesignParameters.SegmentLength == 0: continue
            try:
                out = [m for m in _map_alignment_horizontal_segment(f, sg) if m is not None]
            except Exception as e:
                mapped.append({"error": str(e)}); continue
            for m in out:
                L = abs(m.SegmentLength.wrappedValue)
                mapped.append({"placement": placement2(m.Placement), "segmentStart": measure(m.SegmentStart), "segmentLength": measure(m.SegmentLength),
                               "parentCurve": parent(m.ParentCurve), "ios": ios_eval(m, [L * k / 10 for k in range(11)])})
    cc = [c for c in f.by_type("IfcCompositeCurve") if not c.is_a("IfcGradientCurve") and not c.is_a("IfcSegmentedReferenceCurve")][0]
    segs = []
    for s in cc.Segments:
        segs.append({"placement": placement2(s.Placement), "segmentStart": measure(s.SegmentStart), "segmentLength": measure(s.SegmentLength),
                     "parentCurve": parent(s.ParentCurve), "ios": None})
    # IfcOpenShell's own evaluation of each segment, by length (it treats parameter values as lengths).
    for s, js in zip(cc.Segments, segs):
        L = abs(s.SegmentLength.wrappedValue)
        js["ios"] = ios_eval(s, [L * k / 10 for k in range(11)]) if L > 0 else None
    poly = None
    pf = path.replace("GENERATED__Horizontal", "GENERATED__INDEXEDPOLYCURVE__Horizontal")
    if os.path.exists(pf):
        g = load(pf)
        pl = g.by_type("IfcCartesianPointList2D")
        if pl: poly = [list(map(float, c)) for c in pl[0].CoordList]
    json.dump({"name": name, "design": design, "curveSegments": segs, "polyline": poly, "cant": cant, "iosMapped": mapped}, open(os.path.join(OUT, name + ".json"), "w"))
    n += 1
print(n, "files")
