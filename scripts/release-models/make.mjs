// Build a fixed set of models with one published kernel release and save
// them, for tests/core/releases/releaseModels.test.ts to load with today's
// kernel. Run by add-release.mjs (which fetches the release); by hand:
//   node make.mjs <unpacked package dir> <out dir>
// Keep the scenarios: every release's folder is built from the same list,
// and a scenario a release cannot run is recorded as skipped, with why.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [pkgDir, outDir] = process.argv.slice(2);
const k = await import(join(pkgDir, 'index.js'));
const version = (await import(join(pkgDir, 'package.json'), { with: { type: 'json' } })).default.version;
await k.loadKernel();
const modern = typeof k.Model === 'function';
const fresh = () => {
    if (modern) { const m = new k.Model(); return { body: m, ctx: m }; }
    const mesh = new k.HalfEdgeMesh(); return { body: mesh, ctx: k.meshVerbContext(mesh) };
};
const save = (b) => (modern ? k.saveModel(b) : k.saveMesh(b));
const q = (b) => (modern ? k.query(b) : k.kernelQuery(b));
const must = (r, what) => { if (!r || r.ok === false) throw new Error(`${what}: ${r?.error?.code ?? 'no result'} ${r?.error?.message ?? ''}`); return r; };
const rect = (x, y, z, a, b) => [[x, y, z], [x + a, y, z], [x + a, y + b, z], [x, y + b, z]];
// Early releases name the base's shape `shape` and its sweep `sweep` (radians): try today's operands, then those.
const drawCuboid = async (ctx, base, baseOld, height, what) => {
    const r = await k.draw.cuboid(ctx, { base, height });
    return must(r && r.ok !== false ? r : await k.draw.cuboid(ctx, { base: baseOld, height }), what);
};
const cuboid = (ctx, x = 0, y = 0, z = 0, a = 1, b = 2, h = 1) => drawCuboid(ctx, { kind: 'rectangle', corners: rect(x, y, z, a, b) }, { shape: 'rectangle', corners: rect(x, y, z, a, b) }, h, 'cuboid');
const cylinder = (ctx, c = [0, 0, 0], r = 1, h = 2) => drawCuboid(ctx,
    { kind: 'sector', center: c, rim: [c[0] + r, c[1], c[2]], normal: [0, 0, 1], sweepDegrees: 360 },
    { shape: 'sector', center: c, rim: [c[0] + r, c[1], c[2]], normal: [0, 0, 1], sweep: 2 * Math.PI }, h, 'cylinder');
const faceIds = (b) => q(b).faceIds();

const SCENARIOS = {
    box: async ({ ctx }) => { await cuboid(ctx); },
    cylinder: async ({ ctx }) => { await cylinder(ctx); },
    'box-minus-cylinder': async ({ ctx }) => {
        await cuboid(ctx, -1, -1, 0, 2, 2, 1);
        const o = fresh(); await cylinder(o.ctx, [0, 0, -0.5], 0.4, 2);
        must(await k.subtract(ctx, { other: o.body }), 'subtract');
    },
    'two-boxes-united': async ({ ctx }) => {
        await cuboid(ctx, 0, 0, 0, 1, 1, 1);
        const o = fresh(); await cuboid(o.ctx, 0.5, 0.5, 0.5, 1, 1, 1);
        must(await k.unite(ctx, { other: o.body }), 'unite');
    },
    'curved-panel': async ({ ctx, body }) => {
        const sheet = must(await k.develop(ctx, { kind: 'rail', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } }), 'develop');
        must(await k.offset(ctx, { mode: 'push', faceIds: [sheet.value.faceId], distance: 0.05 }), 'offset');
        void body;
    },
    'folded-sheet': async ({ ctx, body }) => {
        must(await k.draw.rectangle(ctx, { corners: rect(0, 0, 0, 2, 1) }), 'rectangle');
        must(await k.draw.line(ctx, { points: [[1, 0, 0], [1, 1, 0]] }), 'crease line');
        const Q = q(body);
        const at = (v) => { const p = Q.position(v); return Array.isArray(p) ? p : [p.x, p.y, p.z]; };
        const edge = Q.edgeIds().find((id) => { const e = Q.edge(id); const s = e.start ?? e.from, t = e.end ?? e.to; return s && t && Math.abs(at(s)[0] - 1) < 1e-9 && Math.abs(at(t)[0] - 1) < 1e-9; });
        must(await k.markCrease(ctx, { edgeIds: [edge], kind: 'mountain', degrees: 60 }), 'markCrease');
    },
    circle: async ({ ctx }) => { must(await k.draw.circle(ctx, { center: [0, 0, 0], radius: 1, normal: [0, 0, 1] }), 'circle'); },
    curve: async ({ ctx }) => { must(await k.draw.curve(ctx, { controls: [[0, 0, 0], [1, 2, 0], [3, 2, 1], [4, 0, 0]] }), 'curve'); },
    'rounded-box': async ({ ctx, body }) => {
        await cuboid(ctx);
        const edge = q(body).edgeIds()[0];
        must(await k.fillet(ctx, { kind: 'edge', edgeId: edge, radius: 0.2 }), 'fillet');
    },
    revolved: async ({ ctx, body }) => {
        must(await k.draw.rectangle(ctx, { corners: [[1, 0, 0], [2, 0, 0], [2, 0, 1], [1, 0, 1]] }), 'profile');
        must(await k.revolve(ctx, { profile: { kind: 'face', faceId: faceIds(body)[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 }), 'revolve');
    },
};

mkdirSync(outDir, { recursive: true });
const made = {};
for (const [name, build] of Object.entries(SCENARIOS)) {
    const m = fresh();
    try {
        await build(m);
        const doc = save(m.body);
        const c = modern ? q(m.body).counts() : k.computeEulerPoincareCounts(m.body);
        const counts = modern ? { faces: c.faceCount, edges: c.edgeCount, vertices: c.vertexCount } : { faces: c.F, edges: c.E, vertices: c.V };
        const closed = k.isMeshClosed(m.body);
        const volume = closed ? k.computeSignedVolume(m.body) : null;
        const problems = k.validate(m.body).problems?.length ?? null;
        writeFileSync(join(outDir, `${name}.json`), JSON.stringify(doc));
        made[name] = { counts, closed, volume, problems };
    } catch (e) {
        made[name] = { skipped: String(e.message ?? e).slice(0, 200) };
    }
}
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify({ version, models: made }, null, 2)}\n`);
console.log(version, Object.entries(made).map(([n, r]) => `${n}:${r.skipped ? 'SKIP ' + r.skipped : 'ok'}`).join('\n  '));
