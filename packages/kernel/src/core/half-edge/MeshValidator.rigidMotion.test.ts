// The validator's report does not depend on where a model sits or which
// way it is turned. Each model a release saved is validated as it is and
// after a rigid motion (a rotation about a random axis, then a shift):
// sound, and with one thing damaged first (a corner moved, an arc's center
// moved, a curve's control point moved). The two reports must name the
// same problems on the same faces and edges, with the same lengths, and
// each position a message prints must be the first one carried by the motion.
//
// Why: most validator tests build a model square to the axes and damage
// it along one axis, so a check that drops or mistakes one coordinate of a
// dot product, a cross product or a distance still passes them. Turned at
// random, every coordinate carries part of every length.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { cloneHalfEdgeWithMatrix } from '../scene/PlaceMesh';
import type { EdgeCurve } from './EdgeCurve';
import { seeded } from './HandDrawnSolids.testutil';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { loadMesh } from './MeshDocument';
import { validateMesh } from './MeshValidator';

const RELEASES = resolve(__dirname, '../../../../../test-models/releases');
const LATEST = readdirSync(RELEASES).filter((d) => /^\d+\.\d+\.\d+$/.test(d))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)!;
const MODELS = readdirSync(join(RELEASES, LATEST)).filter((f) => f.endsWith('.json') && f !== 'manifest.json').sort();

/** Motions tried on each sound model, and damaged copies made of each model. */
const MOTIONS = 6;
const DAMAGED = 18;

function load(file: string): HalfEdgeMesh {
    const r = loadMesh(JSON.parse(readFileSync(join(RELEASES, LATEST, file), 'utf8')));
    if (!r.ok) throw new Error(`${file}: ${r.error.message}`);
    return r.mesh;
}

/** The model's size: the diagonal of its corners' box, and 1 for a model with one corner (a circle). */
function sizeOf(mesh: HalfEdgeMesh): number {
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    const d = hi.distanceTo(lo);
    return d > 0 ? d : 1;
}

const direction = (next: () => number): Vector3 => {
    for (;;) {
        const d = new Vector3(2 * next() - 1, 2 * next() - 1, 2 * next() - 1);
        const l = d.length();
        if (l > 0.1 && l <= 1) return d.divideScalar(l);
    }
};

/** A rotation about a random axis by a random angle, then a shift of up to 20 each way. */
function motion(next: () => number): Matrix4 {
    const turn = new Quaternion().setFromAxisAngle(direction(next), (2 * next() - 1) * Math.PI);
    return new Matrix4().makeRotationFromQuaternion(turn)
        .setPosition(new Vector3(40 * next() - 20, 40 * next() - 20, 40 * next() - 20));
}

/** Give an edge (both halves, when they hold one record) another curve record. */
function setCurve(h: HalfEdge, curve: EdgeCurve): void {
    const was = h.curve;
    (h as { curve: EdgeCurve }).curve = curve;
    if (h.twin && h.twin.curve === was) (h.twin as { curve: EdgeCurve }).curve = curve;
}

/** Damage one thing, by a twentieth of the model's size in a random direction. Says what. */
function damage(mesh: HalfEdgeMesh, next: () => number, which: number): string {
    const by = direction(next).multiplyScalar(0.05 * sizeOf(mesh));
    const pick = <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)];
    const arcs = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');
    const beziers = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'bezier-cubic');
    if (which % 3 === 1 && arcs.length > 0) {
        const h = pick(arcs);
        const c = h.curve as Extract<EdgeCurve, { type: 'arc' }>;
        setCurve(h, { ...c, center: c.center.clone().add(by) });
        return `the center of arc ${h.id}`;
    }
    if (which % 3 === 2 && beziers.length > 0) {
        const h = pick(beziers);
        const c = h.curve as Extract<EdgeCurve, { type: 'bezier-cubic' }>;
        setCurve(h, { ...c, controls: c.controls.map((p, i) => (i === 1 ? p.clone().add(by.clone().multiplyScalar(4)) : p)) } as EdgeCurve);
        return `a control point of curve ${h.id}`;
    }
    const v = pick([...mesh.vertices.values()]);
    v.position.add(by);
    return `corner ${v.id}`;
}

const N = String.raw`-?\d+(?:\.\d+)?(?:e[-+]?\d+)?`;
const NUMBER = new RegExp(String.raw`(?<![\w.])${N}(?![\w.])`, 'gi');
/** A position as a message prints it: `(x, y, z)`. */
const POINT = new RegExp(String.raw`\((${N}), (${N}), (${N})\)`, 'gi');

interface Read { text: string; numbers: number[]; points: Vector3[] }

/** A report as what is compared: each message with its positions and numbers taken out, and those. */
function read(problems: string[]): Read[] {
    return problems
        .map((p) => {
            const points = [...p.matchAll(POINT)].map((m) => new Vector3(Number(m[1]), Number(m[2]), Number(m[3])));
            const rest = p.replace(POINT, '<point>');
            return { text: rest.replace(NUMBER, '#'), numbers: (rest.match(NUMBER) ?? []).map(Number), points };
        })
        .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

/** The same problems; the same lengths; and each position printed, carried by the motion. */
function expectSameReport(before: string[], after: string[], moved: Matrix4, what: string): void {
    const a = read(before);
    const b = read(after);
    expect(b.map((x) => x.text), what).toEqual(a.map((x) => x.text));
    for (let i = 0; i < a.length; i++) {
        for (let k = 0; k < a[i].numbers.length; k++) {
            const x = a[i].numbers[k];
            const y = b[i].numbers[k];
            // A printed length or cosine: the same to the digits printed, and a little for the motion's rounding.
            expect(Math.abs(x - y), `${what}: ${a[i].text}`).toBeLessThanOrEqual(1e-3 * Math.max(Math.abs(x), Math.abs(y)) + 1e-9);
        }
        for (let k = 0; k < a[i].points.length; k++) {
            // Printed to three places, before and after: a few thousandths, and the shift's size in rounding.
            expect(a[i].points[k].clone().applyMatrix4(moved).distanceTo(b[i].points[k]), `${what}: ${a[i].text}`).toBeLessThanOrEqual(5e-3);
        }
    }
}

describe('reading a report for comparison', () => {
    it('carries a printed position by the motion and compares a printed length as it is', () => {
        const shift = new Matrix4().makeTranslation(10, 0, 0);
        const before = ['Face f: loop leaves near (1.000, 2.000, 3.000) (gap 0.5)'];
        expectSameReport(before, ['Face f: loop leaves near (11.000, 2.000, 3.000) (gap 0.5)'], shift, 'shifted');
        expect(() => expectSameReport(before, before, shift, 'position not moved')).toThrow();
        expect(() => expectSameReport(before, ['Face f: loop leaves near (11.000, 2.000, 3.000) (gap 0.6)'], shift, 'another gap')).toThrow();
    });
});

describe(`MeshValidator: the report is the same wherever the model sits (release ${LATEST} models)`, () => {
    it('reads every scenario of the latest release', () => {
        expect(MODELS.length).toBeGreaterThanOrEqual(10);
    });

    for (const [m, file] of MODELS.entries()) {
        it(`${file}: sound, it stays sound`, () => {
            const next = seeded(1000 + m);
            const mesh = load(file);
            expect(validateMesh(mesh)).toEqual([]);
            for (let k = 0; k < MOTIONS; k++) expect(validateMesh(cloneHalfEdgeWithMatrix(mesh, motion(next))), `motion ${k}`).toEqual([]);
        });

        it(`${file}: damaged, the same problems are reported`, () => {
            const next = seeded(2000 + m);
            for (let k = 0; k < DAMAGED; k++) {
                const mesh = load(file);
                const what = `${damage(mesh, next, k)} moved (case ${k})`;
                const before = validateMesh(mesh);
                const moved = motion(next);
                expectSameReport(before, validateMesh(cloneHalfEdgeWithMatrix(mesh, moved)), moved, what);
            }
        });
    }

    it('the damage is of the kind the validator reports: at least four cases in ten', () => {
        let reported = 0;
        let all = 0;
        for (const [m, file] of MODELS.entries()) {
            const next = seeded(2000 + m);
            for (let k = 0; k < DAMAGED; k++) {
                const mesh = load(file);
                damage(mesh, next, k);
                if (validateMesh(mesh).length > 0) reported++;
                motion(next);
                all++;
            }
        }
        expect(reported).toBeGreaterThanOrEqual(0.4 * all);
    });
});
