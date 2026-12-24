/**
 * The draw fuzzer: draws a random drawing the way the Line and Arc tools
 * do, one segment at a time on an empty mesh, and checks the whole mesh
 * after each.
 */
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { NonManifoldRejection } from '../../../../../packages/kernel/src/core/half-edge/NonManifoldSanitizer';
import { arcFromThreePoints } from '../../../../../packages/kernel/src/core/math/ArcMath';
import { resolveDrawVertex } from '../../../../../packages/kernel/src/core/controller/DrawCommit';
import { DrawRejection, sketchDrawCurve, sketchDrawSegment } from '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';
import type { Drawing, DrawStep, Point } from './arbDrawing';

/** @internal */
export interface DrawFailure {
    /** `invalid`: the mesh breaks a rule. `refused`: a typed refusal. `threw`: any other error. */
    kind: 'invalid' | 'refused' | 'threw';
    /** Index into the drawing's steps. */
    step: number;
    op: DrawStep['op'];
    messages: string[];
    code?: string;
    stack?: string;
}

/**
 * Draws `drawing` and returns the first failure (or null) and the mesh.
 * @internal
 */
export function runDrawing(drawing: Drawing): { failure: DrawFailure | null; mesh: HalfEdgeMesh } {
    const mesh = new HalfEdgeMesh();
    const vertexAt = (p: Point) => resolveDrawVertex(mesh, new Vector3(...p));
    for (const [step, s] of drawing.steps.entries()) {
        const drawPart: (() => void)[] = s.op === 'lines'
            ? s.points.slice(1).map((q, i) => () => {
                const a = vertexAt(s.points[i]);
                const b = vertexAt(q);
                if (a !== b && !mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
            })
            : [() => {
                // The arc runs between the vertices, which may stand a
                // snap away from the points given.
                const [v1, v2] = [vertexAt(s.start), vertexAt(s.end)];
                const [start, through, end] = [v1.position, new Vector3(...s.through), v2.position];
                // (The shrinker moves points: three on a line are no arc.)
                if (through.clone().sub(start).cross(end.clone().sub(start)).length() < 1e-6) return;
                const arc = arcFromThreePoints(start, through, end);
                sketchDrawCurve(mesh, v1, v2, arc, true);
            }];
        for (const draw of drawPart) {
            try {
                draw();
            } catch (e) {
                const refused = e instanceof NonManifoldRejection || e instanceof DrawRejection;
                const code = e instanceof NonManifoldRejection ? e.result.tag : e instanceof DrawRejection ? e.reason : undefined;
                const failure: DrawFailure = { kind: refused ? 'refused' : 'threw', step, op: s.op, messages: [(e as Error).message], stack: (e as Error).stack };
                if (code) failure.code = code;
                return { failure, mesh };
            }
            const errors = validateMesh(mesh).map(String);
            if (errors.length > 0) return { failure: { kind: 'invalid', step, op: s.op, messages: errors }, mesh };
        }
    }
    return { failure: null, mesh };
}
