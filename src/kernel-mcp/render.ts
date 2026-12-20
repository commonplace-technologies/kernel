/**
 * A picture of the scene for an agent to look at: the models' tessellation
 * drawn by a small software rasterizer (orthographic, depth-buffered, lit
 * from the viewer) with the edges on top, written as a PNG. No GPU and no
 * dependency beyond Node's zlib, so it runs wherever the server does.
 */
import { kernelTessellation, type HalfEdgeMesh, type Point3 } from '@commonplace-technologies/kernel';
import type { Model } from '@commonplace-technologies/kernel/step-support';

/** A point or direction as `[x, y, z]`. */
export type Vec3 = [number, number, number];

/** Named views: the direction the camera looks along (Z up). */
export const VIEWS = {
    /** From the front right, above. */
    iso: [-1, 1, -0.8],
    /** From the back left, above. */
    'iso-back': [1, -1, -0.8],
    /** Straight down. */
    top: [0, 0, -1],
    /** Straight up. */
    bottom: [0, 0, 1],
    /** From the front, looking along +Y. */
    front: [0, 1, 0],
    /** From the back, looking along −Y. */
    back: [0, -1, 0],
    /** From the left, looking along +X. */
    left: [1, 0, 0],
    /** From the right, looking along −X. */
    right: [-1, 0, 0],
} as const satisfies Record<string, Readonly<Vec3>>;
/** The name of one of the named views. */
export type ViewName = keyof typeof VIEWS;

/** Model fill colors, in order (RGB). */
const PALETTE: Vec3[] = [
    [214, 196, 160], [150, 180, 210], [200, 150, 140], [160, 200, 160], [200, 180, 220], [230, 210, 120],
];

/** One model to draw. */
export interface RenderModel {
    /** The model's name. Models are colored in the order given. */
    readonly name: string;
    /** The model. */
    readonly model: Model;
}

/**
 * One model to draw, given by its structure.
 * @deprecated Give a {@link RenderModel}; this name goes in 0.3.0.
 */
export interface RenderBody {
    /** The model's name. */
    readonly name: string;
    /** The model's geometry. */
    readonly mesh: HalfEdgeMesh;
}

/** How to draw: where the camera looks and how large the picture is. */
export interface RenderOptions {
    /** The direction the camera looks along. */
    readonly direction: Point3;
    /** Width and height in pixels. */
    readonly size: number;
}

const sub = (a: Point3, b: Point3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point3, b: Point3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Point3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
};

/** The camera's right, up and forward axes for a view direction, keeping Z up on screen where it can. */
function cameraBasis(direction: Point3): { readonly right: Vec3; readonly up: Vec3; readonly forward: Vec3 } {
    const forward = unit(direction);
    const worldUp: Vec3 = Math.abs(forward[2]) > 0.999 ? [0, 1, 0] : [0, 0, 1];
    const right = unit(cross(forward, worldUp));
    const up = cross(right, forward);
    return { right, up, forward };
}

/** An 8-bit RGB raster, row after row from the top. */
export interface Raster {
    /** The pixels: three bytes (red, green, blue) each, row after row from the top. */
    readonly rgb: Uint8Array;
    /** Width in pixels. */
    readonly width: number;
    /** Height in pixels. */
    readonly height: number;
}

/** Render the models to an RGB raster, or null when there is nothing to draw. */
export function renderImage(models: readonly (RenderModel | RenderBody)[], options: RenderOptions): Raster | null {
    const { right, up, forward } = cameraBasis(options.direction);
    const W = options.size;
    const H = options.size;

    type Tri = { a: Vec3; b: Vec3; c: Vec3; n: Vec3; color: Vec3 };
    const tris: Tri[] = [];
    const lines: Vec3[][] = [];
    for (const [i, drawn] of models.entries()) {
        const frame = kernelTessellation('model' in drawn ? drawn.model : drawn.mesh).frame({ curvature: false, faceDebug: false });
        const color = PALETTE[i % PALETTE.length];
        for (const f of frame.faces) {
            const p = f.positions;
            const nrm = f.normals;
            for (let t = 0; t + 2 < f.triangleVertexCount; t += 3) {
                const v = (k: number): Vec3 => [p[3 * (t + k)], p[3 * (t + k) + 1], p[3 * (t + k) + 2]];
                const a = v(0), b = v(1), c = v(2);
                let n = cross(sub(b, a), sub(c, a));
                if (nrm && nrm.length >= 3 * (t + 3)) {
                    const sn: Vec3 = [
                        nrm[3 * t] + nrm[3 * t + 3] + nrm[3 * t + 6],
                        nrm[3 * t + 1] + nrm[3 * t + 4] + nrm[3 * t + 7],
                        nrm[3 * t + 2] + nrm[3 * t + 5] + nrm[3 * t + 8],
                    ];
                    if (Math.hypot(...sn) > 1e-9) n = sn;
                }
                tris.push({ a, b, c, n: unit(n), color });
            }
        }
        for (const e of frame.edges) {
            const pts: Vec3[] = [];
            for (let k = 0; k + 2 < e.points.length; k += 3) pts.push([e.points[k], e.points[k + 1], e.points[k + 2]]);
            if (pts.length >= 2 && !e.soft) lines.push(pts);
        }
    }
    if (tris.length === 0 && lines.length === 0) return null;

    // Project to the camera plane and fit the picture with a margin.
    const project = (p: Vec3): Vec3 => [dot(p, right), dot(p, up), dot(p, forward)];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const grow = (p: Vec3) => {
        const q = project(p);
        minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]);
        minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]);
    };
    for (const t of tris) { grow(t.a); grow(t.b); grow(t.c); }
    for (const l of lines) for (const p of l) grow(p);
    const span = Math.max(maxX - minX, maxY - minY) || 1;
    const scale = (Math.min(W, H) * 0.86) / span;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const toScreen = (p: Vec3): Vec3 => {
        const q = project(p);
        return [W / 2 + (q[0] - cx) * scale, H / 2 - (q[1] - cy) * scale, q[2]];
    };

    const rgb = new Uint8Array(W * H * 3);
    for (let y = 0; y < H; y++) {
        // A soft vertical gradient behind the model.
        const g = 250 - Math.round((y / H) * 18);
        for (let x = 0; x < W; x++) rgb.set([g, g, g + 2], 3 * (y * W + x));
    }
    const depth = new Float32Array(W * H).fill(Infinity);
    const light = unit([-0.35, 0.5, -1]); // camera space: toward the light, up and left of the viewer

    for (const t of tris) {
        const A = toScreen(t.a), B = toScreen(t.b), C = toScreen(t.c);
        const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
        if (Math.abs(area) < 1e-12) continue;
        // Two-sided: shade by the side that faces the camera.
        const nc: Vec3 = [dot(t.n, right), dot(t.n, up), dot(t.n, forward)];
        const facing = nc[2] > 0 ? ([-nc[0], -nc[1], -nc[2]] as Vec3) : nc;
        const lambert = Math.max(0, dot(facing, light));
        const shade = 0.42 + 0.58 * lambert;
        const col = t.color.map((c) => Math.min(255, Math.round(c * shade))) as unknown as Vec3;
        const x0 = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0])));
        const x1 = Math.min(W - 1, Math.ceil(Math.max(A[0], B[0], C[0])));
        const y0 = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1])));
        const y1 = Math.min(H - 1, Math.ceil(Math.max(A[1], B[1], C[1])));
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const px = x + 0.5, py = y + 0.5;
                const w0 = ((B[0] - px) * (C[1] - py) - (B[1] - py) * (C[0] - px)) / area;
                const w1 = ((C[0] - px) * (A[1] - py) - (C[1] - py) * (A[0] - px)) / area;
                const w2 = 1 - w0 - w1;
                if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
                const z = w0 * A[2] + w1 * B[2] + w2 * C[2];
                const i = y * W + x;
                if (z >= depth[i]) continue;
                depth[i] = z;
                rgb[3 * i] = col[0]; rgb[3 * i + 1] = col[1]; rgb[3 * i + 2] = col[2];
            }
        }
    }

    // Edges on top, hidden where a face is nearer by more than a small bias.
    const bias = span * 0.004;
    const plot = (x: number, y: number, z: number) => {
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= W || yi >= H) return;
        const i = yi * W + xi;
        if (z > depth[i] + bias) return;
        rgb[3 * i] = 40; rgb[3 * i + 1] = 40; rgb[3 * i + 2] = 48;
    };
    for (const l of lines) {
        for (let k = 0; k + 1 < l.length; k++) {
            const P = toScreen(l[k]), Q = toScreen(l[k + 1]);
            const n = Math.max(1, Math.ceil(Math.hypot(Q[0] - P[0], Q[1] - P[1])));
            for (let s = 0; s <= n; s++) {
                const u = s / n;
                plot(P[0] + (Q[0] - P[0]) * u, P[1] + (Q[1] - P[1]) * u, P[2] + (Q[2] - P[2]) * u);
            }
        }
    }
    return { rgb, width: W, height: H };
}

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

/**
 * An 8-bit RGB PNG. `deflate` compresses to the zlib format (RFC 1950), as
 * the PNG data chunk holds it: Node's `deflateSync`, say.
 */
export function encodePng({ rgb, width, height }: Raster, deflate: (raw: Uint8Array) => Uint8Array): Uint8Array {
    const raw = new Uint8Array(height * (1 + width * 3));
    for (let y = 0; y < height; y++) {
        raw[y * (1 + width * 3)] = 0; // filter: none
        raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (1 + width * 3) + 1);
    }
    const header = new Uint8Array(13);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, width);
    hv.setUint32(4, height);
    header[8] = 8; // bit depth
    header[9] = 2; // color type: RGB
    const parts = [
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflate(raw)),
        chunk('IEND', new Uint8Array(0)),
    ];
    const total = parts.reduce((s, p) => s + p.length, 0);
    const png = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) { png.set(p, offset); offset += p.length; }
    return png;
}
