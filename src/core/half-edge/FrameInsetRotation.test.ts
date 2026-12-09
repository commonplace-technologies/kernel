/**
 * ADR-048 frame inset (`offsetFace`) — vertex-rotation closure.
 *
 * ## The finding
 *
 * A Shift+click frame inset on a cuboid's top quad produced a mesh
 * whose every COUNT was right — V=12, E=40 directed, F=10 all ruled,
 * bounding box unchanged, `validateMesh` clean — and which the app's
 * own per-command postcondition gate nevertheless refused, five runs
 * out of five (a host browser scenario,
 * 2026-09-17):
 *
 *     [DevCommandValidation] Mesh invariants violated after execute
 *     "StateChange" — 4 error(s) (12 vertices):
 *       • Vertex <id>: rotation reached half-edge <id> whose twin
 *         destination is not this vertex (got <other>) at step 1
 *       … ×4
 *
 * Four — exactly the number of original corners the inset touches.
 *
 * ## The cause
 *
 * `getFaceVertices` and `getFaceEdges` are parallel arrays keyed on
 * each loop half-edge's DESTINATION: `edges[i].vertex === verts[i]`,
 * so `edges[i]` runs `verts[i-1] → verts[i]`. `offsetFace` read the
 * shift the other way round and built each frame quad from
 * `origEdges[i]` plus the spoke / inner edge belonging to
 * `origVertices[i]` and `origVertices[i+1]` — one step too far along
 * the loop. Both corner links of every quad therefore pointed at a
 * half-edge that starts somewhere else. The loop still closed after
 * four hops, so rule 2 (loop closure) was satisfied and every count
 * balanced; only the vertex rotation `h → h.twin → h.twin.next`
 * noticed, and nothing in `validateMesh` walked it by default.
 *
 * The same off-by-one lived in `extrudeFaceApexCollapse` — see
 * `ApexCollapseExtrude.test.ts`. Both were named in `MeshValidator`'s
 * rule 11 docstring as the reason rotation-closure checking had to
 * stay opt-in.
 *
 * ## What is pinned here
 *
 *  - rotation closure (rule 11, opted in — the same call the
 *    per-command gate makes) is clean after a frame inset, on a
 *    closed cuboid top and on a free 2D sheet;
 *  - loop continuity (rule 17, always on) is clean;
 *  - each frame quad spans one ORIGINAL boundary edge and its OWN
 *    inset counterpart — the four corners are the two original
 *    vertices of that edge plus their two spoke partners, and the
 *    ruled descriptor's rails are that matched pair, not a rail
 *    paired against the inner edge opposite a DIFFERENT original
 *    edge (the second thing the off-by-one got wrong).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { isRuledSurface } from './FaceSurface';

/** The exact validator call the per-command postcondition gate makes. */
const validateAsGate = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh, undefined, { checkRotationClosure: true });

function unitCuboidTopFace(mesh: HalfEdgeMesh): Face {
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const top = [...mesh.faces.values()].find((f) =>
        mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9),
    );
    if (!top) throw new Error('unitCuboidTopFace: no +Z face on the cuboid');
    return top;
}

/** A free square sheet in z = 0, CCW from +Z. */
function squareSheet(mesh: HalfEdgeMesh, size = 4): Face {
    const a = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(size, 0, 0));
    const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(size, size, 0));
    const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(0, size, 0));
    mesh.makeFaceEdge(d, a);
    return [...mesh.faces.values()][0];
}

/** Walk a face's outer loop with a hard step cap (the bounded-walk discipline). */
function loopOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = face.outerLoop;
    if (!h) return out;
    const cap = mesh.halfEdges.size + 1;
    do {
        out.push(h);
        if (!h.next) break;
        h = h.next;
    } while (h !== face.outerLoop && out.length < cap);
    return out;
}

describe('offsetFace (ADR-048 frame inset) — vertex rotation closes', () => {
    it('leaves the per-command gate nothing to refuse on a cuboid top quad', () => {
        const mesh = new HalfEdgeMesh();
        const top = unitCuboidTopFace(mesh);
        expect(validateAsGate(mesh)).toEqual([]);

        const res = mesh.offsetFace(top, 0.2);
        expect(res).not.toBeNull();

        // The counts the browser scenario already got right pre-fix —
        // kept here so a future regression can't "fix" the rotation by
        // building a different frame.
        expect(mesh.vertices.size).toBe(12);
        expect(mesh.halfEdges.size).toBe(40);
        expect(mesh.faces.size).toBe(10);

        // This is the assertion the whole finding is about.
        expect(validateAsGate(mesh)).toEqual([]);
    });

    it('closes the rotation at every original corner, not just on average', () => {
        const mesh = new HalfEdgeMesh();
        const top = unitCuboidTopFace(mesh);
        const topVerts = mesh.getFaceVertices(top);
        mesh.offsetFace(top, 0.2);

        for (const v of topVerts) {
            const start = v.halfEdge;
            expect(start).toBeTruthy();
            const seen = new Set<string>();
            let h = start!;
            let closed = false;
            for (let i = 0; i <= mesh.halfEdges.size; i++) {
                expect(h.twin).toBeTruthy();
                // The gate's exact complaint: the rotation must only
                // ever visit half-edges OUTGOING from `v`.
                expect(h.twin!.vertex).toBe(v);
                expect(seen.has(h.id)).toBe(false);
                seen.add(h.id);
                expect(h.twin!.next).toBeTruthy();
                h = h.twin!.next!;
                if (h === start) { closed = true; break; }
            }
            expect(closed).toBe(true);
            // Two top-face edges + the vertical side edge + the new
            // spoke: an inset corner has degree 4.
            expect(seen.size).toBe(4);
        }
    });

    it('pairs each frame quad with its OWN original edge and inset counterpart', () => {
        const mesh = new HalfEdgeMesh();
        const top = unitCuboidTopFace(mesh);
        const origVerts = mesh.getFaceVertices(top);
        const origIds = new Set(origVerts.map((v) => v.id));
        const inset = 0.2;
        const res = mesh.offsetFace(top, inset)!;
        const innerIds = new Set(res.vertices.map((v) => v.id));

        const frameQuads = [...mesh.faces.values()].filter((f) => {
            const ids = mesh.getFaceVertices(f).map((v) => v.id);
            return ids.some((id) => origIds.has(id)) && ids.some((id) => innerIds.has(id));
        });
        expect(frameQuads).toHaveLength(4);

        for (const quad of frameQuads) {
            const loop = loopOf(mesh, quad);
            expect(loop).toHaveLength(4);

            // Continuity, stated directly: each link starts where the
            // previous one ended.
            for (let i = 0; i < loop.length; i++) {
                const cur = loop[i];
                const nxt = loop[(i + 1) % loop.length];
                expect(nxt.twin!.vertex).toBe(cur.vertex);
            }

            // Two original corners + their two spoke partners, all
            // distinct. Pre-fix the quad spanned three DIFFERENT
            // original corners.
            const verts = mesh.getFaceVertices(quad);
            expect(new Set(verts.map((v) => v.id)).size).toBe(4);
            const onOrig = verts.filter((v) => origIds.has(v.id));
            const onInner = verts.filter((v) => innerIds.has(v.id));
            expect(onOrig).toHaveLength(2);
            expect(onInner).toHaveLength(2);

            // One ORIGINAL boundary edge, one INSET edge, two spokes —
            // and the original and the inset edge sit OPPOSITE each
            // other in the loop. Pre-fix the quad still had one of
            // each, but the inset edge was the counterpart of a
            // DIFFERENT original edge, so the two were the inset
            // distance apart only by accident of symmetry on a square.
            const side = (h: HalfEdge): 'orig' | 'inner' | 'spoke' => {
                const a = h.twin!.vertex.id;
                const b = h.vertex.id;
                if (origIds.has(a) && origIds.has(b)) return 'orig';
                if (innerIds.has(a) && innerIds.has(b)) return 'inner';
                return 'spoke';
            };
            const kinds = loop.map(side);
            expect(kinds.filter((k) => k === 'orig')).toHaveLength(1);
            expect(kinds.filter((k) => k === 'inner')).toHaveLength(1);
            expect(kinds.filter((k) => k === 'spoke')).toHaveLength(2);
            const iOrig = kinds.indexOf('orig');
            const iInner = kinds.indexOf('inner');
            expect(Math.abs(iOrig - iInner)).toBe(2);

            // The spokes join the matched corners: each one runs
            // between an original vertex and the inset vertex derived
            // from THAT vertex, so both spokes have the same length
            // and the two cross-edges are the inset apart.
            const mid = (h: HalfEdge): Vector3 =>
                new Vector3()
                    .addVectors(h.vertex.position, h.twin!.vertex.position)
                    .multiplyScalar(0.5);
            expect(mid(loop[iOrig]).distanceTo(mid(loop[iInner]))).toBeCloseTo(inset, 9);

            // ADR-003: the quad still carries a ruled descriptor, and
            // its rails are an OPPOSITE pair of its own loop. Which
            // opposite pair `makeQuadRuledSurface` picks is its own
            // twist-symmetry call, not this op's — rule 7 checks the
            // geometry of whichever pair it chose.
            expect(isRuledSurface(quad.surface)).toBe(true);
            if (!isRuledSurface(quad.surface)) continue;
            const railIdx = [quad.surface.railA, quad.surface.railB].map((r) =>
                loop.indexOf(r),
            );
            expect(railIdx.every((i) => i >= 0)).toBe(true);
            expect(Math.abs(railIdx[0] - railIdx[1])).toBe(2);
        }
    });

    it('closes the rotation on a free 2D sheet too (the non-solid path)', () => {
        const mesh = new HalfEdgeMesh();
        const sheet = squareSheet(mesh);
        expect(validateAsGate(mesh)).toEqual([]);

        expect(mesh.offsetFace(sheet, 0.5)).not.toBeNull();
        expect(validateAsGate(mesh)).toEqual([]);
    });

    it('closes the rotation on an n-gon, not just a quad', () => {
        const mesh = new HalfEdgeMesh();
        const n = 6;
        const pts: Vector3[] = [];
        for (let i = 0; i < n; i++) {
            const t = (i / n) * Math.PI * 2;
            pts.push(new Vector3(Math.cos(t) * 3, Math.sin(t) * 3, 0));
        }
        const first = mesh.addVertex(pts[0]);
        let prev = first;
        for (let i = 1; i < n; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
        mesh.makeFaceEdge(prev, first);
        const hex = [...mesh.faces.values()][0];

        expect(mesh.offsetFace(hex, 0.4)).not.toBeNull();
        expect(validateAsGate(mesh)).toEqual([]);
    });
});
