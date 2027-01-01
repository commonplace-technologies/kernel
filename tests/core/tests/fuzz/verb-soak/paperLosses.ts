/**
 * The verb fuzzer's paper check (Paper launch check, item 20): which faces
 * of a document are not paper, and which of those a step made silently.
 * `VerbFuzzer.ts` fails a step with a loss and none of the warnings a
 * verb states a loss with.
 * @internal
 */
import { Box3, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { developabilityCertificate, isPaperCertificate } from '../../../../../packages/kernel/src/core/analysis/DevelopabilityCertificate';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import type { VerbBecame } from '../../../../../packages/kernel/src/core/verbs/VerbBecame';

/**
 * The warning codes a verb says it made a face that is not paper with: a
 * twisted quad, a hyperbolic paraboloid or a doubly curved surface of
 * revolution made on purpose (carriers plan K7, the `states-loss` verbs).
 * A step that issues one may leave such a face; any other may not.
 * @internal
 */
export const LOSS_CODES: ReadonlySet<string> = new Set([
    'developableBrush.ruled-fallback',
    'loft.not-developable',
    'merge.not-developable',
    'panelize.not-developable',
    'revolve.not-developable',
    'skin.not-developable',
    'sweep.not-developable',
    'transform.not-developable',
]);

/**
 * A face that is not paper: what it is (`<surface kind> <certificate>`) and its corners' box.
 * @internal
 */
export interface NotPaper { what: string; box: Box3 }

/**
 * Each face of the document by `<mesh id>/<face id>`: `null` when paper.
 * @internal
 */
export type PaperMap = Map<string, NotPaper | null>;

/**
 * Every face's paper standing, over the document's meshes by id.
 * @internal
 */
export function paperByFace(meshes: ReadonlyMap<string, HalfEdgeMesh>): PaperMap {
    const out: PaperMap = new Map();
    for (const [def, mesh] of meshes) {
        for (const face of mesh.faces.values()) {
            const c = developabilityCertificate(mesh, face);
            out.set(`${def}/${face.id}`, isPaperCertificate(c) ? null : {
                what: `${face.surface.kind} ${c}`,
                box: new Box3().setFromPoints(mesh.getFaceVertices(face, 'all').map((v) => v.position)),
            });
        }
    }
    return out;
}

/** The surface kind a {@link NotPaper} names. */
const kindOf = (n: NotPaper): string => n.what.slice(0, n.what.indexOf(' '));

/**
 * The faces not paper in `now` that were paper in `was`, or not there. A
 * new face that is not paper is taken for a piece of one that already was
 * not (a cut, a Bake or a push trimming or shifting a loss already
 * stated), and not counted, when the step's `became` names it a piece cut
 * from such a face (`split`), when it lies inside that face's box (grown
 * by half its diagonal, for a curved face's bulge), or when the step
 * removed such a face from the same mesh. The box alone missed a torus
 * face pushed out farther than that: its offset is a torus, and a piece
 * of it the push cut off lay past the box (fuzz hunt b13963747a). A
 * face the step `made` from such a face, of the same surface kind, is its
 * copy: the far side of an Offset wall on a torus face is a torus too
 * (fuzz hunt bb7cc704c4).
 * @internal
 */
export function paperLosses(was: PaperMap, now: PaperMap, became?: VerbBecame): string[] {
    const meshOf = (key: string) => key.slice(0, key.indexOf('/'));
    const parents: Box3[] = [];
    const replaced = new Set<string>();
    for (const [key, n] of was) {
        if (!n) continue;
        parents.push(n.box.clone().expandByScalar(0.5 * n.box.getSize(new Vector3()).length() + 1e-6));
        if (!now.has(key)) replaced.add(meshOf(key));
    }
    // Face ids are a model's own: a Boolean copies the other model's faces
    // in with their ids, so two meshes may hold one id (fuzz hunt
    // 3b3cacd9a1). A piece or a copy is read against the faces of its own
    // mesh, the one `became` speaks of, except the sources `fromOther`
    // names, which are the other operand's: those against any other mesh.
    const lostBefore = new Map<string, string>();
    for (const [key, n] of was) if (n) lostBefore.set(key, kindOf(n));
    const pieceOfLoss = new Set<string>();
    const faceOf = (key: string) => key.slice(key.indexOf('/') + 1);
    const lines = new Map((became?.faces ?? []).map((f) => [f.face, f]));
    for (const [key, n] of now) {
        const f = lines.get(faceOf(key));
        if (!f || !n) continue;
        const own = meshOf(key);
        const other = new Set(f.fromOther ?? []);
        const kinds = (id: string): string[] => (other.has(id)
            ? [...lostBefore].filter(([k]) => meshOf(k) !== own && faceOf(k) === id).map(([, kind]) => kind)
            : lostBefore.has(`${own}/${id}`) ? [lostBefore.get(`${own}/${id}`)!] : []);
        if (f.kind === 'split' && f.from.some((id) => kinds(id).length > 0)) pieceOfLoss.add(key);
        if (f.kind === 'made' && f.from.some((id) => kinds(id).includes(kindOf(n)))) pieceOfLoss.add(key);
    }
    const out: string[] = [];
    for (const [key, n] of now) {
        if (!n) continue;
        if (was.has(key)) {
            if (was.get(key) !== null) continue;
        } else if (pieceOfLoss.has(key)
            || replaced.has(meshOf(key)) || parents.some((b) => b.containsBox(n.box))) continue;
        out.push(`${was.has(key) ? 'a paper face became' : 'a new face is'} not paper: ${n.what}`);
    }
    return out.sort();
}
