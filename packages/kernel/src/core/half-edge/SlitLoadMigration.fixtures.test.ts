/**
 * ADR-109 phase 4 — the slit load migration, on every fixture document in
 * the repository.
 *
 * A document saved before phase 4 has every wire drawn in a face (a slit)
 * and every bridge to an island threaded into the face's loop, with the
 * face on both halves and, since ADR-058, a Path Y `innerLoopMembership`
 * label. The load un-threads them (`HalfEdgeMeshIO` steps 5a and 5c). This
 * test loads every fixture document there is (`*.json` and `*.cpt` under
 * `src/`, `tests/` and `docs/contracts/`, every mesh payload in each) and
 * checks, per payload:
 *
 * - every edge the save had threaded as a slit (one face on both halves,
 *   both halves on one `.next` cycle of a flat face, or labeled) loads as
 *   a detached wire, in both vertex rings and in no `.next` chain;
 * - no face loop of the loaded mesh carries a twin pair;
 * - each face keeps exactly the boundary the save gave it (the half-edges
 *   naming it whose twin names another face or none): the load takes slits
 *   out and changes no face;
 * - `validateMesh` with every opt-in rule reports nothing, except what a
 *   document recorded from a defect already carried (listed below, with
 *   the defect), which the default rules report or the opt-in rule names;
 * - a save carries no Path Y label, carries ruling A's ring keys only
 *   around detached wires (on a wire's own halves, or on the entry just
 *   before one in a ring), and saves byte-identically after a second
 *   load.
 *
 * Only one fixture document carries slits (the arc tangle, the
 * `PathYSlitsLoad` fixture); the rest were saved without one. So the same
 * checks also run, in three frames, on documents written the way a Path Y
 * save had them from meshes the kernel builds now (a slit, a slit chain,
 * two slits at one corner, a bridge to a pane, a slit on a box's top, a
 * free wire): every half-edge threaded by the old rule (`twin.next` is the
 * ring successor, wires included), wires in a face labeled with it, an
 * island a bridge threads in left out of `innerLoops`, no ring keys. Each
 * loads back to the mesh it was written from: the same detached wires,
 * the same loops, the same ring at every vertex.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { faceRegionWires } from './FaceRegion';
import { addCuboidShell } from './CuboidBuilder';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type Rec = Record<string, unknown> & { id: string };
type Payload = { vertices: unknown[]; halfEdges: Rec[]; faces?: Rec[] };

const REPO = join(__dirname, '..', '..', '..', '..', '..');
// A root the tree does not have (the kernel repository has no src/ or docs/contracts/) is skipped.
const ROOTS = ['packages', 'src', 'tests', join('docs', 'contracts')].filter((r) => existsSync(join(REPO, r)));

function documents(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        // A package's manifest and TypeScript project are configuration, not documents.
        if (name === 'node_modules' || name === 'package.json' || name === 'tsconfig.json') continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) documents(p, out);
        else if (name.endsWith('.json') || name.endsWith('.cpt')) out.push(p);
    }
    return out;
}

/** Every `{ vertices, halfEdges }` payload inside a parsed document. */
function payloads(o: unknown, out: Payload[] = []): Payload[] {
    if (Array.isArray(o)) {
        for (const x of o) payloads(x, out);
    } else if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (Array.isArray(r.halfEdges) && Array.isArray(r.vertices)) out.push(r as unknown as Payload);
        for (const v of Object.values(r)) payloads(v, out);
    }
    return out;
}

/**
 * The edges a save had threaded as slits, by half-edge id: both halves name
 * one face and lie on one `.next` cycle of it, and the face is flat or the
 * edge carries a Path Y label (the rule `HalfEdgeMeshIO` step 5c applies).
 */
function savedSlits(p: Payload): Set<string> {
    const byId = new Map(p.halfEdges.map((r) => [r.id, r]));
    const flat = new Map<string, boolean>();
    for (const f of p.faces ?? []) {
        const s = f.surface as { kind?: string } | undefined;
        flat.set(f.id, !s || s.kind === 'planar');
    }
    const cycleOf = new Map<string, number>();
    let k = 0;
    for (const r of p.halfEdges) {
        if (cycleOf.has(r.id) || typeof r.face !== 'string') continue;
        let h: Rec | undefined = r;
        let steps = 0;
        while (h && !cycleOf.has(h.id) && steps++ <= p.halfEdges.length) {
            cycleOf.set(h.id, k);
            h = typeof h.next === 'string' ? byId.get(h.next) : undefined;
        }
        k++;
    }
    const out = new Set<string>();
    for (const r of p.halfEdges) {
        const t = typeof r.twin === 'string' ? byId.get(r.twin) : undefined;
        if (!t || typeof r.face !== 'string' || t.face !== r.face) continue;
        if (cycleOf.get(r.id) === undefined || cycleOf.get(r.id) !== cycleOf.get(t.id)) continue;
        const labeled = typeof r.innerLoopMembership === 'number' || typeof t.innerLoopMembership === 'number';
        if (!(flat.get(r.face) || labeled)) continue;
        out.add(r.id);
        out.add(t.id);
    }
    return out;
}

const EVERY_OPT_IN = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkPlanarFlatness: true,
    checkRotationRing: true,
} as const;

/**
 * Documents recorded from a defect, and the opt-in report each carries
 * because of it. Everything else in the report must be what the default
 * rules already say (nothing, for every document today).
 */
const CARRIED_DEFECTS = new Map<string, { why: string; extra: RegExp[]; base?: RegExp[] }>([
    [join('packages', 'kernel', 'src', 'core', 'half-edge', 'PathYSlitsLoad.fixture.json'), {
        // The original case: face 2d6362e0's boundary (the
        // half-edges naming it whose twins name other faces) runs clockwise
        // round its two neighbors, signed area −2.2775 = −(1.2200 +
        // 1.0575). It is the outside of the pair, made a face, with the
        // arc tangle threaded through it; Path Y's simple view (the
        // unlabeled half-edges, four chords) hid that. The load keeps
        // every face's boundary as saved, so rule 20 reports the fold on
        // both shared edges, as it would have on the saved document.
        why: 'the arc tangle: a face covering the outside of its two neighbors',
        extra: [
            /^Faces (2d6362e0-7da6-4449-b2dd-1eb46c212c47 and 7e1c7b31|7e1c7b31-\S+ and 2d6362e0)\S*: coplanar across half-edge \S+ but wound in opposite directions/,
            /^Faces (2d6362e0-7da6-4449-b2dd-1eb46c212c47 and 561b35b5|561b35b5-\S+ and 2d6362e0)\S*: coplanar across half-edge \S+ but wound in opposite directions/,
        ],
    }],
    [join('packages', 'kernel', 'src', 'core', 'half-edge', 'FrameOutsetFlangeFold.fixture.json'), {
        // The folded flange the old frame outset made (combineVerb.test.ts
        // loads it to show the exact Boolean still refuses it): the bottom
        // face xnk4rqao_17 covers the four flange quads it was pushed out
        // under. Rule 20 reports each of the four creases.
        why: 'the earlier frame outset: a face folded back over its four flange quads',
        extra: ['1p', '1q', '1r', '1o'].map((q) => new RegExp(`^Faces xnk4rqao_17 and xnk4rqao_${q}: coplanar across half-edge \\S+ but wound in opposite directions`)),
    }],
    [join('packages', 'kernel', 'src', 'core', 'half-edge', 'MeshValidator.pinchedLobe.fixture.json'), {
        // The mesh a rigid carve of a round-wall piece left (before the
        // piece moved about its axis): the top face's pinched loop runs out
        // past its outline and back. MeshValidator.pinchedLobe.test.ts
        // loads it to show the default rules report that lobe, so the load
        // here reports it too, once.
        why: 'a pinched loop with a lobe out past its outline',
        extra: [],
        base: [/: outer loop runs out past its outline to \(/],
    }],
]);

/** Each face's boundary in a saved payload: face id → the half-edge ids naming it whose twin names another face or none. */
function savedBoundaries(p: Payload): Map<string, string[]> {
    const byId = new Map(p.halfEdges.map((r) => [r.id, r]));
    const out = new Map<string, string[]>();
    for (const r of p.halfEdges) {
        if (typeof r.face !== 'string') continue;
        const t = typeof r.twin === 'string' ? byId.get(r.twin) : undefined;
        if (t && t.face === r.face) continue;
        if (!out.has(r.face)) out.set(r.face, []);
        out.get(r.face)!.push(r.id);
    }
    for (const ids of out.values()) ids.sort();
    return out;
}

/** The same, read off a loaded mesh. */
function loadedBoundaries(mesh: HalfEdgeMesh): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || h.twin?.face === h.face) continue;
        if (!out.has(h.face.id)) out.set(h.face.id, []);
        out.get(h.face.id)!.push(h.id);
    }
    for (const ids of out.values()) ids.sort();
    return out;
}

/** The half-edges whose stored ring entry the save may carry (ADR-109 ruling A). */
function nearDetached(mesh: HalfEdgeMesh): Set<string> {
    const near = new Set<string>();
    for (const w of mesh.halfEdges.values()) {
        if (!isDetachedWire(w)) continue;
        near.add(w.id);
    }
    for (const h of mesh.halfEdges.values()) {
        if (h.rotationNext && near.has(h.rotationNext.id)) near.add(h.id);
    }
    return near;
}

/** The face loops of `mesh` that carry both halves of one edge. */
function loopsWithTwinPairs(mesh: HalfEdgeMesh): string[] {
    const out: string[] = [];
    const bound = mesh.loopWalkBound();
    for (const f of mesh.faces.values()) {
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            const on = new Set<HalfEdge>();
            let h: HalfEdge | null = root;
            for (let i = 0; h && i <= bound; i++) {
                on.add(h);
                h = h.next;
                if (h === root) break;
            }
            for (const e of on) {
                if (e.twin && on.has(e.twin) && f.surface.kind === 'planar') {
                    out.push(`${f.id}: ${e.id}`);
                    break;
                }
            }
        }
    }
    return out;
}

describe('ADR-109 phase 4 — every fixture document loads with its slits detached', () => {
    const docs = ROOTS.flatMap((r) => documents(join(REPO, r)))
        .map((p) => ({ path: relative(REPO, p), payloads: payloads(JSON.parse(readFileSync(p, 'utf8'))) }))
        .filter((d) => d.payloads.length > 0);

    it('finds the fixture documents', () => {
        // Seventeen at the time of writing: four issue fixtures, seven
        // ADR-018 corpus pre-states, one workflow corpus scene, four
        // pre-migration scene documents, one guide-pipeline failure. A
        // floor, so a moved fixture directory is noticed.
        expect(docs.length).toBeGreaterThanOrEqual(17);
        for (const p of CARRIED_DEFECTS.keys()) expect(docs.map((d) => d.path)).toContain(p);
    });

    for (const { path, payloads: ps } of docs) {
        it(path, () => {
            const baseReports: string[] = [];
            for (const p of ps) {
                const slits = savedSlits(p);
                const mesh = new HalfEdgeMesh();
                mesh.fromJSON(p as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);

                // Every slit the save threaded is a detached wire now.
                for (const id of slits) {
                    const h = mesh.halfEdges.get(id);
                    expect(h, `${id} survives the load`).toBeDefined();
                    expect(isDetachedWire(h!), `${id} is detached`).toBe(true);
                }
                expect(loopsWithTwinPairs(mesh)).toEqual([]);
                // No face's boundary changed: the load only took slits out.
                expect([...loadedBoundaries(mesh)].sort()).toEqual([...savedBoundaries(p)].sort());

                // The default rules with rule 20 (on by default since
                // 2026-11-26) read apart, so a carried fold is counted below.
                const base = validateMesh(mesh, undefined, { checkCoplanarFold: false });
                // A carried default report is one payload's, said once in the document.
                const carriedBase = CARRIED_DEFECTS.get(path)?.base ?? [];
                for (const e of base) expect(carriedBase.some((re) => re.test(e)), e).toBe(true);
                baseReports.push(...base);
                const extra = validateMesh(mesh, undefined, EVERY_OPT_IN).filter((e) => !base.includes(e));
                const carried = CARRIED_DEFECTS.get(path)?.extra ?? [];
                expect(extra).toHaveLength(carried.length);
                for (const re of carried) expect(extra.filter((e) => re.test(e))).toHaveLength(1);

                // Save: no Path Y label; ring keys only around detached
                // wires; a second load saves byte-identically.
                const saved = mesh.toJSON();
                const text = JSON.stringify(saved);
                expect(text).not.toContain('innerLoopMembership');
                const near = nearDetached(mesh);
                for (const r of saved.halfEdges as Rec[]) {
                    if (Object.prototype.hasOwnProperty.call(r, 'rotationNext')) expect(near.has(r.id)).toBe(true);
                }
                if (near.size === 0) expect(text).not.toContain('rotationNext');
                const again = new HalfEdgeMesh();
                again.fromJSON(JSON.parse(text));
                expect(JSON.stringify(again.toJSON())).toBe(text);
            }
            for (const re of CARRIED_DEFECTS.get(path)?.base ?? []) expect(baseReports.filter((e) => re.test(e))).toHaveLength(1);
        });
    }
});

// ---------------------------------------------------------------------------
// Documents written as a Path Y save had them, from meshes built now.
// ---------------------------------------------------------------------------

interface Frame { name: string; m: Matrix4; scale: number }

const FRAMES: Frame[] = [
    { name: 'axis-aligned', m: new Matrix4(), scale: 1 },
    {
        name: 'skew-rotated, off origin',
        m: new Matrix4().makeTranslation(13.75, -6.25, 4.5)
            .multiply(new Matrix4().makeRotationAxis(new Vector3(0.31, -0.52, 0.79).normalize(), 0.83)),
        scale: 1,
    },
    {
        name: 'building scale, tilted, off origin',
        m: new Matrix4().makeTranslation(1375, -625, 450)
            .multiply(new Matrix4().makeRotationAxis(new Vector3(-0.4, 0.7, 0.3).normalize(), 1.21))
            .multiply(new Matrix4().makeScale(40, 40, 40)),
        scale: 40,
    },
];

/**
 * `mesh` saved as a document from before ADR-109 phase 4 had it: every
 * half-edge threaded by the rule of the time (the arrival `h.twin` goes on
 * along the ring successor of `h`, wires included), a wire lying in a face
 * named with that face and labeled 0 (Path Y), an island a bridge
 * threads into the outer loop dropped from `innerLoops`, and no ring keys.
 */
function asPathYDocument(mesh: HalfEdgeMesh): Payload {
    const json = mesh.toJSON() as unknown as Payload;
    const rec = new Map(json.halfEdges.map((r) => [r.id, r]));
    for (const h of mesh.halfEdges.values()) {
        const arrive = rec.get(h.twin!.id)!;
        const leave = h.rotationNext!;
        arrive.next = leave.id;
        rec.get(leave.id)!.prev = h.twin!.id;
    }
    for (const face of mesh.faces.values()) {
        for (const w of faceRegionWires(mesh, face)) {
            rec.get(w.id)!.face = face.id;
            rec.get(w.id)!.innerLoopMembership = 0;
        }
    }
    for (const f of json.faces ?? []) {
        const onOuter = new Set<string>();
        let h: Rec | undefined = rec.get(f.outerLoop as string);
        for (let i = 0; h && i <= json.halfEdges.length && !onOuter.has(h.id); i++) {
            onOuter.add(h.id);
            h = rec.get(h.next as string);
        }
        f.innerLoops = (f.innerLoops as string[]).filter((id) => !onOuter.has(id));
    }
    for (const r of json.halfEdges) delete r.rotationNext;
    return json;
}

/** Each vertex's ring, as a cyclic list of half-edge ids starting at its smallest id. */
function rings(mesh: HalfEdgeMesh): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const v of mesh.vertices.values()) {
        const ids = collectVertexRing(v, mesh.loopWalkBound(), 'test').map((h) => h.id);
        let k = 0;
        for (let i = 1; i < ids.length; i++) if (ids[i] < ids[k]) k = i;
        out.set(v.id, [...ids.slice(k), ...ids.slice(0, k)]);
    }
    return out;
}

/** Each face's loops, as sets of half-edge ids: the outer loop, then the inner loops sorted. */
function loops(mesh: HalfEdgeMesh): Map<string, string[][]> {
    const out = new Map<string, string[][]>();
    for (const f of mesh.faces.values()) {
        const outer = mesh.getFaceHalfEdges(f).map((h) => h.id).sort();
        const inner = f.innerLoops.map((_, k) => mesh.getFaceHalfEdges(f, k).map((h) => h.id).sort())
            .sort((a, b) => a[0].localeCompare(b[0]));
        out.set(f.id, [outer, ...inner]);
    }
    return out;
}

for (const frame of FRAMES) {
    describe(`ADR-109 phase 4 — a Path Y save of a mesh built now loads back to that mesh (${frame.name})`, () => {
        const P = (x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(frame.m);
        const tol = 1e-6 * frame.scale;
        const vtx = (mesh: HalfEdgeMesh, x: number, y: number, z = 0): Vertex =>
            mesh.findVertexAt(P(x, y, z), tol) ?? mesh.addVertex(P(x, y, z));
        const line = (mesh: HalfEdgeMesh, p: readonly number[], q: readonly number[]) =>
            sketchDrawSegment(mesh, vtx(mesh, p[0], p[1], p[2] ?? 0), vtx(mesh, q[0], q[1], q[2] ?? 0));
        const sheet = (mesh: HalfEdgeMesh, size = 8): Face => {
            const c = [[0, 0], [size, 0], [size, size], [0, size]];
            for (let i = 0; i < 4; i++) line(mesh, c[i], c[(i + 1) % 4]);
            return [...mesh.faces.values()][0];
        };

        const SCENES: Array<[string, () => HalfEdgeMesh, string]> = [
            ['a slit from a corner', () => {
                const m = new HalfEdgeMesh(); sheet(m); line(m, [0, 0], [2, 1]); return m;
            }, 'V5 E5 F1 H0'],
            ['a slit chain', () => {
                const m = new HalfEdgeMesh(); sheet(m); line(m, [0, 0], [2, 1]); line(m, [2, 1], [3, 3]); return m;
            }, 'V6 E6 F1 H0'],
            ['two slits at one corner', () => {
                const m = new HalfEdgeMesh(); sheet(m); line(m, [0, 0], [3, 1]); line(m, [0, 0], [1, 3]); return m;
            }, 'V6 E6 F1 H0'],
            ['a bridge to a pane', () => {
                const m = new HalfEdgeMesh(); sheet(m);
                const r = [[3, 2], [5, 2], [5, 4], [3, 4]];
                line(m, [0, 0], r[0]);
                for (let i = 0; i < 4; i++) line(m, r[i], r[(i + 1) % 4]);
                return m;
            }, 'V8 E9 F2 H0'],
            ['a slit on a box\'s top', () => {
                const m = new HalfEdgeMesh();
                addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
                bakeRigidTransform(m, frame.m);
                line(m, [0, 0, 2], [1, 2, 2]);
                return m;
            }, 'V9 E13 F6 H0'],
            ['a free wire beside a sheet', () => {
                const m = new HalfEdgeMesh(); sheet(m); line(m, [10, 0], [12, 1]); line(m, [12, 1], [11, 3]); return m;
            }, 'V7 E6 F1 H0'],
        ];

        for (const [name, build, euler] of SCENES) {
            it(name, () => {
                const built = build();
                const e = computeEulerPoincareCounts(built);
                expect(`V${e.V} E${e.E} F${e.F} H${e.H}`).toBe(euler);
                const wires = [...built.halfEdges.values()].filter(isDetachedWire).map((h) => h.id).sort();
                expect(wires.length).toBeGreaterThan(0);
                const doc = asPathYDocument(built);
                // The document is what a Path Y save looked like: every
                // half-edge threaded, the wires in faces labeled.
                expect(doc.halfEdges.every((r) => typeof r.next === 'string' && typeof r.prev === 'string')).toBe(true);
                expect(JSON.stringify(doc)).not.toContain('rotationNext');

                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(doc as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
                expect([...loaded.halfEdges.values()].filter(isDetachedWire).map((h) => h.id).sort()).toEqual(wires);
                expect([...loops(loaded)].sort()).toEqual([...loops(built)].sort());
                expect([...rings(loaded)].sort()).toEqual([...rings(built)].sort());
                expect(loopsWithTwinPairs(loaded)).toEqual([]);
                const le = computeEulerPoincareCounts(loaded);
                expect(`V${le.V} E${le.E} F${le.F} H${le.H}`).toBe(euler);
                expect(validateMesh(loaded, undefined, EVERY_OPT_IN)).toEqual([]);

                const saved = loaded.toJSON();
                const text = JSON.stringify(saved);
                expect(text).not.toContain('innerLoopMembership');
                const near = nearDetached(loaded);
                const keyed = (saved.halfEdges as Rec[]).filter((r) => Object.prototype.hasOwnProperty.call(r, 'rotationNext'));
                expect(keyed.length).toBeGreaterThan(0);
                for (const r of keyed) expect(near.has(r.id)).toBe(true);
                const again = new HalfEdgeMesh();
                again.fromJSON(JSON.parse(text));
                expect(JSON.stringify(again.toJSON())).toBe(text);
            });
        }
    });
}
