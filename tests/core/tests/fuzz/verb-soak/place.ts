/**
 * Where a verb sequence runs: at millimeter scale (a grid step of 500), at
 * a thousandth of the size (a grid step of half a millimeter in meters),
 * at survey coordinates (a site's easting, northing and elevation, in
 * meters, feet or millimeters), or starting from a part read from a STEP
 * file, the steps drawn on a grid sized to the part and cornered on it.
 * `VerbFuzzer.ts` draws every step from `FuzzDocument.scale` and `origin`.
 * @internal
 */
import * as fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { meshOf } from '../../../../../packages/kernel/src/core/half-edge/ModelTable';
import { meshBoundingBox } from '../../../../../packages/kernel/src/core/half-edge/MeshBoundingBox';
import type { FuzzDocument } from './VerbFuzzer';

type P3 = [number, number, number];

/**
 * Where a sequence runs: `scale` times the fuzzer's grid, `origin` away
 * from the model's origin; or from `part`, a STEP file under
 * `test-models/import/step/` (the grid then follows the part).
 * @internal
 */
export interface Placement {
    scale?: number;
    origin?: P3;
    part?: string;
}

/**
 * The scales a document is drawn at: millimeters, and a thousandth of a meter's grid.
 * @internal
 */
export const SCALES = [1000, 0.001] as const;

/**
 * Survey origins: a site in UTM coordinates (meters), the same in
 * millimeters, a US state plane site in feet, and one far north and
 * high (a northing of nearly ten million meters, the largest UTM gives).
 */
const SITES: readonly { origin: P3; scale: number }[] = [
    { origin: [487_312, 4_398_655, 1_609], scale: 1 },
    { origin: [487_312_000, 4_398_655_000, 1_609_000], scale: 1000 },
    { origin: [3_142_870, 1_712_450, 5_280], scale: 3.28084 },
    { origin: [612_004, 9_874_221, 4_300], scale: 1 },
];

/**
 * Parts read from STEP files (`test-models/import/step/occt`, in meters):
 * boxes with holes and fillets, a bracket, and round parts. Only parts
 * the reader reads are listed (it refuses `loft-conics.step`).
 * @internal
 */
export const PARTS = [
    'occt/box-round-hole.step', 'occt/box-blind-hole.step', 'occt/box-square-hole.step', 'occt/box-cross-holes.step',
    'occt/box-filleted.step', 'occt/box-inch.step', 'occt/l-bracket.step', 'occt/slanted-hole.step',
    'occt/cylinder.step', 'occt/cone-frustum.step', 'occt/cone-point.step', 'occt/hemisphere.step',
    'occt/torus.step', 'occt/torus-half.step', 'occt/extrude-spline.step', 'occt/loft-cubic.step',
] as const;

/** A site, a whole-meter step from it either way, so no two runs stand on quite the same point. */
const arbSite = fc.record({
    site: fc.constantFrom(...SITES),
    dx: fc.integer({ min: -500, max: 500 }),
    dy: fc.integer({ min: -500, max: 500 }),
}).map(({ site, dx, dy }): Placement => ({
    scale: site.scale,
    origin: [site.origin[0] + dx * site.scale, site.origin[1] + dy * site.scale, site.origin[2]],
}));

/** @internal */
export const arbScale = (): fc.Arbitrary<Placement> => fc.constantFrom(...SCALES).map((scale) => ({ scale }));
/** @internal */
export const arbSurvey = (): fc.Arbitrary<Placement> => arbSite;
/** @internal */
export const arbPart = (): fc.Arbitrary<Placement> => fc.constantFrom(...PARTS).map((part) => ({ part }));

const STEP_DIR = join(__dirname, '../../../../../test-models/import/step');

/** Each part's bodies as saved meshes, read once per worker. */
const READ = new Map<string, Promise<unknown[] | null>>();

async function readPart(part: string): Promise<unknown[] | null> {
    // Loaded here alone: the sequences that start from no part need no STEP reader.
    const { readStep } = await import('../../../../../packages/kernel-step/src/stepApi');
    const r = await readStep(readFileSync(join(STEP_DIR, part)));
    if (!r.ok) return null;
    return r.bodies.map((b) => meshOf(b.model).toJSON());
}

/**
 * Place `doc`: its scale and origin, or the part it starts from, each body
 * in a mesh of its own (as opening the file would leave them, with no
 * history), the grid a third of the part's diagonal over the fuzzer's six
 * steps, cornered on the part's box. `false` when the part could not be read.
 * @internal
 */
export async function placeDocument(doc: FuzzDocument, place: Placement | undefined): Promise<boolean> {
    if (!place) return true;
    if (place.scale !== undefined) doc.scale = place.scale;
    if (place.origin) doc.origin = [...place.origin];
    if (!place.part) return true;
    let read = READ.get(place.part);
    if (!read) READ.set(place.part, read = readPart(place.part));
    const bodies = await read;
    if (!bodies) return false;
    const lo: P3 = [Infinity, Infinity, Infinity];
    const hi: P3 = [-Infinity, -Infinity, -Infinity];
    for (const json of bodies) {
        const [id] = doc.newContext('Part');
        const mesh = doc.meshAt([id]);
        mesh.fromJSON(json as Parameters<typeof mesh.fromJSON>[0]);
        const box = meshBoundingBox(mesh);
        if (!box) continue;
        for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], box.min.getComponent(k));
            hi[k] = Math.max(hi[k], box.max.getComponent(k));
        }
    }
    if (!Number.isFinite(lo[0])) return true;
    const diagonal = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    // The grid runs 0 to 6 steps of 0.5: three units, scaled to the part's diagonal.
    doc.scale = diagonal / 3;
    doc.origin = lo;
    return true;
}
