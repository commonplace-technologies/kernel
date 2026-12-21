/**
 * The traditional crane, folded from the bird base by layer folds through
 * the kernel package's own entry: the bird base by `fold` (one crease
 * driven to flat, its marks choosing the branch), then `foldLayers` for
 * each step after it. The legs narrowed to the center line, front and
 * back; the legs reversed up into neck and tail; the neck's tip reversed
 * into a head; the wings folded down at the shoulders. Every step must
 * commit, keep the square sheet (no stretch), and leave a valid model;
 * the crane unfolds into one piece, saves and reloads, and undoes back
 * to the bird base.
 *
 * The 2D frame: O the paper's center at (0, 0); x toward the legs' tips
 * (A = C, at √½); y toward the kite corner Pb; the front faces the viewer.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../../packages/kernel/src/core/math/linear';
import { fold, loadKernel, markCrease, validate } from '../../../packages/kernel/src/kernel/index';
import { setMeshPostconditionGate } from '../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { foldLayers, unfold } from '../../../packages/kernel/src/kernel/experimental';
import { activeMesh } from '../../../packages/kernel/src/core/verbs/VerbCore';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { readFoldSheet } from '../../../packages/kernel/src/core/folding/FoldSheet';
import { foldStepsOn } from '../../../packages/kernel/src/core/folding/FoldSequence';
import { layerOrder } from '../../../packages/kernel/src/core/folding/LayerOrder';
import { meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

const t = 0.5 * Math.tan(Math.PI / 8);
const PTS: Record<string, [number, number]> = {
    A: [0, 0], Mb: [0.5, 0], B: [1, 0], Mr: [1, 0.5], C: [1, 1], Mt: [0.5, 1], D: [0, 1], Ml: [0, 0.5],
    O: [0.5, 0.5], Pb: [0.5, t], Pr: [1 - t, 0.5], Pt: [0.5, 1 - t], Pl: [t, 0.5],
};
const OUTLINE = ['A', 'Mb', 'B', 'Mr', 'C', 'Mt', 'D', 'Ml'];
/** Ku and Demaine 2016, Fig. 8: the diagonal, the cross to the diamond, the diamond's sides along the diagonal, the kite lines. */
const CREASES: [string, string, 'M' | 'V'][] = [
    ['A', 'O', 'M'], ['O', 'C', 'M'], ['O', 'Pb', 'V'], ['O', 'Pt', 'V'], ['O', 'Pl', 'V'], ['O', 'Pr', 'V'], ['Pl', 'Pt', 'M'], ['Pb', 'Pr', 'M'],
    ['A', 'Pb', 'V'], ['A', 'Pl', 'V'], ['B', 'Pb', 'V'], ['B', 'Pr', 'V'], ['C', 'Pr', 'V'], ['C', 'Pt', 'V'], ['D', 'Pt', 'V'], ['D', 'Pl', 'V'],
];

type Kind = 'to-front' | 'to-back' | 'inside-reverse' | 'outside-reverse';

async function birdBase() {
    const mesh = new HalfEdgeMesh();
    const v = new Map(Object.entries(PTS).map(([k, [x, y]]) => [k, mesh.addVertex(new Vector3(x, y, 0))]));
    for (let i = 0; i < OUTLINE.length; i++) mesh.makeFaceEdge(v.get(OUTLINE[i])!, v.get(OUTLINE[(i + 1) % OUTLINE.length])!);
    const on = new Set(OUTLINE);
    const left = CREASES.map(([a, b]) => [a, b]);
    while (left.length) {
        let i = left.findIndex(([a, b]) => on.has(a) && on.has(b));
        if (i < 0) i = left.findIndex(([a, b]) => on.has(a) || on.has(b));
        const [a, b] = left.splice(i, 1)[0];
        const [from, to] = on.has(a) ? [a, b] : [b, a];
        mesh.makeFaceEdge(v.get(from)!, v.get(to)!);
        on.add(a); on.add(b);
    }
    const edge = (a: string, b: string) => [...mesh.halfEdges.values()].find((h) =>
        (h.twin!.vertex === v.get(a) && h.vertex === v.get(b)) || (h.twin!.vertex === v.get(b) && h.vertex === v.get(a)))!.id;
    const ctx = meshVerbContext(mesh);
    for (const kind of ['M', 'V'] as const) {
        const r = await markCrease(ctx, { edgeIds: CREASES.filter((c) => c[2] === kind).map(([a, b]) => edge(a, b)), kind: kind === 'M' ? 'mountain' : 'valley' });
        expect(r.ok).toBe(true);
    }
    for (let d = 5; d <= 180; d += 5) {
        const r = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles: [{ edgeId: edge('A', 'O'), degrees: d }] });
        expect(r.ok && r.value!.outcome).toBe('reached');
    }
    return { ctx, v };
}

describe('the crane, folded from the bird base by layer folds', () => {
    it('folds, keeps the sheet, unfolds to one piece and undoes to the bird base', async () => {
        await loadKernel();
        setMeshPostconditionGate(true);
        const { ctx, v } = await birdBase();
        const cur = () => activeMesh(ctx);
        const faces = () => [...cur().faces.keys()];
        const baseFaces = cur().faces.size;

        const P = (n: string) => cur().vertices.get(v.get(n)!.id)!.position.clone();
        const O = P('O'), ex = P('A').sub(O).normalize();
        const q0 = kernelQuery(cur())!;
        const ey = new Vector3(...q0.face(q0.faceIds()[0])!.normal!).cross(ex).normalize();
        if (P('Pb').sub(O).dot(ey) < 0) ey.negate();
        const up = ex.clone().cross(ey).normalize();
        const W = (x: number, y: number) => O.clone().addScaledVector(ex, x).addScaledVector(ey, y).toArray() as [number, number, number];
        const to2 = (p: Vector3) => { const d = p.clone().sub(O); return [d.dot(ex), d.dot(ey)] as const; };

        /** The panels under a 2D point, front first, by the stack's derived layer order. */
        const facesAt = (x: number, y: number): string[] => {
            const q = kernelQuery(cur())!;
            const s = readFoldSheet(q, faces());
            if (!s.ok) throw new Error(s.reason);
            const last = foldStepsOn(q, s.sheet)!.at(-1)!.angles;
            const ang = Float64Array.from(s.sheet.creases, (cr, k) => Math.abs(cr.angle0) < 0.01 ? 0
                : Math.sign(Math.PI - Math.abs(cr.angle0) > 1e-5 ? cr.angle0 : last[k]) * Math.PI);
            const pos = Float64Array.from(s.sheet.positions);
            for (let i = 0; i < pos.length / 3; i++) {
                const h = (pos[i * 3] - O.x) * up.x + (pos[i * 3 + 1] - O.y) * up.y + (pos[i * 3 + 2] - O.z) * up.z;
                pos[i * 3] -= h * up.x; pos[i * 3 + 1] -= h * up.y; pos[i * 3 + 2] -= h * up.z;
            }
            const o = layerOrder(s.sheet, pos, ang, 0, { up: [up.x, up.y, up.z] });
            if (o.verdict !== 'order') throw new Error(o.verdict);
            const inside = (loop: readonly string[]) => {
                const pts = loop.map((id) => to2(cur().vertices.get(id)!.position));
                let w = false;
                for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
                    if ((pts[i][1] > y) !== (pts[j][1] > y) && x < ((pts[j][0] - pts[i][0]) * (y - pts[i][1])) / (pts[j][1] - pts[i][1]) + pts[i][0]) w = !w;
                }
                return w;
            };
            const here = s.sheet.panelIds.map((f, i) => ({ f, i })).filter(({ f }) => inside(q.face(f)!.outline));
            const top = (a: number, b: number) => o.above.get(a < b ? `${a},${b}` : `${b},${a}`);
            const score = (a: { i: number }) => here.filter((b) => b !== a && top(a.i, b.i) === a.i).length;
            return here.sort((a, b) => score(b) - score(a)).map(({ f }) => f);
        };
        /** The largest panel whose front faces the viewer: `to-front` means toward the viewer. */
        const frontFace = () => {
            const q = kernelQuery(cur())!;
            return q.faceIds().map((f) => q.face(f)!).filter((r) => new Vector3(...r.normal!).dot(up) > 0.5)
                .sort((a, b) => (b.area ?? 0) - (a.area ?? 0))[0].id;
        };
        const step = async (layer: string, from: [number, number], deg: number, moving: [number, number], kind: Kind) => {
            const a = (deg * Math.PI) / 180;
            const r = await foldLayers(ctx, {
                faceIds: faces(), layerFaceIds: [layer], kind, groundFaceId: frontFace(),
                from: W(...from), to: W(from[0] + Math.cos(a), from[1] + Math.sin(a)), moving: W(...moving),
            });
            if (!r.ok) throw new Error(`${kind}: ${r.error!.code}: ${r.error!.message}`);
            expect(r.value!.sheet).toBe('kept');
            expect(validate(cur()).problems).toEqual([]);
            return r.value!;
        };

        const A = Math.SQRT1_2;
        // 1. Narrow the legs: each lower side of the front flap to the center line, then the back.
        await step(facesAt(0.2, 0.18)[0], [A, 0], 180 - 11.25, [0.2, 0.18], 'to-front');
        await step(facesAt(0.2, -0.18)[0], [A, 0], 180 + 11.25, [0.2, -0.18], 'to-front');
        await step(facesAt(0.2, 0.18).at(-1)!, [A, 0], 180 - 11.25, [0.2, 0.18], 'to-back');
        await step(facesAt(0.2, -0.18).at(-1)!, [A, 0], 180 + 11.25, [0.2, -0.18], 'to-back');
        // 2. Reverse the legs up, inside, into neck and tail.
        await step(facesAt(0.6, 0.02)[0], [0.3, 0], 67.5, [0.6, 0.02], 'inside-reverse');
        await step(facesAt(0.6, -0.02)[0], [0.3, 0], -67.5, [0.6, -0.02], 'inside-reverse');
        // 3. The head: reverse the neck's tip, outside.
        const head = await step(facesAt(0.06, 0.255)[0], [0.067, 0.233], (60 + 135) / 2, [0.06, 0.255], 'outside-reverse');
        expect(head.movedFaceIds.length).toBeGreaterThan(1);
        // 4. The wings down, along the line through the shoulders: where each
        //    narrowing crease meets the petal's side Pb–B.
        const d = [Math.cos((168.75 * Math.PI) / 180), Math.sin((168.75 * Math.PI) / 180)];
        const Pb = [A - 0.5, A - 0.5], B = [A - 1, 0];
        const e = [B[0] - Pb[0], B[1] - Pb[1]];
        const s = ((Pb[0] - A) * e[1] - Pb[1] * e[0]) / (d[0] * e[1] - d[1] * e[0]);
        const shoulder = A + s * d[0];
        await step(facesAt(-0.2, 0)[0], [shoulder, 0], 90, [-0.2, 0], 'to-front');
        await step(facesAt(-0.2, 0).at(-1)!, [shoulder, 0], 90, [-0.2, 0], 'to-back');

        expect(cur().faces.size).toBeGreaterThan(baseFaces);
        const net = unfold(cur(), undefined, { connect: true });
        expect(net.islands).toHaveLength(1);
        expect(net.refused).toEqual([]);

        const reloaded = new HalfEdgeMesh();
        reloaded.fromJSON(cur().toJSON());
        expect(reloaded.faces.size).toBe(cur().faces.size);

        // Each layer fold is one undo step.
        for (let i = 0; i < 9; i++) ctx.commandManager.undo();
        expect(cur().faces.size).toBe(baseFaces);
    }, 120_000);
});
