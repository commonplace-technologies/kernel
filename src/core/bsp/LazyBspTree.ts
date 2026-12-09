/**
 * The BSP tree a Boolean reads (`MeshBoolean.assembleBoolean`):
 * `buildBspTree`'s tree, each node partitioned the first time a
 * reader reaches it, and only the part of it a reader can reach kept.
 *
 * Memory, not speed, is what this file is about. A cutter through a large
 * curved solid descends into a part of the solid's tree, and every node it
 * visits keeps its on-plane bin and its unread child's input for as long
 * as the tree is read. Under the corpus's box through NIST CTC 04 (a
 * 121k-triangle soup) that was 6.9 million fragments, 1.1 GB live, and the
 * case ran out of Node's default heap. Two things keep it down, neither of
 * which changes what a reader is told:
 *
 * - **Reach.** The tree is read only with the other operand's polygons,
 *   the pieces the classification splits them into, and points of those
 *   pieces, all inside the other operand's bounding box ({@link reachBoxOf}).
 *   Each node carries the part of that box that can arrive at it
 *   (`clipReach`); a child the node's box is wholly on the other side of
 *   is never built and its input never kept.
 * - **Packed bins.** A visited node's on-plane triangles are kept as
 *   coordinates in a `Float64Array`, a third of their size as objects,
 *   and tested there with the same arithmetic ({@link anyPolygonContainsPoint}).
 */

import { Vector3 } from '../math/linear';
import {
    BACK,
    FRONT,
    anyPolygonContainsPoint,
    boxSideOfPlane,
    emptyBox,
    growBox,
    partitionNode,
    pointInTriangle2DXY,
    toRunList,
    type BspNode,
    type BspPolygon,
    type RunList,
    type SourceFaceTag,
} from './BspTree';
import { booleanChord, currentBooleanBand, withBooleanBand, type BooleanBand } from './BooleanScale';
import { hypot3 } from '../math/hypot';

/**
 * `buildBspTree`'s tree, each node partitioned the first time a
 * reader reaches it (its `front` or `back` is read). A node is the
 * eager build's node, from the same input: what a reader sees is the
 * same tree, and a subtree nobody descends into is never built.
 *
 * A Boolean reads one operand's tree only with the other operand's
 * polygons (and the coplanar pieces): a small cutter through a large
 * curved solid descends into a small part of the solid's tree, which
 * built whole split a 255k-triangle soup into six million fragments and
 * three gigabytes (NIST STC 10, corpus). Each node is partitioned under
 * the band the tree was made under (`currentBooleanBand`), whenever and
 * under whatever Boolean it is read: a tree read after its Boolean, or
 * inside another at a different scale, splits as the eager build would.
 *
 * With `reach` ({@link reachBoxOf} of the polygons it will be read with),
 * a child no reader can reach is not kept, and reading it throws: a
 * reader outside `reach` is a caller's bug, never a tree to guess at.
 * @internal
 */
export function lazyBspTree(polygons: readonly BspPolygon[], reach?: ReachBox): BspNode | null {
    return polygons.length === 0 ? null : new LazyBspNode(toRunList(polygons), reach ?? null, currentBooleanBand());
}

/**
 * A box every reader of a tree stays in (min x, y, z, then max x, y, z).
 * @internal
 */
export type ReachBox = Float64Array;

/**
 * The {@link ReachBox} of the polygons a tree will be read with: what a
 * Boolean classifies against one operand's tree is the other operand's
 * polygons, the pieces the classification splits them into (a split
 * vertex lies on an edge between two of the polygons' own vertices), and
 * points of those pieces (centroids). The box is grown by the on-plane
 * band, so a split vertex's rounding cannot leave it.
 * @internal
 */
export function reachBoxOf(polygons: readonly BspPolygon[]): ReachBox {
    const box = emptyBox();
    for (const poly of polygons) growBox(box, poly);
    const band = booleanChord();
    for (let k = 0; k < 3; k++) { box[k] -= band; box[k + 3] += band; }
    return box;
}

/**
 * The part of `box` a reader can carry past `plane` to one side (`sign`
 * 1: front, -1: back), as a box: the bounding box of the points of `box`
 * no further than twice the on-plane band behind that side, grown by the
 * band. A reader goes front from a node only with a vertex read front or
 * on the plane (an on-plane point descends front), so within the band of
 * the plane's front side, and back only with one within the band of its
 * back side; the doubled band and the growth cover the rounding of the
 * distances read here.
 */
function clipReach(box: ReachBox, plane: { anchor: Vector3; normal: Vector3 }, sign: 1 | -1): ReachBox {
    const { anchor, normal } = plane;
    const nLen = hypot3(normal.x, normal.y, normal.z);
    if (!(nLen > 0)) return box;
    const band = booleanChord();
    const ux = sign * normal.x / nLen, uy = sign * normal.y / nLen, uz = sign * normal.z / nLen;
    // Kept: d(p) = u · (p − anchor) + 2·band ≥ 0.
    const d = (x: number, y: number, z: number) => ux * (x - anchor.x) + uy * (y - anchor.y) + uz * (z - anchor.z) + 2 * band;
    const out = emptyBox();
    const add = (x: number, y: number, z: number) => {
        out[0] = Math.min(out[0], x); out[1] = Math.min(out[1], y); out[2] = Math.min(out[2], z);
        out[3] = Math.max(out[3], x); out[4] = Math.max(out[4], y); out[5] = Math.max(out[5], z);
    };
    // Corner i of the box: bit 0 picks x's bound, bit 1 y's, bit 2 z's.
    const corner = (i: number): [number, number, number] => [box[(i & 1) * 3], box[((i >> 1) & 1) * 3 + 1], box[((i >> 2) & 1) * 3 + 2]];
    const dist: number[] = [];
    for (let i = 0; i < 8; i++) {
        const [x, y, z] = corner(i);
        dist[i] = d(x, y, z);
        if (dist[i] >= 0) add(x, y, z);
    }
    // Where the box's edges cross the clipping plane.
    for (let i = 0; i < 8; i++) {
        for (const bit of [1, 2, 4]) {
            const j = i | bit;
            if (j === i || (dist[i] >= 0) === (dist[j] >= 0)) continue;
            const t = dist[i] / (dist[i] - dist[j]);
            const [xi, yi, zi] = corner(i);
            const [xj, yj, zj] = corner(j);
            add(xi + t * (xj - xi), yi + t * (yj - yi), zi + t * (zj - zi));
        }
    }
    // Nothing kept, or a NaN: the whole box (the node's own side test drops a child no reader reaches).
    if (!(out[0] <= out[3] && out[1] <= out[4] && out[2] <= out[5])) return box;
    for (let k = 0; k < 3; k++) {
        out[k] = Math.max(box[k], out[k] - band);
        out[k + 3] = Math.min(box[k + 3], out[k + 3] + band);
    }
    return out;
}

/**
 * A node's on-plane bin of triangles as nine coordinates each, with their
 * normals and source tags by reference.
 */
interface PackedTriangles {
    xyz: Float64Array;
    normals: Vector3[];
    tags: Array<SourceFaceTag | undefined>;
}

/** Bins smaller than this stay as objects: a packed bin's arrays cost more than a few triangles. */
const PACK_MIN = 8;

/**
 * `polys` packed when there are enough of them, else as they are. A
 * polygon of more corners (a split piece, `pushConvexPiece`) is packed as
 * its fan from its first corner, which is how `polygonContains2DProjection`
 * tests it, under the same normal.
 */
function packTriangles(polys: BspPolygon[]): PackedTriangles | BspPolygon[] {
    if (polys.length < PACK_MIN) return polys;
    let count = 0;
    for (const p of polys) count += Math.max(0, p.vertices.length - 2);
    const xyz = new Float64Array(9 * count);
    const normals: Vector3[] = new Array(count);
    const tags: Array<SourceFaceTag | undefined> = new Array(count);
    let i = 0, o = 0;
    for (const p of polys) {
        const v = p.vertices;
        for (let k = 1; k + 1 < v.length; k++, i++) {
            for (const q of [v[0], v[k], v[k + 1]]) { xyz[o++] = q.x; xyz[o++] = q.y; xyz[o++] = q.z; }
            normals[i] = p.normal;
            tags[i] = p.sourceFace;
        }
    }
    return { xyz, normals, tags };
}

function unpackTriangles(bin: PackedTriangles | BspPolygon[]): BspPolygon[] {
    if (Array.isArray(bin)) return bin;
    const { xyz, normals, tags } = bin;
    const out: BspPolygon[] = new Array(normals.length);
    for (let i = 0, o = 0; i < normals.length; i++, o += 9) {
        const vertices = [
            new Vector3(xyz[o], xyz[o + 1], xyz[o + 2]),
            new Vector3(xyz[o + 3], xyz[o + 4], xyz[o + 5]),
            new Vector3(xyz[o + 6], xyz[o + 7], xyz[o + 8]),
        ];
        out[i] = tags[i] === undefined ? { vertices, normal: normals[i] } : { vertices, normal: normals[i], sourceFace: tags[i] };
    }
    return out;
}

/**
 * {@link anyPolygonContainsPoint} over a packed bin: each triangle
 * projected as `polygonContains2DProjection` projects it (the coordinate
 * its normal points most strongly along dropped) and tested by the same
 * sign test, on the same numbers.
 */
function packedContains(bin: PackedTriangles, point: Vector3): boolean {
    const { xyz, normals } = bin;
    const p = [point.x, point.y, point.z];
    for (let i = 0, o = 0; i < normals.length; i++, o += 9) {
        const n = normals[i];
        const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
        // The coordinates kept, in order: (y, z) when x is dropped, (x, z) when y is, (x, y) when z is.
        const u = ax >= ay && ax >= az ? 1 : 0;
        const w = u === 1 || (ay >= ax && ay >= az) ? 2 : 1;
        if (pointInTriangle2DXY(
            p[u], p[w],
            xyz[o + u], xyz[o + w],
            xyz[o + 3 + u], xyz[o + 3 + w],
            xyz[o + 6 + u], xyz[o + 6 + w],
        )) return true;
    }
    return false;
}

class LazyBspNode implements BspNode {
    readonly plane: { anchor: Vector3; normal: Vector3 };
    private readonly onPlane: PackedTriangles | BspPolygon[];
    private frontInput: RunList | null;
    private backInput: RunList | null;
    private frontNode: BspNode | null = null;
    private backNode: BspNode | null = null;
    /** The side no reader reaches (`FRONT` or `BACK`), or 0. */
    private readonly unread: number;
    /** Where this node's readers can be (null: anywhere). */
    private readonly reach: ReachBox | null;
    /** The band of the Boolean the tree was made under: every node is partitioned under it. */
    private readonly band: BooleanBand;

    constructor(input: RunList, reach: ReachBox | null, band: BooleanBand) {
        this.reach = reach;
        this.band = band;
        const splitter = input.polys[0];
        const side = reach ? boxSideOfPlane(reach, splitter.vertices[0], splitter.normal) : -1;
        this.unread = side === FRONT ? BACK : side === BACK ? FRONT : 0;
        const { node, front, back } = withBooleanBand(band, () => partitionNode(input, this.unread));
        this.plane = node.plane!;
        this.onPlane = packTriangles(node.polygons);
        this.frontInput = front.polys.length > 0 ? front : null;
        this.backInput = back.polys.length > 0 ? back : null;
    }

    /** The on-plane bin as polygons: new objects at each read of a packed bin (a split piece as its fan). */
    get polygons(): BspPolygon[] {
        return unpackTriangles(this.onPlane);
    }

    onPlaneContains(point: Vector3): boolean {
        return Array.isArray(this.onPlane) ? anyPolygonContainsPoint(this.onPlane, point) : packedContains(this.onPlane, point);
    }

    get front(): BspNode | null {
        if (this.unread === FRONT) throw new Error('BSP: read past the tree\'s reach (front)');
        if (this.frontInput) {
            const input = this.frontInput;
            this.frontNode = withBooleanBand(this.band, () => new LazyBspNode(input, this.reach && clipReach(this.reach, this.plane, 1), this.band));
            this.frontInput = null;
        }
        return this.frontNode;
    }

    get back(): BspNode | null {
        if (this.unread === BACK) throw new Error('BSP: read past the tree\'s reach (back)');
        if (this.backInput) {
            const input = this.backInput;
            this.backNode = withBooleanBand(this.band, () => new LazyBspNode(input, this.reach && clipReach(this.reach, this.plane, -1), this.band));
            this.backInput = null;
        }
        return this.backNode;
    }
}
