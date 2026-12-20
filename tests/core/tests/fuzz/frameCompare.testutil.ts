/**
 * Rotate-and-compare for the kernel fuzzer: a mesh a sequence left valid,
 * moved by one seeded rigid motion (a rotation about its center and a
 * shift of a few box diagonals), must read the same in the new frame.
 * The same validator rules fire, every face keeps its surface kind, and
 * each face's area and, on a closed mesh, the volume agree within the linear tolerance band.
 * A difference is a reading that depends on the frame (an axis-aligned
 * box or a world-axis test), not on the shape.
 */
import { Matrix4, Quaternion, Vector3 } from '../../../../packages/kernel/src/core/math/linear';
import type { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { computeFaceSurfaceArea } from '../../../../packages/kernel/src/core/half-edge/FaceArea';
import { computeSignedVolume } from '../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { bakeRigidTransform } from '../../../../packages/kernel/src/core/scene/bakeRigidTransform';
import { fuzzInvariants } from './GeometricFuzzer';

/** A seeded generator (mulberry32), so a sequence's motion replays. */
function seededRandom(seed: number): () => number {
    let t0 = seed >>> 0;
    return () => {
        t0 = (t0 + 0x6d2b79f5) >>> 0;
        let t = t0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * A string seed (the sequence's JSON) folded to 32 bits (FNV-1a hash).
 * @internal
 */
export function frameSeed(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return h >>> 0;
}

/**
 * The rule a validator message names (`rule 8g`, `rule 36b`, …), else its
 * text before the first colon or number, so two frames' messages compare
 * by what fired and not by the coordinates they quote.
 */
function ruleOf(message: string): string {
    const rule = /\brule\s+\d+[a-z]?\b/i.exec(message);
    if (rule) return rule[0].toLowerCase();
    return message.split(/[:\d]/, 1)[0].trim();
}

function rulesFired(mesh: HalfEdgeMesh, geometry: boolean): string[] {
    return [...new Set(fuzzInvariants(mesh, { geometry }).map(ruleOf))].sort();
}

/**
 * Where `mesh` and its copy moved by the rigid motion `seed` picks read
 * differently; empty when they agree. `geometry` is false once the
 * sequence wrote positions by hand (the fuzzer then holds the mesh to the
 * topological rules alone, and its measures are not compared).
 * @internal
 */
export function frameDisagreements(mesh: HalfEdgeMesh, seed: number, geometry: boolean): string[] {
    if (mesh.vertices.size === 0) return [];
    const r = seededRandom(seed);
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    const size = Math.max(hi.distanceTo(lo), 1e-9);
    const c = lo.clone().add(hi).multiplyScalar(0.5);
    const shift = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(3 * size);
    const q = new Quaternion(r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    const matrix = new Matrix4().makeTranslation(c.x + shift.x, c.y + shift.y, c.z + shift.z)
        .multiply(new Matrix4().makeRotationFromQuaternion(q))
        .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));

    const moved = mesh.clone();
    try {
        bakeRigidTransform(moved, matrix);
    } catch (error) {
        return [`the move threw: ${error instanceof Error ? error.message : String(error)}`];
    }

    const out: string[] = [];
    const [before, after] = [rulesFired(mesh, geometry), rulesFired(moved, geometry)];
    if (before.join('|') !== after.join('|')) out.push(`validator: [${before.join(', ')}] here, [${after.join(', ')}] moved`);
    // A face the fuzzer bent by hand off its plane has no one area: its
    // measure is read through a plane of its own choosing. Measures are
    // compared on unbent meshes only, as the geometric rules are.
    if (!geometry) return out;

    let totalArea = 0;
    const areaBand = 1e-6 * size * size;
    for (const f of mesh.faces.values()) {
        const g = moved.faces.get(f.id);
        if (!g) { out.push(`face ${f.id} missing after the move`); continue; }
        if (f.surface?.kind !== g.surface?.kind) out.push(`face ${f.id}: ${f.surface?.kind} here, ${g.surface?.kind} moved`);
        const [a, b] = [computeFaceSurfaceArea(mesh, f), computeFaceSurfaceArea(moved, g)];
        totalArea += Math.abs(a);
        if (Math.abs(a - b) > areaBand * Math.max(1, Math.abs(a) / (size * size))) out.push(`face ${f.id} area ${a} here, ${b} moved`);
    }
    // Only a closed mesh encloses a volume: an open sheet's flux sum
    // depends on where the origin is, so it is not a reading of the shape.
    let closed = mesh.faces.size > 0;
    for (const h of mesh.halfEdges.values()) if (!h.face) { closed = false; break; }
    if (closed) {
        const [v0, v1] = [computeSignedVolume(mesh), computeSignedVolume(moved)];
        if (Math.abs(v0 - v1) > 1e-6 * size * Math.max(totalArea, size * size)) out.push(`volume ${v0} here, ${v1} moved`);
    }
    return out;
}
