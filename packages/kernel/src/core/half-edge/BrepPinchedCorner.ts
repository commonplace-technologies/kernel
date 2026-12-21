/**
 * A corner of a B-rep shell that its faces meet at in more than one fan,
 * given a vertex for each fan.
 *
 * `buildBrepShell` refuses such a shell: an opening that passes through
 * the vertex twice (`pinched-opening`: its boundary loop is ambiguous
 * there) or faces that close round it in two fans (`pinched-vertex`); the
 * stored vertex ring holds one fan (ADR-108 D8). A solid read from a file
 * can be pinched so: ABC 00064333 is one closed shell whose two sides
 * meet at one corner, as two cones meet at their tips. ADR-110 ruling 5
 * keeps a pinched solid, its touch split at the point, as the soup's
 * `splitVertexFans` splits a corner where pieces touch.
 *
 * {@link splitPinchedCorners} returns the spec with a vertex added for each
 * fan past the first at such a corner, at the same point, and each edge
 * of that fan moved onto it. The fans are read off the faces' loops: from
 * each half-edge leaving the corner with no face, round through the faces
 * to the one whose twin comes in with none; then each fan that closes
 * round the corner. A corner with an edge from it to itself, or whose
 * half-edges the fans do not each take once, is left as it is, for the
 * builder to refuse.
 * @internal
 */
import type { BrepShellSpec } from './BrepShellBuilder';

/**
 * `spec` with each pinched corner given a vertex per fan, and how many
 * vertices were added; `spec` itself when there is none.
 * @internal
 */
export function splitPinchedCorners(spec: BrepShellSpec): { spec: BrepShellSpec; split: number } {
    const ne = spec.edges.length;
    const origin = (h: number) => (h & 1 ? spec.edges[h >> 1].to : spec.edges[h >> 1].from);
    const twin = (h: number) => h ^ 1;
    const used = new Uint8Array(2 * ne);
    const next = new Int32Array(2 * ne).fill(-1);
    for (const face of spec.faces) {
        for (const loop of face.loops) {
            const hs = loop.map((u) => 2 * u.edge + (u.reversed ? 1 : 0));
            if (hs.some((h) => !(h >= 0 && h < 2 * ne))) return { spec, split: 0 };
            hs.forEach((h, i) => { used[h] = 1; next[h] = hs[(i + 1) % hs.length]; });
        }
    }
    const outgoing = new Map<number, number[]>();
    for (let h = 0; h < 2 * ne; h++) {
        if (!used[h] && !used[twin(h)]) continue;
        const list = outgoing.get(origin(h));
        if (list) list.push(h); else outgoing.set(origin(h), [h]);
    }
    const copy = () => spec.edges.map((e) => ({ ...e }));
    let edges: ReturnType<typeof copy> | null = null;
    const vertices = [...spec.vertices];
    let split = 0;
    for (const [v, out] of outgoing) {
        // Each fan: from a free half-edge leaving v, round through the faces to the one whose twin comes in
        // free; then each fan that closes round v with no free edge.
        const fans: number[][] = [];
        const reached = new Set<number>();
        const round = (f: number) => {
            const fan = [f];
            reached.add(f);
            for (let h = f, guard = 0; guard <= out.length; guard++) {
                const back = twin(h);
                if (!used[back]) break;
                h = next[back];
                if (h < 0 || h === f || reached.has(h)) break;
                fan.push(h);
                reached.add(h);
            }
            fans.push(fan);
        };
        for (const f of out) if (!used[f]) round(f);
        for (const f of out) if (!reached.has(f)) round(f);
        if (fans.length < 2 || fans.flat().length !== out.length) continue;
        if (out.some((h) => spec.edges[h >> 1].from === spec.edges[h >> 1].to)) continue;
        edges ??= copy();
        for (const fan of fans.slice(1)) {
            const k = vertices.push(spec.vertices[v]) - 1;
            for (const h of fan) {
                if (h & 1) edges[h >> 1].to = k; else edges[h >> 1].from = k;
            }
            split++;
        }
    }
    if (!edges) return { spec, split: 0 };
    return { spec: { ...spec, vertices, edges }, split };
}
