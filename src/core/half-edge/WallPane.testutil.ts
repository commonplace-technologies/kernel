/**
 * Close a loop of wires drawn on a ruled wall into a pane, as the
 * arrangement's host draw does (`HostArrangementDraw`): for the tests that
 * run before the arrangement is loaded, where a kernel draw fills no flat
 * loop (ADR-080 W23). The pane winds counter-clockwise in the wall's
 * `(u, v)`, like its host, and is a hole of it.
 */
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { faceOnWireLoop } from './WireLoopFace';

/** @internal */
export function paneOnWallWires(mesh: HalfEdgeMesh, host: Face, corners: readonly Vertex[]): Face {
    const uv = corners.map((v) => mesh.projectPointToRuledUV(v.position, host)!);
    let area = 0;
    for (let i = 0; i < uv.length; i++) {
        const p = uv[i];
        const q = uv[(i + 1) % uv.length];
        area += p.u * q.v - q.u * p.v;
    }
    const pane = faceOnWireLoop(mesh, area < 0 ? [...corners].reverse() : corners, 'paneOnWallWires');
    mesh.punchHole(host, pane.outerLoop!.twin!);
    return pane;
}
