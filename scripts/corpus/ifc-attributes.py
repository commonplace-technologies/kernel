"""Reference attributes for the `ifc` corpus suite, read with IfcOpenShell.

    python3 scripts/corpus/ifc-attributes.py [<id> ...]
    python3 scripts/corpus/ifc-attributes.py --show <id> <GlobalId>

IfcOpenShell (LGPL-3.0) is run here, offline, by whoever refreshes the
references; it is never a dependency of the kernel or its packages, and only
digests of what it read are committed. For every product in a file (each
`IfcProduct`, by GlobalId) it reads six things through IfcOpenShell's own
parser and inverse attributes, puts each in a canonical form, and writes the
first 8 hex digits of each one's SHA-1 to
test-models/corpus/ifc/attributes/<id>.json, empty where there is nothing
(a product with nothing in any of the six is listed under `empty`):

    psets       its property sets (IfcPropertySet), its type's first and
                then its own over them, as {set: {property: value}}
    qtos        its quantity sets (IfcElementQuantity), the same way
    materials   the materials of its own material association, else its
                type's (a set or a usage read through to its materials)
    type        its type's GlobalId
    container   the spatial structure it is contained in, directly or
                through what it is part of (its GlobalId)
    classes     its own classification references' codes, sorted

The `attributes` step (scripts/corpus/ifc.ts) makes the same forms from the
kernel's IfcDocument lookups and compares the digests. `--show` prints one
product's forms, to see a disagreement. Needs `pip install ifcopenshell`;
CORPUS_CACHE as for the run.
"""

import hashlib
import json
import math
import multiprocessing
import os
import re
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
# CORPUS_IFC_SUITE names another IFC suite (ifc-certification, ifc-validation …); the default is `ifc`.
SUITE_NAME = os.environ.get("CORPUS_IFC_SUITE", "ifc")
SUITE = os.path.join(ROOT, "test-models", "corpus", SUITE_NAME)
CACHE = os.path.join(os.environ.get("CORPUS_CACHE", os.path.join(os.path.expanduser("~"), ".cache", "kernel-corpus")), SUITE_NAME)
FACETS = ["psets", "qtos", "materials", "type", "container", "classes"]


def canon(v):
    """A value in the form both sides write: numbers in millionths, rounded half up; past 1e9, six-digit scientific."""
    if v is None or isinstance(v, (bool, str)):
        return v
    if isinstance(v, (int, float)):
        if abs(v) >= 1e9:
            return re.sub(r"e([+-])0*(\d)", r"e\1\2", "%.6e" % v)
        return int(math.floor(v * 1e6 + 0.5))
    if isinstance(v, (list, tuple)):
        return [canon(x) for x in v]
    if isinstance(v, dict):
        return {k: canon(x) for k, x in v.items()}
    return str(v)


def wrapped(v):
    if v is None:
        return None
    w = v.wrappedValue
    # IfcLogical's unknown is no value.
    if v.is_a("IfcLogical") and not isinstance(w, bool):
        return None
    return w


def properties(props, depth=0):
    out = {}
    for p in props or []:
        if p.is_a("IfcPropertySingleValue"):
            out[p.Name] = wrapped(p.NominalValue)
        elif p.is_a("IfcPropertyEnumeratedValue"):
            out[p.Name] = [wrapped(x) for x in p.EnumerationValues] if p.EnumerationValues else []
        elif p.is_a("IfcPropertyListValue"):
            out[p.Name] = [wrapped(x) for x in p.ListValues] if p.ListValues else []
        elif p.is_a("IfcPropertyBoundedValue"):
            out[p.Name] = "bounded"
        elif p.is_a("IfcPropertyTableValue"):
            out[p.Name] = "table"
        elif p.is_a("IfcPropertyReferenceValue"):
            out[p.Name] = "reference"
        elif p.is_a("IfcComplexProperty"):
            out[p.Name] = {"properties": properties(p.HasProperties, depth + 1) if depth < 32 else {}}
    return out


def quantities(qs, depth=0):
    out = {}
    for q in qs or []:
        if q.is_a("IfcPhysicalSimpleQuantity"):
            out[q.Name] = q[3]
        elif q.is_a("IfcPhysicalComplexQuantity"):
            out[q.Name] = {"quantities": quantities(q.HasQuantities, depth + 1) if depth < 32 else {}}
    return out


def relating(model, product, rel_type, objects_attr, relating_attr):
    """What `rel_type` relationships naming `product` among their objects relate it to, by relationship number."""
    rels = [r for r in model.get_inverse(product) if r.is_a(rel_type) and product in (getattr(r, objects_attr) or [])]
    return [getattr(r, relating_attr) for r in sorted(rels, key=lambda r: r.id())]


def type_of(model, product):
    found = relating(model, product, "IfcRelDefinesByType", "RelatedObjects", "RelatingType")
    return found[0] if found else None


def definitions(model, product, kind):
    """`kind` sets of the product: its type's HasPropertySets, then its own through IfcRelDefinesByProperties."""
    out = []
    t = type_of(model, product)
    if t is not None:
        out += [d for d in (t.HasPropertySets or []) if d.is_a() == kind]
    for d in relating(model, product, "IfcRelDefinesByProperties", "RelatedObjects", "RelatingPropertyDefinition"):
        # IFC4's IfcPropertySetDefinitionSet wraps a list of them.
        for x in d.wrappedValue if d.is_a("IfcPropertySetDefinitionSet") else (d,):
            if x.is_a() == kind:
                out.append(x)
    return out


def materials(model, product):
    def of(e):
        assoc = relating(model, e, "IfcRelAssociatesMaterial", "RelatedObjects", "RelatingMaterial")
        return assoc[0] if assoc else None

    m = of(product)
    if m is None:
        t = type_of(model, product)
        m = of(t) if t is not None else None
    if m is None:
        return []
    if m.is_a("IfcMaterialLayerSetUsage"):
        m = m.ForLayerSet
    elif m.is_a("IfcMaterialProfileSetUsage"):
        m = m.ForProfileSet
    name = lambda x: x.Name if x is not None and x.is_a("IfcMaterial") else None  # noqa: E731
    if m.is_a("IfcMaterial"):
        return [m.Name]
    if m.is_a("IfcMaterialList"):
        return [name(x) for x in m.Materials]
    if m.is_a("IfcMaterialLayerSet"):
        return [name(x.Material) for x in m.MaterialLayers]
    if m.is_a("IfcMaterialProfileSet"):
        return [name(x.Material) for x in m.MaterialProfiles]
    if m.is_a("IfcMaterialConstituentSet"):
        return [name(x.Material) for x in m.MaterialConstituents]
    return []


def container(model, product):
    seen = {product.id()}
    at = product
    while at is not None:
        c = relating(model, at, "IfcRelContainedInSpatialStructure", "RelatedElements", "RelatingStructure")
        if c:
            return c[0].GlobalId
        whole = relating(model, at, "IfcRelAggregates", "RelatedObjects", "RelatingObject")
        if not whole:
            whole = relating(model, at, "IfcRelNests", "RelatedObjects", "RelatingObject")
        at = whole[0] if whole and whole[0].id() not in seen else None
        if at is not None:
            seen.add(at.id())
    return None


def classes(model, product):
    out = []
    for c in relating(model, product, "IfcRelAssociatesClassification", "RelatedObjects", "RelatingClassification"):
        out.append(c[1] if c.is_a("IfcClassificationReference") else f"system:{c.Name}" if c.is_a("IfcClassification") else None)
    return sorted(out, key=lambda x: (x is None, x or ""))


def forms(model, product) -> dict:
    psets, qtos = {}, {}
    for d in definitions(model, product, "IfcPropertySet"):
        psets.setdefault(d.Name, {}).update(properties(d.HasProperties))
    for d in definitions(model, product, "IfcElementQuantity"):
        qtos.setdefault(d.Name, {}).update(quantities(d.Quantities))
    t = type_of(model, product)
    return {
        "psets": psets, "qtos": qtos, "materials": materials(model, product),
        "type": t.GlobalId if t is not None else None, "container": container(model, product), "classes": classes(model, product),
    }


def digest(form) -> str:
    if form in (None, {}, []):
        return ""
    text = json.dumps(canon(form), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]


def attributes(ident: str) -> dict:
    import ifcopenshell

    start = time.time()
    model = ifcopenshell.open(os.path.join(CACHE, ident + ".ifc"))
    products = {}
    for p in model.by_type("IfcProduct"):
        if p.GlobalId in products:
            continue
        f = forms(model, p)
        products[p.GlobalId] = [digest(f[k]) for k in FACETS]
    return {"id": ident, "ifcopenshell": ifcopenshell.version, "facets": FACETS, "products": products, "_seconds": round(time.time() - start, 1)}


def write(ident: str) -> str:
    try:
        ref = attributes(ident)
    except Exception as e:  # noqa: BLE001 - a file IfcOpenShell cannot read gets no reference
        return f"{ident}: {type(e).__name__}: {e}"
    out = os.path.join(SUITE, "attributes", ident + ".json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        f.write("{\n")
        for key in [k for k in ref if k not in ("products", "_seconds")]:
            f.write(f" {json.dumps(key)}: {json.dumps(ref[key])},\n")
        # Products with nothing in any of the six are listed apart, by GlobalId alone.
        empty = sorted(g for g, e in ref["products"].items() if not any(e))
        f.write(f' "empty": {json.dumps(empty)},\n')
        f.write(' "products": {\n')
        f.write(",\n".join(f"  {json.dumps(g)}: {json.dumps(e, separators=(',', ':'))}" for g, e in sorted(ref["products"].items()) if any(e)))
        f.write("\n }\n}\n")
    return f"{ident}: {len(ref['products'])} products, {ref['_seconds']} s"


def main() -> None:
    if sys.argv[1:2] == ["--show"]:
        import ifcopenshell

        model = ifcopenshell.open(os.path.join(CACHE, sys.argv[2] + ".ifc"))
        f = forms(model, model.by_guid(sys.argv[3]))
        print(json.dumps({k: canon(f[k]) for k in FACETS}, sort_keys=True, indent=1, ensure_ascii=False))
        return
    manifest = json.load(open(os.path.join(SUITE, "manifest.json"), encoding="utf-8"))
    ids = sys.argv[1:] or [e["id"] for e in manifest["entries"]]
    with multiprocessing.Pool() as pool:
        for line in pool.imap_unordered(write, ids):
            print(line, flush=True)


if __name__ == "__main__":
    main()
