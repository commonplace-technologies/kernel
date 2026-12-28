import type { WobbleParams } from "./displayStyles";
export type Vec3 = readonly [
    number,
    number,
    number
];
const CLOSED_REL = 1e-9;
const SAMPLES_PER_CELL = 6;
const BOW_PER_LENGTH = 0.01;
const OVERSHOOT_PER_ROUGHNESS = 2;
const MIN_LENGTH = 0.001;
function mulberry32(seed: number): () => number {
    let a = seed | 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function edgeSeed(s: Vec3, e: Vec3): number {
    return ((Math.round(s[0] * 73856093) +
        Math.round(s[1] * 19349663) +
        Math.round(s[2] * 83492791) +
        Math.round(e[0] * 49979693) +
        Math.round(e[1] * 39916801) +
        Math.round(e[2] * 15485863)) |
        0);
}
function latticeValue(ix: number, iy: number, iz: number, channel: number): number {
    let h = Math.imul(ix, 73856093) ^
        Math.imul(iy, 19349663) ^
        Math.imul(iz, 83492791) ^
        Math.imul(channel + 1, 49979693);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296 - 0.5;
}
function fade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
}
function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}
function resolutionOf(options: WobbleParams): number {
    if (!(options.resolution > 0))
        throw new RangeError("wobble3d: resolution must be positive");
    return options.resolution;
}
function norm(x: number, y: number, z: number): number {
    return Math.sqrt(x * x + y * y + z * z);
}
function dist(a: Vec3, b: Vec3): number {
    return norm(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
export function sketchDisplacement(x: number, y: number, z: number, options: WobbleParams): [
    number,
    number,
    number
] {
    const k = resolutionOf(options);
    const gx = x * k;
    const gy = y * k;
    const gz = z * k;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const iz = Math.floor(gz);
    const u = fade(gx - ix);
    const v = fade(gy - iy);
    const w = fade(gz - iz);
    const d: [
        number,
        number,
        number
    ] = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
        const x00 = lerp(latticeValue(ix, iy, iz, c), latticeValue(ix + 1, iy, iz, c), u);
        const x10 = lerp(latticeValue(ix, iy + 1, iz, c), latticeValue(ix + 1, iy + 1, iz, c), u);
        const x01 = lerp(latticeValue(ix, iy, iz + 1, c), latticeValue(ix + 1, iy, iz + 1, c), u);
        const x11 = lerp(latticeValue(ix, iy + 1, iz + 1, c), latticeValue(ix + 1, iy + 1, iz + 1, c), u);
        d[c] = lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) * options.roughness;
    }
    return d;
}
function strokeStep(options: WobbleParams): number {
    return 1 / (resolutionOf(options) * SAMPLES_PER_CELL);
}
function pushSubdivided(out: [
    number,
    number,
    number
][], a: Vec3, b: Vec3, step: number): void {
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let i = 1; i <= n; i++) {
        const t = i / n;
        out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]);
    }
}
function extend(p: Vec3, from: Vec3, len: number): [
    number,
    number,
    number
] {
    const k = 1 / (dist(p, from) || 1);
    return [
        p[0] + (p[0] - from[0]) * k * len,
        p[1] + (p[1] - from[1]) * k * len,
        p[2] + (p[2] - from[2]) * k * len,
    ];
}
function copy(samples: readonly Vec3[]): [
    number,
    number,
    number
][] {
    return samples.map((p) => [p[0], p[1], p[2]]);
}
export function sketchStroke(samples: readonly Vec3[], options: WobbleParams): [
    number,
    number,
    number
][] {
    if (samples.length < 2)
        return copy(samples);
    const first = samples[0];
    const last = samples[samples.length - 1];
    let length = 0;
    for (let i = 1; i < samples.length; i++)
        length += dist(samples[i - 1], samples[i]);
    if (length < MIN_LENGTH)
        return copy(samples);
    const rng = mulberry32(edgeSeed(first, last) ^
        Math.imul(Math.round(Math.log2(length) * 4), 0x9e3779b1));
    const chord = [last[0] - first[0], last[1] - first[1], last[2] - first[2]];
    const chordLen = norm(chord[0], chord[1], chord[2]);
    const closed = chordLen < CLOSED_REL * Math.max(1, length);
    const cap = OVERSHOOT_PER_ROUGHNESS * options.roughness;
    const overStart = closed
        ? 0
        : Math.min((rng() * 0.5 + 0.5) * options.overshoot * length, cap);
    const overEnd = closed
        ? 0
        : Math.min((rng() * 0.5 + 0.5) * options.overshoot * length, cap);
    const bow = [rng() - 0.5, rng() - 0.5, rng() - 0.5];
    if (!closed) {
        const inv = 1 / (chordLen || 1);
        const dir = chord.map((c) => c * inv);
        const along = bow[0] * dir[0] + bow[1] * dir[1] + bow[2] * dir[2];
        for (let c = 0; c < 3; c++)
            bow[c] += dir[c] * -along;
    }
    const bowAmp = Math.min(options.roughness * options.bow, BOW_PER_LENGTH * length);
    const scale = 2 * bowAmp;
    for (let c = 0; c < 3; c++)
        bow[c] *= scale;
    const step = strokeStep(options);
    const path: [
        number,
        number,
        number
    ][] = [];
    if (overStart > 0) {
        const tail = extend(first, samples[1], overStart);
        path.push(tail);
        pushSubdivided(path, tail, first, step);
    }
    else {
        path.push([first[0], first[1], first[2]]);
    }
    for (let i = 1; i < samples.length; i++)
        pushSubdivided(path, samples[i - 1], samples[i], step);
    if (overEnd > 0)
        pushSubdivided(path, last, extend(last, samples[samples.length - 2], overEnd), step);
    const out: [
        number,
        number,
        number
    ][] = [];
    let s = -overStart;
    for (let i = 0; i < path.length; i++) {
        const p = path[i];
        if (i > 0)
            s += dist(path[i - 1], p);
        const t = s / length;
        const b = 4 * t * (1 - t);
        const d = sketchDisplacement(p[0], p[1], p[2], options);
        out.push([
            p[0] + bow[0] * b + d[0],
            p[1] + bow[1] * b + d[1],
            p[2] + bow[2] * b + d[2],
        ]);
    }
    return out;
}
export function sketchEdge(start: Vec3, end: Vec3, options: WobbleParams): [
    number,
    number,
    number
][] {
    return sketchStroke([start, end], options);
}
export function sketchSegments(xyz: ArrayLike<number>, options: WobbleParams): number[] {
    const step = strokeStep(options);
    const out: number[] = [];
    for (let i = 0; i + 5 < xyz.length; i += 6) {
        const a: Vec3 = [xyz[i], xyz[i + 1], xyz[i + 2]];
        const b: Vec3 = [xyz[i + 3], xyz[i + 4], xyz[i + 5]];
        const n = Math.max(1, Math.ceil(dist(a, b) / step));
        let d = sketchDisplacement(a[0], a[1], a[2], options);
        let p: Vec3 = [a[0] + d[0], a[1] + d[1], a[2] + d[2]];
        for (let k = 1; k <= n; k++) {
            const t = k / n;
            const qx = lerp(a[0], b[0], t);
            const qy = lerp(a[1], b[1], t);
            const qz = lerp(a[2], b[2], t);
            d = sketchDisplacement(qx, qy, qz, options);
            const q: Vec3 = [qx + d[0], qy + d[1], qz + d[2]];
            out.push(p[0], p[1], p[2], q[0], q[1], q[2]);
            p = q;
        }
    }
    return out;
}
