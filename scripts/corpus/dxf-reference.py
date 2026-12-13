"""ezdxf's reading of the `dxf` suite's files, for the import step.

    python3 -I scripts/corpus/dxf-reference.py [<cache folder>]

Reads every file of test-models/corpus/dxf/manifest.json from the cache
folder (default ~/.cache/kernel-corpus/dxf, as scripts/corpus/fetch.mjs
fills it) with ezdxf (https://ezdxf.mozman.at, MIT; tested with 1.4.5) in
its recovering reader, and writes test-models/corpus/dxf/reference.json:
for each case, the model space's entities of each kind kernel-dxf reads
(each block an INSERT or MINSERT places drawn in place, as many times as
it is placed; text left out), and the box of those entities' center lines, which
ezdxf computes along their curves. A file ezdxf cannot read has no entry.

Entities kernel-dxf leaves out are left out here too: those out of the
drawing's plane (an extrusion other than (0, 0, +1) or (0, 0, -1)), 3D
polylines and meshes, circles and arcs with no radius, and lines with no
length.
"""
import json
import os
import sys

import ezdxf
from ezdxf import path as ezpath, recover

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
SUITE = os.path.join(ROOT, 'test-models', 'corpus', 'dxf')
KINDS = {'LINE': 'line', 'CIRCLE': 'circle', 'ARC': 'arc', 'ELLIPSE': 'ellipse', 'SPLINE': 'spline', 'LWPOLYLINE': 'polyline', 'POLYLINE': 'polyline'}
OCS_KINDS = {'CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'ELLIPSE'}
MAX_DEPTH = 16


def in_plane(e):
    if e.dxftype() not in OCS_KINDS or not e.dxf.hasattr('extrusion'):
        return True
    x, y, z = e.dxf.extrusion
    return x == 0 and y == 0 and abs(z) == 1


def walk(entities, depth=0):
    for e in entities:
        if e.dxftype() == 'INSERT' and depth < MAX_DEPTH:
            # A MINSERT is one INSERT a cell of its grid.
            for one in e.multi_insert():
                try:
                    yield from walk(one.virtual_entities(), depth + 1)
                except Exception:
                    pass
        else:
            yield e


def kind_of(e):
    t = e.dxftype()
    k = KINDS.get(t)
    if k is None or not in_plane(e):
        return None
    if t == 'POLYLINE' and (e.is_3d_polyline or e.is_poly_face_mesh or e.is_polygon_mesh):
        return None
    if t in ('CIRCLE', 'ARC') and not e.dxf.radius > 0:
        return None
    if t == 'LINE':
        a, b = e.dxf.start, e.dxf.end
        size = max(1.0, abs(a.x), abs(a.y), abs(b.x), abs(b.y))
        if abs(a.x - b.x) <= 1e-9 * size and abs(a.y - b.y) <= 1e-9 * size:
            return None
    return k


def reference(path):
    # The recovering reader takes ASCII DXF only; a binary file goes to the plain one.
    with open(path, 'rb') as f:
        binary = f.read(18) == b'AutoCAD Binary DXF'
    doc = ezdxf.readfile(path) if binary else recover.readfile(path)[0]
    counts = {}
    drawn = []
    for e in walk(doc.modelspace()):
        k = kind_of(e)
        if k is None:
            continue
        counts[k] = counts.get(k, 0) + 1
        drawn.append(e)
    # The center lines' box: ezdxf's own box of a polyline takes in its width.
    b = ezpath.bbox([ezpath.make_path(e) for e in drawn], fast=False)
    box = [b.extmin.x, b.extmin.y, b.extmax.x, b.extmax.y] if b.has_data else None
    return {'counts': dict(sorted(counts.items())), 'box': box}


def main():
    cache = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.expanduser('~'), '.cache', 'kernel-corpus', 'dxf')
    with open(os.path.join(SUITE, 'manifest.json'), encoding='utf8') as f:
        manifest = json.load(f)
    out = {'$comment': f'ezdxf {ezdxf.__version__}\'s reading of each file, by scripts/corpus/dxf-reference.py.', 'cases': {}}
    for entry in manifest['entries']:
        try:
            out['cases'][entry['id']] = reference(os.path.join(cache, entry['file']))
        except Exception as ex:
            print(f"{entry['id']}: ezdxf could not read it: {str(ex)[:120]}", file=sys.stderr)
    with open(os.path.join(SUITE, 'reference.json'), 'w', encoding='utf8') as f:
        f.write('{\n "$comment": ' + json.dumps(out['$comment']) + ',\n "cases": {\n')
        f.write(',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k, v in out['cases'].items()))
        f.write('\n }\n}\n')
    print(f"{len(out['cases'])} of {len(manifest['entries'])} files read")


if __name__ == '__main__':
    main()
