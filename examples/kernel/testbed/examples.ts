/**
 * The testbed's preset scripts. Each is the body of an async function;
 * `kernel`, `step`, `ifc`, `file`, `show`, `print`, `showFlat` and `download` are in
 * scope (see `run.ts`). Paper first: the kernel is for sheets that bend
 * and fold from flat stock. Then the showcase: paper forms, several from
 * before computers, rebuilt through the public verbs. STEP and IFC are last, under
 * Interop: they bring parts and buildings in and send parts out, nothing more.
 */
export interface Example {
    id: string;
    group: 'Paper' | 'Showcase' | 'Modeling' | 'Interop';
    title: string;
    source: string;
    /** Refusal codes the script asks for on purpose, in order (the test holds it to them). */
    refusals?: string[];
}

export const EXAMPLES: Example[] = [
    {
        id: 'panel',
        group: 'Paper',
        title: 'A curved panel that lays flat',
        source: `const { HalfEdgeMesh, develop, kernelQuery, meshVerbContext, offset, unfold } = kernel;

// A sheet swept from a curved rail along a straight direction: every
// ruling is straight and parallel, so it bends from flat stock without
// stretching. A paper surface.
const panel = new HalfEdgeMesh();
const ctx = meshVerbContext(panel);
const made = await develop(ctx, {
    kind: 'rail',
    rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
    family: { kind: 'cylindrical', offset: [0, 0, 2] },
});
if (!made.ok) throw new Error(made.error.message);

// Give it a thickness: the far side is the exact offset of the sheet,
// itself a paper surface, and the walls between them are ruled.
await offset(ctx, { mode: 'push', faceIds: [made.value.faceId], distance: 0.05 });

// Every face of the panel, laid flat for cutting. Exact pieces only: a face
// that would have to stretch is refused, not approximated.
const pattern = unfold(panel, undefined, { exactOnly: true, connect: false });
const pieces = pattern.islands.flatMap((i) => i.pieces);
print(pieces.filter((p) => p.exact).length + ' of ' + kernelQuery(panel).counts().faceCount + ' faces lay flat exactly'
    + (pattern.refused.length > 0 ? '; ' + pattern.refused.length + ' refused' : ''));
show(panel, 'panel');
showFlat(pattern, 'panel, every face flat');
`,
    },
    {
        id: 'fold',
        group: 'Paper',
        title: 'Crease a sheet and fold it',
        source: `const { HalfEdgeMesh, checkFlatFold, draw, fold, markCrease, meshVerbContext, unfold } = kernel;

// A flat sheet, three panels wide: a rectangle and two lines across it.
const sheet = new HalfEdgeMesh();
const ctx = meshVerbContext(sheet);
await draw.rectangle(ctx, { corners: [[0, 0, 0], [3, 0, 0], [3, 1, 0], [0, 1, 0]] });
const first = await draw.line(ctx, { points: [[1, 0, 0], [1, 1, 0]] });
const second = await draw.line(ctx, { points: [[2, 0, 0], [2, 1, 0]] });
if (!first.ok || !second.ok) throw new Error('the lines did not divide the sheet');

// Mark one line a valley and the other a mountain, each to 90 degrees.
await markCrease(ctx, { edgeIds: first.value.halfEdgeIds, kind: 'valley', degrees: 90 });
await markCrease(ctx, { edgeIds: second.value.halfEdgeIds, kind: 'mountain', degrees: 90 });
const faces = [...sheet.faces.keys()];

// Advice before folding: whether the crease pattern could fold flat.
const check = checkFlatFold(sheet, faces);
print(check.ok === false ? 'not one sheet: ' + check.code : 'flat-fold check: ' + check.problems.length + ' problems');

// Fold by the marks: one undo step, the panels rigid, the creases hinges.
const folded = await fold(ctx, { faceIds: faces, progress: 1 });
if (!folded.ok) throw new Error(folded.error.message);
print('fold ' + folded.value.outcome + ':', Object.values(folded.value.angles).map((a) => Math.round(a) + '°').join(', '));
show(sheet, 'folded sheet');

// Folded or not, the sheet still lays flat as one piece, creases marked.
showFlat(unfold(sheet), 'the sheet, valley dashed, mountain dash-dot');
`,
    },
    {
        id: 'strip',
        group: 'Paper',
        title: 'A conic strip and its flat shape',
        source: `const { HalfEdgeMesh, develop, meshVerbContext, unfold } = kernel;

// Rulings through one apex: the rail scaled about it gives the other edge.
// A cone is a paper surface; its flat shape is an annular sector.
const strip = new HalfEdgeMesh();
const ctx = meshVerbContext(strip);
const made = await develop(ctx, {
    kind: 'rail',
    rail: [[2, 0, 0], [2, 1.2, 0], [1.2, 2, 0], [0, 2, 0]],
    family: { kind: 'conic', apex: [0, 0, 3], scale: 0.6 },
});
if (!made.ok) throw new Error(made.error.message);

const pattern = unfold(strip, [made.value.faceId], { exactOnly: true });
const piece = pattern.islands[0].pieces[0];
print('laid flat by the ' + piece.method + ' method, ' + (piece.exact ? 'exact' : 'approximate')
    + ', largest strain ' + piece.strain.toExponential(1));
print(piece.rulings.length + ' rulings drawn on the flat piece');
show(strip, 'conic strip');
showFlat(pattern, 'conic strip, rulings in gray');
`,
    },
    {
        id: 'net',
        group: 'Paper',
        title: 'A box as a net, and a paper model to print',
        source: `const { HalfEdgeMesh, draw, foldUpNet, layOutNet, meshVerbContext, paperModel, paperPageSvg, paperPdf } = kernel;

const box = new HalfEdgeMesh();
const ctx = meshVerbContext(box);
await draw.cuboid(ctx, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] },
    height: 1,
});

// A printable paper model: parts laid out on A4, edges numbered, glue flaps.
const model = paperModel(box);
print('paper model:', model.pages.length, model.pages.length === 1 ? 'page' : 'pages');
showFlat(model, 'paper model, page 1');
download('box-page-1.svg', paperPageSvg(model.pages[0]));
download('box.pdf', paperPdf(model, 'Box'));

// The same box laid out as a net in the model, then folded back up.
const net = await layOutNet(ctx, { faceIds: [...box.faces.keys()] });
if (!net.ok) throw new Error(net.error.message);
print('net: ' + net.value.faceIds.length + ' faces, ' + net.value.creases.length + ' creases');
const up = await foldUpNet(ctx, { faceIds: net.value.faceIds });
if (!up.ok) throw new Error(up.error.message);
print('folded up: ' + (up.value.closed ? 'a closed box again' : 'open'));
ctx.commandManager.undo();
show(box, 'box and its flat net');
`,
    },
    {
        id: 'opening',
        group: 'Paper',
        title: 'An opening in a curved wall',
        source: `const { HalfEdgeMesh, draw, kernelQuery, meshVerbContext, subtract, unfold } = kernel;

// A quarter of a round wall: a sector raised 3 high, its inner part removed.
const wall = new HalfEdgeMesh();
const ctx = meshVerbContext(wall);
await draw.cuboid(ctx, {
    base: { kind: 'sector', center: [0, 0, 0], rim: [5, 0, 0], normal: [0, 0, 1], sweepDegrees: 90 },
    height: 3,
});
const core = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(core), {
    base: { kind: 'sector', center: [0, 0, -1], rim: [4.8, 0, -1], normal: [0, 0, 1], sweepDegrees: 90 },
    height: 5,
});
await subtract(ctx, { other: core });

// A window through it, square to the wall at 45 degrees.
const cutter = new HalfEdgeMesh();
const c = Math.SQRT1_2;
await draw.cuboid(meshVerbContext(cutter), {
    base: { kind: 'rectangle', corners: [[3 * c + 0.6 * c, 3 * c - 0.6 * c, 1], [6 * c + 0.6 * c, 6 * c - 0.6 * c, 1],
        [6 * c - 0.6 * c, 6 * c + 0.6 * c, 1], [3 * c - 0.6 * c, 3 * c + 0.6 * c, 1]] },
    height: 1.2,
});
const cut = await subtract(ctx, { other: cutter });
print(cut.ok ? 'opening cut on the ' + cut.value.engine + ' engine' : 'refused: ' + cut.error.code);
show(wall, 'wall');

// The wall's outer face, flat: a rectangle with the opening in it.
const q = kernelQuery(wall);
const outer = q.pickFace([10 * c, 10 * c, 0.5], [-c, -c, 0]).faceId;
showFlat(unfold(wall, [outer], { exactOnly: true }), 'outer face of the wall');
`,
    },
    {
        id: 'durer-nets',
        group: 'Showcase',
        title: "Dürer's nets: eight solids, each unfolded",
        source: `const { HalfEdgeMesh, draw, kernelQuery, meshVerbContext, unfold, validate } = kernel;

// Dürer's Underweysung der Messung (1525), book IV, is the first printed book
// to show solids as nets to cut out and fold. Here: the five Platonic
// solids and three Archimedean ones, each drawn face by face, then unfolded.
const phi = (1 + Math.sqrt(5)) / 2;
const signs = ([x, y, z]) => {
    const out = [];
    for (const sx of x ? [1, -1] : [1]) for (const sy of y ? [1, -1] : [1]) for (const sz of z ? [1, -1] : [1]) out.push([sx * x, sy * y, sz * z]);
    return out;
};
const cyclic = (v) => signs(v).flatMap(([a, b, c]) => [[a, b, c], [b, c, a], [c, a, b]]);
const permuted = (v) => signs(v).flatMap(([a, b, c]) => [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]);
const SOLIDS = {
    tetrahedron: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]],
    cube: signs([1, 1, 1]),
    octahedron: permuted([1, 0, 0]),
    dodecahedron: [...signs([1, 1, 1]), ...cyclic([0, phi, 1 / phi])],
    icosahedron: cyclic([0, 1, phi]),
    'truncated tetrahedron': permuted([3, 1, 1]).filter(([a, b, c]) => a * b * c > 0),
    'truncated octahedron': permuted([0, 1, 2]),
    rhombicuboctahedron: permuted([1, 1, 1 + Math.SQRT2]),
};

// The faces of a convex hull, each a loop of points in order, at unit edge length.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function hullFaces(raw) {
    const key = (p) => p.map((x) => x.toFixed(6)).join();
    const pts = [...new Map(raw.map((p) => [key(p), p])).values()];
    let edge = Infinity;
    for (const a of pts) for (const b of pts) if (a !== b) edge = Math.min(edge, Math.hypot(...sub(a, b)));
    const P = pts.map((p) => p.map((x) => x / edge));
    const faces = new Map();
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) for (let k = j + 1; k < P.length; k++) {
        let n = cross(sub(P[j], P[i]), sub(P[k], P[i]));
        const len = Math.hypot(...n);
        if (len < 1e-9) continue;
        n = n.map((x) => x / len);
        const side = P.map((p) => dot(n, sub(p, P[i])));
        if (side.some((s) => s > 1e-7)) {
            if (side.some((s) => s < -1e-7)) continue;
            n = n.map((x) => -x);
        }
        const on = P.map((p, m) => m).filter((m) => Math.abs(side[m]) < 1e-7);
        faces.set(on.join(), { on, n });
    }
    return [...faces.values()].map(({ on, n }) => {
        const c = [0, 1, 2].map((q) => on.reduce((s, m) => s + P[m][q], 0) / on.length);
        const u = sub(P[on[0]], c);
        const v = cross(n, u);
        // Counter-clockwise seen from outside.
        return on.map((m) => P[m]).sort((a, b) => Math.atan2(dot(sub(a, c), v), dot(sub(a, c), u)) - Math.atan2(dot(sub(b, c), v), dot(sub(b, c), u)));
    });
}

let x = 0;
for (const [name, vertices] of Object.entries(SOLIDS)) {
    const faces = hullFaces(vertices);
    const zMin = Math.min(...faces.flat().map((p) => p[2]));
    const xMin = Math.min(...faces.flat().map((p) => p[0]));
    const width = Math.max(...faces.flat().map((p) => p[0])) - xMin;
    const solid = new HalfEdgeMesh();
    const ctx = meshVerbContext(solid);
    for (const face of faces) {
        await draw.line(ctx, { points: face.map(([a, b, c]) => [a - xMin + x, b, c - zMin]), closed: true });
    }
    const made = kernelQuery(solid).counts().faceCount;
    const net = unfold(solid, undefined, { connect: true });
    print(name + ': ' + made + ' of ' + faces.length + ' faces, net in ' + net.islands.length + ' piece'
        + (net.islands.length === 1 ? '' : 's') + ', closed: ' + validate(solid, { expectClosed: true }).ok);
    show(solid, name);
    showFlat(net, name);
    x += width + 1;
}
`,
    },
    {
        id: 'melencolia',
        group: 'Showcase',
        title: "The Melencolia solid and its net",
        source: `const { HalfEdgeMesh, draw, layOutNet, meshVerbContext, validate } = kernel;

// The stone in Dürer's Melencolia I (1514), in one common reconstruction: a
// rhombohedron of 72° rhombi with its two sharp corners cut off so that
// every corner lies on one sphere.
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const scale = (a, s) => a.map((x) => x * s);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const cos72 = Math.cos((72 * Math.PI) / 180);
const mu = (-2 + Math.sqrt(4 + 12 * (cos72 / (1 - cos72)))) / 6;
// Three edge vectors at 72° to each other, and where the truncating planes cut.
const V = [0, 1, 2].map((a) => [0, 1, 2].map((i) => (i === a ? 1 : 0) + mu));
const S = add(add(V[0], V[1]), V[2]);
const center = scale(S, 0.5);
const t = (dot(center, center) - dot(sub(V[0], center), sub(V[0], center))) / dot(V[0], V[0]);
const faces = [];
for (const [i, j, k] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) {
    faces.push([scale(V[i], t), V[i], add(V[i], V[j]), V[j], scale(V[j], t)]);
    faces.push([sub(S, scale(V[i], t)), sub(S, V[i]), V[k], sub(S, V[j]), sub(S, scale(V[j], t))]);
}
faces.push([0, 1, 2].map((a) => scale(V[a], t)));
faces.push([0, 1, 2].map((a) => sub(S, scale(V[a], t))));

// Stand it on one of its triangles: the axis S becomes vertical.
const n = scale(S, 1 / Math.hypot(...S));
const ex = (() => { const e = sub(V[0], scale(n, dot(V[0], n))); return scale(e, 1 / Math.hypot(...e)); })();
const ey = [n[1] * ex[2] - n[2] * ex[1], n[2] * ex[0] - n[0] * ex[2], n[0] * ex[1] - n[1] * ex[0]];
const base = dot(scale(V[0], t), n);
/** @type {(p: number[]) => [number, number, number]} */
const place = (p) => [dot(p, ex) * 1.5, dot(p, ey) * 1.5, (dot(p, n) - base) * 1.5];

const stone = new HalfEdgeMesh();
const ctx = meshVerbContext(stone);
for (const face of faces) {
    // Each loop counter-clockwise seen from outside.
    const pts = face.map(place);
    const c = scale(pts.reduce(add, [0, 0, 0]), 1 / pts.length);
    const e1 = sub(pts[1], pts[0]), e2 = sub(pts[2], pts[0]);
    const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const centroid = [0, 0, 1.5 * (dot(center, n) - base)];
    await draw.line(ctx, { points: dot(nn, sub(c, centroid)) > 0 ? pts : [...pts].reverse(), closed: true });
}
print('faces:', stone.faces.size, ', closed:', validate(stone, { expectClosed: true }).ok);

// Its net, laid out flat in the model beside it.
const net = await layOutNet(ctx, { faceIds: [...stone.faces.keys()], at: [4, 0, 0] });
if (net.ok === false) throw new Error(net.error.message);
print('net:', net.value.faceIds.length, 'faces,', net.value.creases.length, 'creases to fold');
show(stone, 'Melencolia solid and its net');
`,
    },
    {
        id: 'trompe',
        group: 'Showcase',
        title: "A trompe after de l'Orme: the masons' templates",
        source: `const { HalfEdgeMesh, draw, kernelQuery, meshVerbContext, revolve, unfold } = kernel;

// A trompe after Philibert de l'Orme (Le premier tome de l'architecture,
// 1567): a conical squinch in a right-angled corner. Its soffit is a cone
// with its apex in the corner, cut into stones by planes through the cone's
// axis. Each stone is one profile turned about that axis, and its soffit
// unrolls flat: the template a mason traces on the stone.
const H = 3, L = 3.2, T = 0.45, STONES = 7;
/** @type {[number, number, number]} */
const apex = [0, 0, H];
const axis = [Math.SQRT1_2, Math.SQRT1_2, 0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => a.map((x) => x / Math.hypot(...a));
// Turn about the axis so the stones go from one wall, down and round, to the other.
const sign = cross(axis, [1, 0, 0])[2] > 0 ? 1 : -1;
const turnAbout = (p, deg) => {
    const a = (sign * deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), k = cross(axis, p), d = dot(axis, p);
    return [0, 1, 2].map((i) => p[i] * c + k[i] * s + axis[i] * d * (1 - c));
};
// A stone's profile: from s0 to s1 along the cone's line at deg, T thick outward.
function profile(deg, s0, s1) {
    const g = turnAbout([1, 0, 0], deg);
    const r = unit(g.map((x, i) => x - axis[i] * dot(g, axis)));
    /** @type {(s: number, t: number) => [number, number, number]} */
    const at = (s, t) => [apex[0] + g[0] * s + r[0] * t, apex[1] + g[1] * s + r[1] * t, apex[2] + g[2] * s + r[2] * t];
    return [at(s0, 0), at(s1, 0), at(s1, T), at(s0, T)];
}
// Each stone its own mesh: the stones touch, and each is cut on its own.
const stones = [];
async function stone(deg, sweep, s0, s1) {
    const piece = new HalfEdgeMesh();
    const ctx = meshVerbContext(piece);
    const outline = await draw.line(ctx, { points: profile(deg, s0, s1), closed: true });
    const turned = await revolve(ctx, {
        profile: { kind: 'face', faceId: outline.created.faces[0] },
        axis: { from: [0, 0, H], to: [sign * axis[0], sign * axis[1], H] },
        degrees: sweep,
    });
    if (turned.ok === false) throw new Error(turned.error.message);
    stones.push(piece);
}
await stone(0, 180, 0.15, 0.9);
for (let i = 0; i < STONES; i++) await stone((180 * i) / STONES, 180 / STONES, 0.9, L);

// Each stone's soffit: its face on the cone, every corner as far off the
// axis as along it. Unrolled, the soffits are the masons' templates.
const onCone = (p) => {
    const v = p.map((x, i) => x - apex[i]), along = dot(v, axis);
    return Math.abs(Math.hypot(...v.map((x, i) => x - axis[i] * along)) - along) < 1e-6;
};
const templates = { islands: [], refused: [] };
for (const piece of stones) {
    const q = kernelQuery(piece);
    const soffit = q.faceIds().filter((id) => q.face(id).outline.every((v) => onCone(q.vertex(v).position)));
    templates.islands.push(...unfold(piece, soffit, { exactOnly: true }).islands);
}
// One of the corner's two walls (the other, on y = 0, would hide the stones).
const walls = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(walls), {
    base: { kind: 'rectangle', corners: [[-0.6, -0.6, 0], [0, -0.6, 0], [0, 4.2, 0], [-0.6, 4.2, 0]] },
    height: H + 2.4,
});
print(stones.length, 'stones,', templates.islands.length, 'soffit templates, all exact:',
    templates.islands.every((i) => i.pieces.every((p) => p.exact)));
stones.forEach((piece, i) => show(piece, i === 0 ? 'trompillon' : 'voussoir ' + i));
show(walls, 'wall');
showFlat(templates, 'soffit templates');
`,
    },
    {
        id: 'screen',
        group: 'Showcase',
        title: "A folding screen",
        source: `const { HalfEdgeMesh, draw, fold, kernelQuery, meshVerbContext, unfold } = kernel;

// A folding screen: one standing sheet, six panels, creased alternately.
const screen = new HalfEdgeMesh();
const ctx = meshVerbContext(screen);
await draw.rectangle(ctx, { corners: [[0, 0, 0], [6, 0, 0], [6, 0, 2.2], [0, 0, 2.2]] });
const creases = [];
for (let x = 1; x < 6; x++) {
    const line = await draw.line(ctx, { points: [[x, 0, 0], [x, 0, 2.2]] });
    creases.push(line.value.halfEdgeIds[0]);
}
// Fold every crease 70°, mountain and valley in turn, the sheet held as one.
const angles = creases.map((edgeId, i) => ({ edgeId, degrees: i % 2 ? -70 : 70 }));
const folded = await fold(ctx, { faceIds: [...screen.faces.keys()], angles }, { whole: true });
if (folded.ok === false) throw new Error(folded.error.message);
print('folded:', folded.value.outcome);
show(screen, 'folding screen');
showFlat(unfold(screen), 'the sheet it folds from');
`,
    },
    {
        id: 'lamp',
        group: 'Showcase',
        title: "A turned floor lamp",
        source: `const { HalfEdgeMesh, draw, meshVerbContext, revolve, unfold } = kernel;

// A floor lamp turned from three profiles: base, stem and shade. Each turns
// into cylinders, cones and rings, and each of those unrolls flat.
async function turn(points) {
    const part = new HalfEdgeMesh();
    const ctx = meshVerbContext(part);
    const outline = await draw.line(ctx, { points, closed: true });
    const turned = await revolve(ctx, {
        profile: { kind: 'face', faceId: outline.created.faces[0] },
        axis: { from: [0, 0, 0], to: [0, 0, 1] },
        degrees: 360,
    });
    if (turned.ok === false) throw new Error(turned.error.message);
    return part;
}
const base = await turn([[0.02, 0, 0], [0.24, 0, 0], [0.2, 0, 0.05], [0.02, 0, 0.07]]);
const stem = await turn([[0.012, 0, 0.07], [0.022, 0, 0.07], [0.022, 0, 1.25], [0.012, 0, 1.25]]);
const shade = await turn([[0.26, 0, 1.12], [0.275, 0, 1.12], [0.165, 0, 1.52], [0.15, 0, 1.52]]);
show(base, 'base');
show(stem, 'stem');
show(shade, 'shade');

// The shade's outer cone, cut from one sheet: an annular sector.
const pattern = unfold(shade, undefined, { exactOnly: true });
print('shade:', pattern.islands.flatMap((i) => i.pieces).length, 'pieces, all exact:', pattern.refused.length === 0);
showFlat(pattern, 'the shade, every face flat');
`,
    },
    {
        id: 'chair',
        group: 'Showcase',
        title: "A chair in one ribbon of board",
        source: `const { HalfEdgeMesh, develop, meshVerbContext, offset, unfold } = kernel;

// A side chair in one ribbon of board, after the corrugated-cardboard
// chairs of the early 1970s: a sheet swept sideways along an S-shaped rail
// bends from flat stock, then gets its thickness.
const chair = new HalfEdgeMesh();
const ctx = meshVerbContext(chair);
const made = await develop(ctx, {
    kind: 'rail',
    rail: [[-0.175, 0, 0], [-0.175, 0.7, 0.2], [-0.175, -0.5, 0.6], [-0.175, -0.1, 0.85]],
    family: { kind: 'cylindrical', offset: [0.35, 0, 0] },
});
if (made.ok === false) throw new Error(made.error.message);
// The ribbon laid flat: a rectangle as long as the rail.
showFlat(unfold(chair, [made.value.faceId], { exactOnly: true }), 'the ribbon, flat');
await offset(ctx, { mode: 'push', faceIds: [made.value.faceId], distance: 0.07 });
show(chair, 'chair');
`,
    },
    {
        id: 'canopy',
        group: 'Showcase',
        title: "A canopy blade from a curve's tangents",
        source: `const { HalfEdgeMesh, develop, draw, meshVerbContext, unfold } = kernel;

// A canopy blade over a walk: the tangent developable of a rising curve,
// the surface its tangent lines sweep. It unrolls flat exactly.
const canopy = new HalfEdgeMesh();
const ctx = meshVerbContext(canopy);
const blade = await develop(ctx, { kind: 'tangent', directrix: [[0, 0, 3], [6, 0, 3], [6, 6, 4.5], [0, 6, 6]], nearDistance: 0, farDistance: 0.3 });
if (blade.ok === false) throw new Error(blade.error.message);
// Four posts.
const posts = new HalfEdgeMesh();
for (const [x, y, h] of [[3.375, 0.9375, 3.258], [3.375, 5.0625, 4.898], [0, 0, 3], [0, 6, 6]]) {
    await draw.cuboid(meshVerbContext(posts), {
        base: { kind: 'sector', center: [x, y, 0], rim: [x + 0.09, y, 0], normal: [0, 0, 1], sweepDegrees: 360 },
        height: h,
    });
}
const pattern = unfold(canopy, [blade.value.faceId], { exactOnly: true });
const piece = pattern.islands[0].pieces[0];
print('blade laid flat:', piece.method, piece.exact ? 'exact' : 'approximate', ', rulings:', piece.rulings.length);
show(canopy, 'canopy');
show(posts, 'posts');
showFlat(pattern, 'the blade, flat, rulings in gray');
`,
    },
    {
        id: 'offset-drag',
        group: 'Modeling',
        title: 'Offset a face, drag a corner, undo',
        source: `const { HalfEdgeMesh, computeMassProperties, draw, kernelQuery, meshVerbContext, offset, planTransform, transformEntities } = kernel;

const part = new HalfEdgeMesh();
const ctx = meshVerbContext(part);
await draw.cuboid(ctx, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]] },
    height: 1,
});

// Offset the top face up: the face the ray from above meets first.
const q = kernelQuery(part);
const top = q.pickFace([1.5, 1, 10], [0, 0, -1]).faceId;
await offset(ctx, { mode: 'push', faceIds: [top], distance: 1 });
print('volume after the offset:', computeMassProperties(part).volume);

// Drag one top corner. Plan first (what a pointer move shows), then commit.
const corner = kernelQuery(part).vertexIds().find((id) => {
    const p = kernelQuery(part).vertex(id).position;
    return p[0] === 3 && p[1] === 2 && p[2] === 2;
});
const drag = { entityIds: [corner], matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0.5, 0.5, 1] } };
const plan = planTransform(part, drag);
// The three faces at the corner follow it and become ruled (bend: 'twist').
print('the plan:', 'preview' in plan ? 'faces bend by ' + plan.bend + ', the preview has '
    + kernelQuery(plan.preview).counts().faceCount + ' faces' : 'refused, ' + plan.code);
await transformEntities(ctx, drag);
print('volume after the drag:', computeMassProperties(part).volume.toFixed(4));

// Each verb is one undo step.
ctx.commandManager.undo();
print('volume after undo:', computeMassProperties(part).volume);
ctx.commandManager.redo();
show(part, 'part');
`,
    },
    {
        id: 'refusal',
        group: 'Modeling',
        title: 'Ask first, or be refused cleanly',
        refusals: ['same-operand'],
        source: `const { HalfEdgeMesh, canRun, draw, meshVerbContext, refusalCodes, subtract, saveMesh } = kernel;

const part = new HalfEdgeMesh();
const ctx = meshVerbContext(part);
await draw.cuboid(ctx, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] },
    height: 1,
});

// canRun runs a verb's checks without building anything: a host grays
// out a command with it.
const asked = await canRun(ctx, 'offset', { mode: 'push', faceIds: ['no-such-face'] });
print('canRun offset on a missing face:', asked.ok === false ? asked.error.code + ': ' + asked.error.message : 'yes');

// Every code a verb can refuse with, at run time.
print('subtract can refuse with:', refusalCodes('subtract').join(', '));

// A refused verb leaves the model, its history and its ids as they were.
const before = JSON.stringify(saveMesh(part));
const r = await subtract(ctx, { other: part });
print(r.ok ? 'committed' : 'subtract a mesh from itself: ' + r.error.code);
print('model unchanged:', JSON.stringify(saveMesh(part)) === before);
show(part, 'part');
`,
    },
    {
        id: 'save-load',
        group: 'Modeling',
        title: 'Save a model and load it back',
        source: `const { HalfEdgeMesh, develop, kernelQuery, loadMesh, meshVerbContext, saveMesh } = kernel;

const sheet = new HalfEdgeMesh();
await develop(meshVerbContext(sheet), {
    kind: 'rail',
    rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
    family: { kind: 'cylindrical', offset: [0, 0, 2] },
});

// A saved model is plain JSON: its surfaces exact, its ids kept.
const doc = saveMesh(sheet);
const text = JSON.stringify(doc);
print('saved', text.length, 'characters, format', doc.format, doc.formatVersion);
download('sheet.json', text);

const loaded = loadMesh(JSON.parse(text));
if (loaded.ok === false) throw new Error(loaded.error.code + ': ' + loaded.error.message);
const same = kernelQuery(loaded.mesh).faceIds().every((id) => kernelQuery(sheet).face(id) !== null);
print('loaded back; the same face ids:', same);
show(loaded.mesh, 'loaded sheet');
`,
    },
    {
        id: 'step',
        group: 'Interop',
        title: 'Write STEP and read it back, or read your own',
        source: `const { HalfEdgeMesh, draw, meshVerbContext, subtract } = kernel;
const { readStep, writeStep } = step;

// STEP is for interchange: a catalog part in, a part out to fabrication.
const part = new HalfEdgeMesh();
const ctx = meshVerbContext(part);
await draw.cuboid(ctx, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] },
    height: 2,
});
const cutter = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(cutter), {
    base: { kind: 'rectangle', corners: [[1, -1, 1], [3, -1, 1], [3, 3, 1], [1, 3, 1]] },
    height: 2,
});
await subtract(ctx, { other: cutter });

const written = writeStep([{ mesh: part }], { name: 'notched block', timestamp: new Date(0) });
print('wrote', written.text.length, 'bytes of STEP:', written.summary.faces);
download('notched-block.step', written.text);

// Press Open file above to read a .step or .stp of your own instead.
const read = await readStep(file ? file.bytes : new TextEncoder().encode(written.text));
if (read.ok === false) throw new Error(read.error.code + ': ' + read.error.message);
print(file ? file.name : 'read back', '-', read.bodies.length, read.bodies.length === 1 ? 'body' : 'bodies', 'in', read.unit);
// Each body where the file places it; a body placed more than once shows once per placement.
const byId = new Map(read.bodies.map((b) => [b.id, b]));
const placed = read.placements.length ? read.placements : read.bodies.map((b) => ({ bodyId: b.id, matrix: undefined }));
for (const p of placed) {
    const body = byId.get(p.bodyId);
    if (body) show(body.mesh, body.name || body.id, p.matrix);
}
`,
    },
    {
        id: 'ifc',
        group: 'Interop',
        title: 'Read an IFC building',
        source: `const { readIfc } = ifc;

// IFC is for interchange: a building model brought in as context.
// Press Open file above to read your own (IFC2X3, IFC4 or IFC4X3; pick a
// longer time limit for a large one), or run as is to read the small
// building at the end of this script.
const read = await readIfc(file ? file.bytes : new TextEncoder().encode(sample()));
if (read.ok === false) throw new Error(read.error.code + ': ' + read.error.message);

print(file ? file.name : 'the sample', '-', read.schema, 'in', read.unit + ':', read.elements.length, 'elements');
print('read', read.stats.extrusions, 'extrusions (' + read.stats.extrusionArcs, 'with arcs),', read.stats.facetedBreps, 'faceted B-reps,', read.stats.surfaceModels, 'surface models,', read.stats.faceSets, 'face sets');
print('cut', read.cuts.made, 'openings and clippings in', (read.cuts.milliseconds / 1000).toFixed(1), 's');
for (const [why, n] of Object.entries(read.cuts.refused)) print('not cut:', n, 'x', why);
for (const [why, n] of Object.entries(read.stats.refused)) print('not read:', n, 'x', why);

// Each body in meters, placed where the file puts it.
for (const element of read.elements) {
    for (const body of element.bodies) show(body.mesh, element.ifcClass + ' ' + element.name, body.matrix);
}

// A wall with a window opening, its window, a round column and a slab with
// a half-round end and a round hole (IFC4, millimeters).
function sample() {
    return \`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('wall-opening-column.ifc','2026-12-09T00:00:00',('Commonplace Technologies'),('Commonplace Technologies'),'','hand-written test model','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'Test project',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21,#22));
#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#22=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#30=IFCBUILDINGSTOREY('2Fm4jaJ2T0r9WHfcJ0VfTV',$,'Ground floor',$,$,#31,$,$,.ELEMENT.,0.);
#31=IFCLOCALPLACEMENT($,#11);
#40=IFCDIRECTION((0.,0.,1.));
#41=IFCDIRECTION((1.,0.,0.));
#100=IFCWALL('1hOSvn6df7F8_7GcBWlRGQ',$,'Wall with a window',$,$,#101,#110,$,.STANDARD.);
#101=IFCLOCALPLACEMENT(#31,#102);
#102=IFCAXIS2PLACEMENT3D(#103,#40,#41);
#103=IFCCARTESIANPOINT((0.,0.,0.));
#104=IFCRECTANGLEPROFILEDEF(.AREA.,$,#105,4000.,200.);
#105=IFCAXIS2PLACEMENT2D(#106,$);
#106=IFCCARTESIANPOINT((2000.,0.));
#107=IFCEXTRUDEDAREASOLID(#104,$,#40,3000.);
#108=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#107));
#110=IFCPRODUCTDEFINITIONSHAPE($,$,(#108));
#120=IFCOPENINGELEMENT('3dKnbJHfz0BhR0Bd0wtM2q',$,'Window opening',$,$,#121,#127,$,.OPENING.);
#121=IFCLOCALPLACEMENT(#101,#122);
#122=IFCAXIS2PLACEMENT3D(#123,$,$);
#123=IFCCARTESIANPOINT((1500.,0.,500.));
#124=IFCRECTANGLEPROFILEDEF(.AREA.,$,#125,1000.,400.);
#125=IFCAXIS2PLACEMENT2D(#126,$);
#126=IFCCARTESIANPOINT((500.,0.));
#128=IFCEXTRUDEDAREASOLID(#124,$,#40,2100.);
#129=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#128));
#127=IFCPRODUCTDEFINITIONSHAPE($,$,(#129));
#130=IFCRELVOIDSELEMENT('0kF7Yc_3n5uRVFwz1rzNqs',$,$,$,#100,#120);
#140=IFCWINDOW('2XQ$n5SLP5MBLyL442paFx',$,'Window',$,$,#141,#150,$,2100.,1000.,.WINDOW.,.SINGLE_PANEL.,$);
#141=IFCLOCALPLACEMENT(#101,#142);
#142=IFCAXIS2PLACEMENT3D(#143,$,$);
#143=IFCCARTESIANPOINT((1500.,0.,500.));
#144=IFCRECTANGLEPROFILEDEF(.AREA.,$,#145,1000.,50.);
#145=IFCAXIS2PLACEMENT2D(#146,$);
#146=IFCCARTESIANPOINT((500.,0.));
#147=IFCEXTRUDEDAREASOLID(#144,$,#40,2100.);
#148=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#147));
#149=IFCREPRESENTATIONMAP(#11,#148);
#151=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);
#152=IFCMAPPEDITEM(#149,#151);
#153=IFCSHAPEREPRESENTATION(#13,'Body','MappedRepresentation',(#152));
#150=IFCPRODUCTDEFINITIONSHAPE($,$,(#153));
#200=IFCCOLUMN('0bJZ0sIxH9SR0bQ_IB4R3y',$,'Round column',$,$,#201,#210,$,.COLUMN.);
#201=IFCLOCALPLACEMENT(#31,#202);
#202=IFCAXIS2PLACEMENT3D(#203,$,$);
#203=IFCCARTESIANPOINT((5000.,0.,0.));
#204=IFCCIRCLEPROFILEDEF(.AREA.,$,$,150.);
#205=IFCEXTRUDEDAREASOLID(#204,$,#40,3000.);
#206=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#205));
#210=IFCPRODUCTDEFINITIONSHAPE($,$,(#206));
#300=IFCSLAB('1x0X8a8oX9b9Lsl1V5p4qJ',$,'Slab',$,$,#301,#320,$,.FLOOR.);
#301=IFCLOCALPLACEMENT(#31,#302);
#302=IFCAXIS2PLACEMENT3D(#303,$,$);
#303=IFCCARTESIANPOINT((-500.,-1500.,-200.));
#304=IFCCARTESIANPOINT((0.,0.));
#305=IFCCARTESIANPOINT((6000.,0.));
#306=IFCCARTESIANPOINT((6000.,3000.));
#307=IFCCARTESIANPOINT((0.,3000.));
#309=IFCPOLYLINE((#307,#304,#305));
#310=IFCCIRCLE(#311,1500.);
#311=IFCAXIS2PLACEMENT2D(#312,$);
#312=IFCCARTESIANPOINT((6000.,1500.));
#313=IFCTRIMMEDCURVE(#310,(#305),(#306),.T.,.CARTESIAN.);
#315=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#309);
#316=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#313);
#317=IFCPOLYLINE((#306,#307));
#318=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#317);
#319=IFCCOMPOSITECURVE((#315,#316,#318),.F.);
#321=IFCCIRCLE(#322,300.);
#322=IFCAXIS2PLACEMENT2D(#323,$);
#323=IFCCARTESIANPOINT((2000.,1500.));
#324=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#319,(#321));
#325=IFCEXTRUDEDAREASOLID(#324,$,#40,200.);
#326=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#325));
#320=IFCPRODUCTDEFINITIONSHAPE($,$,(#326));
#400=IFCRELCONTAINEDINSPATIALSTRUCTURE('3Sa3dTJGn0H8TQIGiuGQd5',$,$,$,(#100,#140,#200,#300),#30);
ENDSEC;
END-ISO-10303-21;
\`;
}
`,
    },
];
