/**
 * ADR-120 P3 — the pick's face spheres, kept between sweeps by the change
 * journal.
 *
 * One row per face, in the mesh's face order: the face, its id, whether
 * it is an interior face, and its bounding sphere packed four numbers to a
 * row. A sweep reads the rows, not the faces: a face is visited again
 * only when its sphere must be read afresh. That is when the journal says
 * the face, one of its half-edges or a corner was written, and for every
 * face whose sphere is not read off its corners alone (curved, patch and
 * host faces, whose bounds read records the journal does not see).
 *
 * The rows are rebuilt from the mesh when its face map's order may have
 * changed (an entry added, removed or cleared) or the journal cannot say
 * what changed.
 * @internal
 */
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { computeFaceBoundingSphere, sphereWithinReach, type FaceBoundingSphere, type FaceSweepReach } from './FaceBounds';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { hostEnvVar, KERNEL_SELF_CHECKS } from '../hostEnvironment';

/**
 * Under vitest, every sphere read from a row is checked against one read
 * afresh (ADR-120 D6: the journal is never trusted untested); not while
 * `PICK_BENCH=1` times the pick, which the check would double.
 */
const CHECK_ROWS: boolean =
    KERNEL_SELF_CHECKS
    && hostEnvVar('PICK_BENCH') !== '1';

/**
 * The sphere rows of one journaled mesh.
 * @internal
 */
export class FaceSphereTable {
    private readonly mesh: HalfEdgeMesh;
    private readonly faces: JournalMap<Face>;
    private readonly reader: JournalReader;
    /** The face map's `shape` the rows were built at; -1 before the first build. */
    private shape = -1;
    private rowFaces: Face[] = [];
    private rowIds: string[] = [];
    private interior = new Uint8Array(0);
    /** 1 where the row's sphere is current. */
    private valid = new Uint8Array(0);
    /** cx, cy, cz, maxRsq per row. */
    private spheres = new Float64Array(0);
    /** The rows at each vertex ({@link cornerIndex}); `null` until needed, and after a half-edge is written. */
    private atVertex: Map<Vertex, number[]> | null = null;

    constructor(mesh: HalfEdgeMesh, faces: JournalMap<Face>) {
        this.mesh = mesh;
        this.faces = faces;
        this.reader = mesh.journal.listen();
    }

    /**
     * Visit every face (or every exterior one) with its sphere, in the
     * mesh's face order, until `visit` returns `true`; with `near`, only
     * the faces within that reach of its ray. `enter` is told each face
     * before its visit.
     */
    sweep(
        exterior: boolean,
        near: FaceSweepReach | null,
        enter: (face: Face) => void,
        visit: (faceId: string, sphere: Readonly<FaceBoundingSphere>) => boolean | void,
    ): void {
        this.refresh();
        const { rowFaces, rowIds, interior, valid, spheres } = this;
        const sphere: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        for (let i = 0, n = rowFaces.length; i < n; i++) {
            if (exterior && interior[i] === 1) continue;
            const face = rowFaces[i];
            const k = i * 4;
            if (valid[i] === 1) {
                // The row is checked before the cull, so a stale row cannot hide a face.
                if (CHECK_ROWS) checkRow(face, spheres, k);
                if (near && !sphereWithinReach(near, spheres[k], spheres[k + 1], spheres[k + 2], spheres[k + 3])) continue;
                sphere.cx = spheres[k]; sphere.cy = spheres[k + 1]; sphere.cz = spheres[k + 2]; sphere.maxRsq = spheres[k + 3];
            } else {
                if (computeFaceBoundingSphere(face, null, sphere)) {
                    spheres[k] = sphere.cx; spheres[k + 1] = sphere.cy; spheres[k + 2] = sphere.cz; spheres[k + 3] = sphere.maxRsq;
                    valid[i] = 1;
                }
                if (near && !sphereWithinReach(near, sphere.cx, sphere.cy, sphere.cz, sphere.maxRsq)) continue;
            }
            enter(face);
            if (visit(rowIds[i], sphere) === true) break;
        }
    }

    /** Bring the rows up to date with the journal. */
    private refresh(): void {
        const read = this.reader.read();
        if (read.untracked || this.faces.shape !== this.shape) {
            this.rebuild();
            return;
        }
        // A half-edge written may have changed a face's corners: the
        // corner index is read again when next needed.
        for (const e of read.entities) {
            if (e instanceof JournaledHalfEdge) { this.atVertex = null; break; }
        }
        for (const e of read.entities) {
            if (e instanceof JournaledFace) {
                const i = this.rowOf(e);
                if (i >= 0) {
                    this.valid[i] = 0;
                    this.interior[i] = e.kind === 'interior' ? 1 : 0;
                }
            } else if (e instanceof JournaledHalfEdge) {
                this.forget(e.face);
            } else if (e instanceof JournaledVertex) {
                const rows = (this.atVertex ??= this.cornerIndex()).get(e);
                if (rows) for (const i of rows) this.valid[i] = 0;
            }
        }
    }

    /**
     * The rows of the faces each vertex is an outline corner of: what a
     * kept sphere reads. Read off the faces, not the vertex's ring, which
     * does not reach a second fan that meets the first only at the vertex.
     */
    private cornerIndex(): Map<Vertex, number[]> {
        const out = new Map<Vertex, number[]>();
        const bound = this.mesh.loopWalkBound();
        const { rowFaces } = this;
        for (let i = 0; i < rowFaces.length; i++) {
            const start = rowFaces[i].outerLoop;
            let h = start;
            for (let k = 0; h && k < bound; k++) {
                const list = out.get(h.vertex);
                if (list) { if (list[list.length - 1] !== i) list.push(i); } else out.set(h.vertex, [i]);
                h = h.next;
                if (h === start) break;
            }
        }
        return out;
    }

    private rebuild(): void {
        const n = this.faces.size;
        const rowFaces: Face[] = new Array(n);
        const rowIds: string[] = new Array(n);
        const interior = new Uint8Array(n);
        let i = 0;
        for (const face of this.faces.values()) {
            rowFaces[i] = face;
            rowIds[i] = face.id;
            interior[i] = face.kind === 'interior' ? 1 : 0;
            if (face instanceof JournaledFace) face._slot = i;
            i++;
        }
        this.rowFaces = rowFaces;
        this.rowIds = rowIds;
        this.interior = interior;
        this.valid = new Uint8Array(n);
        this.spheres = new Float64Array(n * 4);
        this.shape = this.faces.shape;
        this.atVertex = null;
    }

    private rowOf(face: JournaledFace): number {
        const i = face._slot;
        return i >= 0 && i < this.rowFaces.length && this.rowFaces[i] === face ? i : -1;
    }

    private forget(face: Face | null): void {
        if (!(face instanceof JournaledFace)) return;
        const i = this.rowOf(face);
        if (i >= 0) this.valid[i] = 0;
    }
}

function checkRow(face: Face, spheres: Float64Array, k: number): void {
    const fresh: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    computeFaceBoundingSphere(face, null, fresh);
    if (!Object.is(fresh.cx, spheres[k]) || !Object.is(fresh.cy, spheres[k + 1])
        || !Object.is(fresh.cz, spheres[k + 2]) || !Object.is(fresh.maxRsq, spheres[k + 3])) {
        throw new Error(`KernelPick: stale sphere cached for face ${face.id}`);
    }
}
