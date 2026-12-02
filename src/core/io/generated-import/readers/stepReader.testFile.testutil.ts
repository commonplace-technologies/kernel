/**
 * A STEP file written entity by entity for the reader's tests (millimeters):
 * a solid (`MANIFOLD_SOLID_BREP`) or a sheet (`SHELL_BASED_SURFACE_MODEL`)
 * of the faces `body` writes with a {@link StepTestFile} builder.
 */

/** A real as STEP writes one: always with a decimal point. */
const real = (x: number): string => {
    const s = String(x);
    const [m, e] = s.split('e');
    const mm = m.includes('.') ? m : `${m}.`;
    return e === undefined ? mm : `${mm}E${e}`;
};

/** @internal */
export class StepTestFile {
    readonly lines: string[] = [];

    /** One solid of the faces `body` writes. */
    static solid(body: (b: StepTestFile) => number[], opts: { uncertainty?: string } = {}): Uint8Array {
        const b = new StepTestFile();
        const faces = body(b);
        const shell = b.add(`CLOSED_SHELL('',(${faces.map((f) => `#${f}`).join(',')}))`);
        return b.file('ADVANCED_BREP_SHAPE_REPRESENTATION', b.add(`MANIFOLD_SOLID_BREP('',#${shell})`), opts.uncertainty ?? '1.E-07');
    }

    /** One open sheet of the faces `body` writes. */
    static sheet(body: (b: StepTestFile) => number[], opts: { uncertainty?: string } = {}): Uint8Array {
        const b = new StepTestFile();
        const faces = body(b);
        const shell = b.add(`OPEN_SHELL('',(${faces.map((f) => `#${f}`).join(',')}))`);
        return b.file('MANIFOLD_SURFACE_SHAPE_REPRESENTATION', b.add(`SHELL_BASED_SURFACE_MODEL('',(#${shell}))`), opts.uncertainty ?? '1.E-07');
    }

    private file(representation: string, item: number, uncertainty: string): Uint8Array {
        const mm = this.add(`( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )`);
        const rad = this.add(`( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )`);
        const sr = this.add(`( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() )`);
        const unc = this.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${uncertainty}),#${mm},'distance_accuracy_value','')`);
        const ctx = this.add(`( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${mm},#${rad},#${sr})) REPRESENTATION_CONTEXT('',''))`);
        const rep = this.add(`${representation}('',(#${item}),#${ctx})`);
        const app = this.add(`APPLICATION_CONTEXT('')`);
        const prod = this.add(`PRODUCT('part','part','',(#${this.add(`PRODUCT_CONTEXT('',#${app},'mechanical')`)}))`);
        const pdf = this.add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
        const pd = this.add(`PRODUCT_DEFINITION('design','',#${pdf},#${this.add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${app},'design')`)})`);
        this.add(`SHAPE_DEFINITION_REPRESENTATION(#${this.add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`)},#${rep})`);
        const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('part','2026-11-15',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${this.lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
        return new TextEncoder().encode(text);
    }

    add(e: string): number { this.lines.push(`#${this.lines.length + 1}=${e};`); return this.lines.length; }
    point(p: readonly number[]): number { return this.add(`CARTESIAN_POINT('',(${p.map(real).join(',')}))`); }
    dir(d: readonly number[]): number { return this.add(`DIRECTION('',(${d.map((x) => real(+x.toFixed(15))).join(',')}))`); }
    frame(o: readonly number[], z: readonly number[] = [0, 0, 1], x: readonly number[] = [1, 0, 0]): number { return this.add(`AXIS2_PLACEMENT_3D('',#${this.point(o)},#${this.dir(z)},#${this.dir(x)})`); }
    vertex(p: readonly number[]): number { return this.add(`VERTEX_POINT('',#${this.point(p)})`); }
    /** A whole circle about +z at height `z`, its one vertex at angle `a`. */
    ring(z: number, r: number, a: number): number { return this.ringThrough(z, r, [r * Math.cos(a), r * Math.sin(a), z]); }
    /** A whole circle about +z at height `z`, its one vertex at `p` (on it, or off it by as much as a test wants). */
    ringThrough(z: number, r: number, p: readonly number[]): number {
        const v = this.vertex(p);
        return this.add(`EDGE_CURVE('',#${v},#${v},#${this.add(`CIRCLE('',#${this.frame([0, 0, z])},${real(r)})`)},.T.)`);
    }
    line(a: number, b: number, p: readonly number[], q: readonly number[]): number {
        const d = q.map((x, i) => x - p[i]), n = Math.hypot(...d);
        const l = this.add(`LINE('',#${this.point(p)},#${this.add(`VECTOR('',#${this.dir(d.map((x) => x / n))},${real(n)})`)})`);
        return this.add(`EDGE_CURVE('',#${a},#${b},#${l},.T.)`);
    }
    /**
     * A helix about +z of radius `r` rising `pitch` a turn, from angle `t0`
     * to `t1` at height `z0 + pitch·t/2π`, between vertices `a` and `b`: a
     * cubic B-spline, one Hermite piece per 1/32 turn (within about 2e-5
     * of the helix at r = 5).
     */
    helix(a: number, b: number, r: number, pitch: number, t0: number, t1: number, z0: number): number {
        const c = pitch / (2 * Math.PI);
        const n = Math.ceil(((t1 - t0) / (2 * Math.PI)) * 32), h = (t1 - t0) / n;
        const at = (t: number) => [r * Math.cos(t), r * Math.sin(t), z0 + c * t];
        const d = (t: number) => [-r * Math.sin(t), r * Math.cos(t), c];
        const pts: number[][] = [at(t0)];
        for (let i = 0; i < n; i++) {
            const ta = t0 + i * h, tb = ta + h, pa = at(ta), pb = at(tb), da = d(ta), db = d(tb);
            pts.push(pa.map((x, k) => x + (h / 3) * da[k]), pb.map((x, k) => x - (h / 3) * db[k]), pb);
        }
        const mults = [4, ...Array.from({ length: n - 1 }, () => 3), 4];
        const knots = Array.from({ length: n + 1 }, (_, i) => real(i));
        const curve = this.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${pts.map((p) => `#${this.point(p)}`).join(',')}),.UNSPECIFIED.,.F.,.F.,(${mults.join(',')}),(${knots.join(',')}),.UNSPECIFIED.)`);
        return this.add(`EDGE_CURVE('',#${a},#${b},#${curve},.T.)`);
    }
    /** A cylinder about +z of radius `r` from 0 to `h` as a rational B-spline: degree 1 up (u), a quadratic circle round (v); its normal points in. */
    splineCylinder(r: number, h: number): number {
        const sq = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
        const w = sq.map((_, j) => (j % 2 ? Math.SQRT1_2 : 1));
        const rows = [0, h].map((z) => `(${sq.map(([x, y]) => `#${this.point([r * x, r * y, z])}`).join(',')})`);
        return this.add(`( BOUNDED_SURFACE() B_SPLINE_SURFACE(1,2,(${rows.join(',')}),.UNSPECIFIED.,.F.,.T.,.F.) `
            + `B_SPLINE_SURFACE_WITH_KNOTS((2,2),(3,2,2,2,3),(0.,1.),(0.,1.,2.,3.,4.),.UNSPECIFIED.) GEOMETRIC_REPRESENTATION_ITEM() `
            + `RATIONAL_B_SPLINE_SURFACE(((${w.map(real).join(',')}),(${w.map(real).join(',')}))) REPRESENTATION_ITEM('') SURFACE() )`);
    }
    oriented(e: number, same: boolean): number { return this.add(`ORIENTED_EDGE('',*,*,#${e},${same ? '.T.' : '.F.'})`); }
    loop(edges: [number, boolean][]): number { return this.add(`EDGE_LOOP('',(${edges.map(([e, s]) => `#${this.oriented(e, s)}`).join(',')}))`); }
    bound(loop: number, outer = false): number { return this.add(`${outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',#${loop},.T.)`); }
    face(bounds: number[], surface: number, same: boolean): number { return this.add(`ADVANCED_FACE('',(${bounds.map((x) => `#${x}`).join(',')}),#${surface},${same ? '.T.' : '.F.'})`); }
    plane(z: number): number { return this.add(`PLANE('',#${this.frame([0, 0, z])})`); }
    /** A disc at height `z` bounded by `ring`, facing up or down. */
    disc(ring: number, z: number, up: boolean): number { return this.face([this.bound(this.loop([[ring, up]]), true)], this.plane(z), up); }
    vertexOf(edge: number): number { return Number(/EDGE_CURVE\('',#(\d+)/.exec(this.lines[edge - 1])![1]); }
}
