/**
 * A STEP shell's fallback (`facetShell`) holds every face, curved ones
 * as facets, and the facets meet point for point: built alone (without
 * `allowOpen`, every shell comes in as its fallback) each fixture closes,
 * passes the validator and keeps its volume to the chords' sag. And the
 * builder counts a shell face its fallback holds nothing for as lost.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDefinitions, fallbackLost } from '../buildFromImportIR';
import { flipBoundarySlivers } from './shellFacets';
import type { UvPoint, UvTriangle } from '../../../math/RuledStripTrim';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { readStep } from './stepReader';
import type { ImportFace, ImportIR } from '../ImportIR';
import { weldPoints } from '../weld';
import { IMPORT_WELD_REL } from '../../../math/tolerances/io';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const OCCT = 'test-models/import/step/occt';
const read = (name: string) => readStep(new Uint8Array(readFileSync(`${OCCT}/${name}.step`)));
const want = (name: string) => (JSON.parse(readFileSync(`${OCCT}/${name}.json`, 'utf8')) as { volume_mm3: number }).volume_mm3;

/** Solids with curved faces of every kind the reader makes: revolved, ruled, cone tips, NURBS, trimmed, untrimmed, poles. */
const SOLIDS = [
    'cylinder', 'cylinder-nurbs', 'cone-frustum', 'cone-point', 'cone-point-nurbs', 'sphere', 'sphere-nurbs', 'hemisphere',
    'torus', 'torus-half', 'box-round-hole', 'box-blind-hole', 'box-cross-holes', 'box-filleted', 'box-filleted-nurbs',
    'slanted-hole', 'revolve-spline', 'extrude-spline', 'loft-cubic',
];

describe('a STEP shell\'s fallback', () => {
    it.each(SOLIDS)('%s: every face, closed, the volume kept', (name) => {
        const { ir } = read(name);
        const shells = ir.definitions.flatMap((d) => d.shells ?? []);
        expect(shells.length).toBeGreaterThan(0);
        for (const h of shells) {
            expect(fallbackLost(h)).toBe(0);
            expect(new Set(h.fallback.map((f) => f.shellFace)).size).toBe(h.faces.length);
        }
        const built = buildDefinitions(ir);
        expect(built.every((b) => b.status === 'built'), JSON.stringify(built.map((b) => [b.reason, b.detail]))).toBe(true);
        let mm3 = 0;
        for (const b of built) {
            expect(b.lostFaces ?? 0).toBe(0);
            expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
            mm3 += (kernelQuery(b.mesh!)!.massProperties() as { volume: number }).volume * 1e9;
        }
        // Chords inside a convex wall, outside a concave one: within a few parts in a thousand.
        expect(Math.abs(mm3 - want(name)) / want(name)).toBeLessThan(0.01);
    });
});

describe('a shell face its fallback holds nothing for', () => {
    it('is counted lost, not built', () => {
        const { ir } = read('box-round-hole');
        const h = ir.definitions[0].shells![0];
        const curved = h.faces.findIndex((f) => f.surface || f.ruled);
        expect(curved).toBeGreaterThanOrEqual(0);
        const dropped: ImportIR = {
            ...ir,
            definitions: ir.definitions.map((d, k) => (k ? d : { ...d, shells: [{ ...h, fallback: h.fallback.filter((f) => f.shellFace !== curved) }] })),
        };
        expect(fallbackLost(dropped.definitions[0].shells![0])).toBe(1);
        const [b] = buildDefinitions(dropped, { allowOpen: true });
        // The shell itself builds: nothing is lost.
        expect(b.lostFaces ?? 0).toBe(0);
        // Built as its fallback (no `allowOpen`), the face it lacks is counted.
        const [f] = buildDefinitions(dropped);
        expect(f.lostFaces).toBe(1);
    });

    it('is not counted for a fallback that names no face', () => {
        const { ir } = read('box-round-hole');
        const h = ir.definitions[0].shells![0];
        expect(fallbackLost({ ...h, fallback: h.fallback.map(({ shellFace: _, ...f }) => f) })).toBe(0);
        expect(fallbackLost({ ...h, fallback: [] })).toBe(h.faces.length);
    });
});

/**
 * NIST parts whose exact shell the kernel refuses (CTC 02, CTC 05, FTC 08)
 * or whose fallback had gaps (CTC 04, FTC 06, FTC 10): the fallback's facets
 * meet edge for edge, and built alone it closes (each fallback face merged
 * on its own: CTC 02's flat face 131 merged with its curved neighbors'
 * facets has an inner loop that crosses itself). The gaps were chords two
 * faces both laid along the edge between them, a boundary point the grid
 * snap put on its neighbor, points a neighbor's grid added to a ruled
 * face's or a cone tip's straight edge, points of a short edge only one
 * face could hold, and ring points the triangulation passed over.
 */
const NIST = 'test-models/cases/files/public/nist';
const readNist = (name: string) => readStep(new Uint8Array(readFileSync(`${NIST}/nist_${name}.stp`)));

/** Edges of a fallback used once (open) or by more than two facets, its points welded as the builder welds them. */
function soupEdges(fb: ImportFace[]): { open: number; shared: number } {
    const raw: number[] = [];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const f of fb) for (const l of [f.outer, ...(f.holes ?? [])]) for (const p of l) for (let a = 0; a < 3; a++) { raw.push(p[a]); lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
    const { rep } = weldPoints(raw, IMPORT_WELD_REL * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
    const uses = new Map<string, number>();
    let i = 0;
    for (const f of fb) for (const l of [f.outer, ...(f.holes ?? [])]) {
        const ids = l.map(() => rep[i++]);
        // A triangle two of whose corners weld to one is dropped by the builder.
        if (ids.length === 3 && new Set(ids).size < 3) continue;
        ids.forEach((a, k) => {
            const b = ids[(k + 1) % ids.length];
            if (a !== b) { const key = a < b ? `${a},${b}` : `${b},${a}`; uses.set(key, (uses.get(key) ?? 0) + 1); }
        });
    }
    const counts = [...uses.values()];
    return { open: counts.filter((c) => c === 1).length, shared: counts.filter((c) => c > 2).length };
}

describe('a NIST part\'s fallback', () => {
    // CTC 02's folded in its own triangles until 2026-11-28, and rule 20 refused it:
    // docs/limitations/retired/a-nist-part-s-facet-fallback-folds-in-its-own-triangles.md.
    it.each(['ctc_02_asme1_rc', 'ctc_04_asme1_rd', 'ctc_05_asme1_rd', 'ftc_06_asme1_rd', 'ftc_08_asme1_rc', 'ftc_10_asme1_rb'])('%s: its facets meet edge for edge, and it builds closed', (name) => {
        const { ir } = readNist(name);
        let solids = 0;
        let folded = 0;
        for (const d of ir.definitions) for (const h of d.shells ?? []) {
            // A one-face shell is a sheet: open by nature.
            if (h.faces.length < 2) continue;
            solids++;
            expect(fallbackLost(h)).toBe(0);
            expect(soupEdges(h.fallback)).toEqual({ open: 0, shared: 0 });
            const [b] = buildDefinitions({ ...ir, definitions: [{ ...d, faces: [], shells: [h] }] });
            // CTC 02: one face pinches to a line, its facets needles in a row; one folds into the
            // face beside it out and back along that line, which rule 43 refuses.
            if (b.status !== 'built' && /\(rule 43\)$/.test(b.detail ?? '')) { folded++; continue; }
            expect(b.status, `${b.reason}: ${b.detail}`).toBe('built');
            expect(b.lostFaces ?? 0).toBe(0);
        }
        expect(solids).toBeGreaterThan(0);
        expect(folded).toBe(name === 'ctc_02_asme1_rc' ? 1 : 0);
    }, 300_000);
});

describe('a sliver of three boundary points', () => {
    // NIST STC 07 AP242-e3, a bore's wall at its rim, in its grid's unit square: the rim runs near u = 0
    // and the wall's inside towards u = 1. R lies a hair off the chord P–Q.
    const P: UvPoint = [0.019583314815968596, 0.5];
    const R: UvPoint = [0.019366181154145002, 0.49650437650285606];
    const Q: UvPoint = [0.013389738944532362, 0.39992554174282147];
    const X: UvPoint = [0.5, 0.375];
    const key = (p: UvPoint) => `${p[0]},${p[1]}`;
    const ring = new Set([P, R, Q].map(key));
    const area = (t: UvTriangle) => (t.b[0] - t.a[0]) * (t.c[1] - t.a[1]) - (t.b[1] - t.a[1]) * (t.c[0] - t.a[0]);

    it('is flipped with the triangle across its chord: no side runs from P to Q', () => {
        const out = flipBoundarySlivers([{ a: P, b: R, c: Q }, { a: X, b: P, c: Q }], key, (p) => ring.has(key(p)));
        expect(out).toHaveLength(2);
        for (const t of out) {
            expect(area(t)).toBeGreaterThan(0);
            const ks = [t.a, t.b, t.c].map(key);
            expect(ks.includes(key(P)) && ks.includes(key(Q))).toBe(false);
            expect(ks).toContain(key(R));
            expect(ks).toContain(key(X));
        }
    });

    it('is kept when a corner is off the ring, or the triangle is not thin', () => {
        const tris = [{ a: P, b: R, c: Q }, { a: X, b: P, c: Q }];
        expect(flipBoundarySlivers(tris, key, (p) => key(p) !== key(R))).toEqual(tris);
        const fat: UvPoint = [0.3, 0.45];
        const fatRing = new Set([P, fat, Q].map(key));
        const t2 = [{ a: P, b: fat, c: Q }, { a: X, b: P, c: Q }];
        expect(flipBoundarySlivers(t2, key, (p) => fatRing.has(key(p)))).toEqual(t2);
    });

    // NIST CTC 02, a tapering strip at its narrow end, in its grid's unit square: C lies off the chord
    // A–B by more than a sliver's share, but the chord's middle, a point of the surface, lies across the
    // edge in space, so cutting A–B there turns a piece over (folded flat on its neighbor: rule 20).
    const A: UvPoint = [0.1875, 0.0042550697008130675];
    const B: UvPoint = [0.125, 0.0019462250913660146];
    const C: UvPoint = [0.17634448109020312, 0.003730580096810569];
    const Y: UvPoint = [0.15625, 0.05];
    const strip = new Set([A, B, C].map(key));
    const wide = [{ a: A, b: B, c: C }, { a: B, b: A, c: Y }];
    const onStrip = (p: UvPoint) => strip.has(key(p));

    it('not thin, is flipped where cutting its chord would turn a piece over in space', () => {
        const out = flipBoundarySlivers(wide, key, onStrip, { cutTurns: () => true, faces: () => true });
        expect(out).not.toEqual(wide);
        for (const t of out) {
            expect(area(t)).toBeGreaterThan(0);
            const ks = [t.a, t.b, t.c].map(key);
            expect(ks.includes(key(A)) && ks.includes(key(B))).toBe(false);
            expect(ks).toContain(key(C));
            expect(ks).toContain(key(Y));
        }
    });

    it('not thin, is kept where the cut turns nothing over, or the flip would', () => {
        expect(flipBoundarySlivers(wide, key, onStrip)).toEqual(wide);
        expect(flipBoundarySlivers(wide, key, onStrip, { cutTurns: () => false, faces: () => true })).toEqual(wide);
        expect(flipBoundarySlivers(wide, key, onStrip, { cutTurns: () => true, faces: () => false })).toEqual(wide);
    });
});
