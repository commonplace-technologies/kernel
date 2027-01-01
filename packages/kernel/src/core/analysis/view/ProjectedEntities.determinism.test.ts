/**
 * Issue #1740 — the plan projection does not depend on the random ids:
 * each projected edge's polyline ran along whichever half of its pair had
 * the smaller id, so every edge flipped direction under the other stream.
 * The A/B (ids pinned to a counter, ascending then descending) and the
 * kernel's own cases are in `half-edge/CanonicalHalfEdge.determinism.test.ts`.
 */
import { describe, it, expect, vi } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { projectMeshesToPlane } from './ProjectedEntities';
import { projectionPlaneFrame } from './ProjectionPlaneFrame';

const uuidState = vi.hoisted(() => ({ n: 0, descending: false }));
vi.mock('../../half-edge/EntityId', async (importOriginal) => {
    const v4 = () => {
        const n = uuidState.n++;
        const key = uuidState.descending ? 1e12 - n : n;
        return `id1740-${key.toString(36).padStart(10, '0')}`;
    };
    return { ...await importOriginal<typeof import('../../half-edge/EntityId')>(), newEntityId: () => v4(), randomUuid: () => v4() };
});

/** Creation index of an id minted by the mock — the same in both streams. */
function creationIndex(id: string): number {
    const key = parseInt(id.slice('id1740-'.length), 36);
    return uuidState.descending ? 1e12 - key : key;
}

/** Author with ids ascending, then descending; return both signatures. */
function underBothStreams(build: () => string): [string, string] {
    uuidState.n = 0;
    uuidState.descending = false;
    const asc = build();
    uuidState.n = 0;
    uuidState.descending = true;
    const desc = build();
    uuidState.descending = false;
    return [asc, desc];
}

const fmt = (x: number) => (Math.abs(x) < 5e-7 ? 0 : x).toFixed(6);
const pt = (v: { x: number; y: number; z?: number }) =>
    `${fmt(v.x)},${fmt(v.y)}${v.z === undefined ? '' : `,${fmt(v.z)}`}`;

describe('issue #1740 — the plan projection does not depend on the uuid stream', () => {
    // Pre-fix: each projected edge's polyline ran along whichever half had
    // the smaller id, so every edge flipped direction under the other stream.
    for (const [name, worldMatrix] of [
        ['identity placement', new Matrix4()],
        ['rotated off-origin placement', new Matrix4()
            .makeRotationAxis(new Vector3(0.36, 0.48, -0.8).normalize(), 0.7)
            .setPosition(13.7, -4.2, 6.1)],
    ] as const) {
        it(`projecting a cuboid onto a plan (projectMeshesToPlane), ${name}`, () => {
            const origin = new Vector3().setFromMatrixPosition(worldMatrix);
            const frame = projectionPlaneFrame({
                position: [origin.x, origin.y, origin.z + 10],
                lookAt: [origin.x, origin.y, origin.z],
                up: [0, 1, 0],
            });
            const [asc, desc] = underBothStreams(() => {
                const mesh = new HalfEdgeMesh();
                addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
                return projectMeshesToPlane([{ mesh, worldMatrix }], frame, { kind: 'halfspace' })
                    .map((e) => `${e.kind} #${creationIndex(e.sourceId)} ${e.cutClass} ${e.points.map(pt).join(' ')}`)
                    .join('\n');
            });
            expect(desc).toBe(asc);
        });
    }
});
