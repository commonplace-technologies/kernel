/**
 * The testbed's viewport: plain three.js drawing exactly what the
 * worker sent (`MeshDrawing`, from `kernelTessellation`), meant to be
 * read and lifted into an app. Z-up. It draws the house Technical display
 * style (`vendor/design-system/render/displayStyles.ts`): the work on the
 * gray field, faces as paper under the paper light (an even floor and a
 * key, no tone mapping), with their backs a step darker so a sheet's
 * orientation shows; hard edges in theme ink at the object pen, creases
 * dashed (valley) or dash-dot (mountain), soft edges at the hair pen and
 * hidden unless asked for; a two-tier grid, the world axes in the house
 * axis colors, and a scale bar. The camera follows the house navigation
 * law (`navigation.ts`). Hover is local (a raycast on the triangles, a
 * pixel distance to the edges); a click becomes a ray the worker answers
 * with `kernelQuery.pickEdge` / `pickFace`.
 */
import {
    AmbientLight, BackSide, Box3, BufferAttribute, BufferGeometry, Camera, Color, DirectionalLight, DoubleSide, Float32BufferAttribute,
    FrontSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshLambertMaterial, NoToneMapping, OrthographicCamera,
    PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { PAPER_FACE_FLOOR, PAPER_FACE_KEY, TECHNICAL } from '../../../vendor/design-system/render/displayStyles';
import { scaleBarLetter, scaleBarReading } from '../../../vendor/design-system/render/scaleBar';
import { attachNavigation, worldPerPixel } from './navigation';
import type { MeshDrawing } from './protocol';

export type Entity = { mesh: number; kind: 'face' | 'edge' | 'vertex'; id: string };
export type ViewName = 'top' | 'front' | 'iso';

/** A click, as the worker's pick takes it. */
export interface PickRay {
    origin: [number, number, number];
    direction: [number, number, number];
    /** The edge pick's reach: `gap + gapPerDepth × depth`, about 6 px on screen. */
    gap: number;
    gapPerDepth: number;
}

/** Pixels within which the cursor is on an edge or a corner. */
const NEAR_PX = 6;
/** A pen in paper millimeters, as CSS px at the nominal 96 px to the inch. */
const penPx = (mm: number): number => (mm / 25.4) * 96;
const PEN = TECHNICAL.pen ?? { hair: 0.18, object: 0.35, frame: 0.7 };
/** The axis rays' dashes and letters, in CSS px. */
const AXIS_DASH_PX = 6;
const AXIS_GAP_PX = 4;
const AXIS_LETTER_PX = 56;

/** A house token as a color and an alpha, resolved by the browser (so `color-mix` and `var()` work). */
let probe: HTMLSpanElement | null = null;
function token(name: string): { color: Color; alpha: number } {
    if (!probe) {
        probe = document.createElement('span');
        probe.hidden = true;
        document.body.append(probe);
    }
    probe.style.color = `var(${name})`;
    const text = getComputedStyle(probe).color;
    const n = (text.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
    if (text.startsWith('color(')) return { color: new Color().setRGB(n[0], n[1], n[2], 'srgb'), alpha: n[3] ?? 1 };
    return { color: new Color().setRGB((n[0] ?? 128) / 255, (n[1] ?? 128) / 255, (n[2] ?? 128) / 255, 'srgb'), alpha: n[3] ?? 1 };
}
const css = (name: string): Color => token(name).color;

/** Cut a polyline into dashes along its length (`pattern`: on, off, on, off … in world units). */
function dashed(points: Float32Array, from: number, to: number, pattern: readonly number[], out: number[]): void {
    let k = 0;
    let left = pattern[0];
    for (let i = from; i + 1 < to; i++) {
        const a = new Vector3().fromArray(points, i * 3);
        const b = new Vector3().fromArray(points, (i + 1) * 3);
        const length = a.distanceTo(b);
        let t = 0;
        while (t < length) {
            const step = Math.min(left, length - t);
            if (k % 2 === 0) {
                const p = a.clone().lerp(b, t / length);
                const q = a.clone().lerp(b, (t + step) / length);
                out.push(p.x, p.y, p.z, q.x, q.y, q.z);
            }
            t += step;
            left -= step;
            if (left <= 1e-12) { k = (k + 1) % pattern.length; left = pattern[k]; }
        }
    }
}

/** A polyline as segment pairs. */
function solid(points: Float32Array, from: number, to: number, out: number[]): void {
    for (let i = from; i + 1 < to; i++) {
        for (let j = 0; j < 3; j++) out.push(points[i * 3 + j]);
        for (let j = 0; j < 3; j++) out.push(points[(i + 1) * 3 + j]);
    }
}

export class View {
    readonly canvas: HTMLCanvasElement;
    private readonly renderer: WebGLRenderer;
    private readonly scene = new Scene();
    private readonly perspective = new PerspectiveCamera(35, 1, 0.01, 1000);
    private readonly parallel = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
    private camera: PerspectiveCamera | OrthographicCamera = this.perspective;
    private readonly controls: OrbitControls;
    private readonly sun = new DirectionalLight(0xffffff, 1.6);
    private readonly model = new Group();
    private readonly overlay = new Group();
    private readonly grid = new Group();
    private readonly axes = new Group();
    private readonly axisInk = (['--axis-x', '--axis-y', '--axis-z'] as const).map(() => new LineMaterial({ linewidth: penPx(PEN.object) }));
    private readonly axisDash = (['--axis-x', '--axis-y', '--axis-z'] as const).map(() => new LineMaterial({ linewidth: penPx(PEN.object), dashed: true }));
    private readonly front = new MeshLambertMaterial({ side: FrontSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly back = new MeshLambertMaterial({ side: BackSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly ink = new LineMaterial({ linewidth: penPx(PEN.object) });
    private readonly softInk = new LineMaterial({ linewidth: penPx(PEN.hair) });
    private readonly pickInk = new LineMaterial({ linewidth: 3 });
    private readonly hoverInk = new LineMaterial({ linewidth: 2.5 });
    private readonly pickFill = new MeshBasicMaterial({ side: DoubleSide, transparent: true, opacity: 0.18, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    private readonly hoverFill = new MeshBasicMaterial({ side: DoubleSide, transparent: true, opacity: 0.1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    private meshes: readonly MeshDrawing[] = [];
    private faceMeshes: Mesh[] = [];
    private softLines: LineSegments2[] = [];
    private bounds = new Box3();
    private reach = 1;
    private picked: Entity | null = null;
    private hovered: Entity | null = null;
    private frame = 0;
    private down: { x: number; y: number } | null = null;
    /** Soft edges are drawn only when asked for. */
    showSoft = false;
    /** Back faces darker than front faces, so a sheet's orientation shows. */
    showBacks = true;

    private readonly host: HTMLElement;
    private readonly letters: HTMLElement[];
    private readonly origin: HTMLElement;
    private readonly scaleBar: SVGSVGElement;
    private scaleKey = '';
    private readonly onPick: (ray: PickRay | null) => void;

    constructor(host: HTMLElement, onPick: (ray: PickRay | null) => void) {
        this.host = host;
        this.onPick = onPick;
        this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
        this.renderer.setPixelRatio(window.devicePixelRatio);
        // The paper light draws a face at its color exactly: no tone mapping.
        this.renderer.toneMapping = NoToneMapping;
        this.canvas = this.renderer.domElement;
        host.prepend(this.canvas);
        for (const camera of [this.perspective, this.parallel]) camera.up.set(0, 0, 1); // the kernel is Z-up
        this.controls = new OrbitControls(this.camera, this.canvas);
        this.controls.addEventListener('change', () => { if (this.camera === this.parallel) this.frameParallel(); this.draw(); });
        const navigation = attachNavigation({
            canvas: this.canvas, controls: this.controls, camera: () => this.camera,
            changed: () => { this.frameParallel(); this.draw(); }, fit: () => this.fit(),
        });
        // three scales irradiance by the Lambert BRDF's 1/π, so π·f lights a face to fraction f of its color.
        this.scene.add(new AmbientLight(0xffffff, Math.PI * PAPER_FACE_FLOOR), this.sun, this.grid, this.axes, this.model, this.overlay);
        this.sun.intensity = Math.PI * PAPER_FACE_KEY;
        this.letters = (['x', 'y', 'z'] as const).map((axis) => {
            const letter = document.createElement('span');
            letter.className = 'axis-letter';
            letter.dataset.axis = axis;
            letter.textContent = axis.toUpperCase();
            letter.setAttribute('aria-hidden', 'true');
            return letter;
        });
        this.origin = document.createElement('span');
        this.origin.className = 'axis-origin';
        this.origin.setAttribute('aria-hidden', 'true');
        this.scaleBar = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        this.scaleBar.classList.add('scale-bar');
        this.scaleBar.setAttribute('aria-hidden', 'true');
        this.canvas.after(this.origin, ...this.letters, this.scaleBar);
        this.recolor();
        new ResizeObserver(() => this.resize()).observe(host);
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { this.recolor(); this.rebuild(); });
        this.canvas.addEventListener('pointerdown', (e) => {
            // Only a plain primary press picks; a right press (or macOS Ctrl + click) is the camera's or the menu's.
            this.down = e.button === 0 && !navigation.isSecondary(e) ? { x: e.clientX, y: e.clientY } : null;
        });
        this.canvas.addEventListener('pointerup', (e) => {
            const d = this.down;
            this.down = null;
            if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) this.click(e);
        });
        this.canvas.addEventListener('pointermove', (e) => {
            if (e.buttons !== 0) return;
            cancelAnimationFrame(this.frame);
            this.frame = requestAnimationFrame(() => this.hover(e));
        });
        this.canvas.addEventListener('pointerleave', () => this.setHover(null));
        this.canvas.addEventListener('dblclick', (e) => this.orbitAbout(e));
    }

    /** Read the ink and paper from the page's color tokens (the Technical style's). */
    private recolor(): void {
        const t = TECHNICAL.tokens;
        this.front.color = css(t.paper);
        this.back.color = this.showBacks ? css('--pg-face-back') : css(t.paper);
        this.ink.color = css(t.ink);
        this.softInk.color = css(t.ink);
        t.axes.forEach((name, i) => { this.axisInk[i].color = css(name); this.axisDash[i].color = css(name); });
        this.pickInk.color = css('--pg-pick');
        this.hoverInk.color = css('--pg-pick');
        this.pickFill.color = css('--pg-pick');
        this.hoverFill.color = css('--pg-pick');
    }

    private resize(): void {
        const { clientWidth: w, clientHeight: h } = this.host;
        if (w === 0 || h === 0) return;
        this.renderer.setSize(w, h, false);
        for (const m of [this.ink, this.softInk, this.pickInk, this.hoverInk, ...this.axisInk, ...this.axisDash]) m.resolution.set(w, h);
        this.perspective.aspect = w / h;
        this.perspective.updateProjectionMatrix();
        this.frameParallel();
        this.draw();
    }

    draw(): void {
        this.sun.position.copy(this.camera.position);
        this.dashAxes();
        this.renderer.render(this.scene, this.camera);
        this.placeAxisLetters();
        this.drawScaleBar();
    }

    /** Show a run's meshes. The camera stays where it is if the model is about where it was. */
    setMeshes(meshes: readonly MeshDrawing[]): void {
        const before = this.bounds.clone();
        this.meshes = meshes;
        this.picked = null;
        this.hovered = null;
        this.rebuild();
        const after = this.bounds;
        const moved = before.isEmpty() || after.isEmpty()
            || before.min.distanceTo(after.min) + before.max.distanceTo(after.max) > 0.25 * Math.max(this.reach, 1e-9);
        if (moved) this.fit();
        else this.draw();
    }

    /** Rebuild the scene from the drawings (after new meshes, a color change or a toggle). */
    rebuild(): void {
        this.recolor();
        for (const group of [this.model, this.overlay]) {
            for (const child of [...group.children]) {
                group.remove(child);
                (child as Mesh).geometry.dispose();
            }
        }
        this.faceMeshes = [];
        this.softLines = [];
        this.bounds = new Box3();
        for (const m of this.meshes) {
            const faces = new BufferGeometry();
            faces.setAttribute('position', new BufferAttribute(m.positions, 3));
            faces.setAttribute('normal', new BufferAttribute(m.normals, 3));
            faces.computeBoundingBox();
            if (faces.boundingBox) this.bounds.union(faces.boundingBox);
            const front = new Mesh(faces, this.front);
            this.faceMeshes.push(front);
            this.model.add(front, new Mesh(faces, this.back));
            for (let i = 0; i < m.vertexPositions.length; i += 3) this.bounds.expandByPoint(new Vector3().fromArray(m.vertexPositions, i));
        }
        const size = this.bounds.isEmpty() ? new Vector3(1, 1, 1) : this.bounds.getSize(new Vector3());
        this.reach = Math.max(size.length(), 1e-6);
        const dash = this.reach / 80;
        for (const m of this.meshes) {
            const hard: number[] = [];
            const soft: number[] = [];
            for (let i = 0; i < m.edgeIds.length; i++) {
                const from = m.edgeStarts[i];
                const to = m.edgeStarts[i + 1];
                const kind = m.edgeKinds[i];
                if (kind === 0) solid(m.edgePoints, from, to, hard);
                else if (kind === 1) solid(m.edgePoints, from, to, soft);
                else if (kind === 2) dashed(m.edgePoints, from, to, [dash, dash * 0.7], hard);
                else dashed(m.edgePoints, from, to, [dash * 1.6, dash * 0.6, dash * 0.2, dash * 0.6], hard);
            }
            if (hard.length > 0) this.model.add(this.lines(hard, this.ink));
            if (soft.length > 0) {
                const lines = this.lines(soft, this.softInk);
                lines.visible = this.showSoft;
                this.softLines.push(lines);
                this.model.add(lines);
            }
        }
        this.rebuildGrid();
        this.rebuildAxes();
        this.rebuildOverlay();
        this.frameParallel();
        this.draw();
    }

    private lines(segments: readonly number[], material: LineMaterial): LineSegments2 {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(segments as number[]);
        return new LineSegments2(geometry, material);
    }

    /**
     * The two-tier grid on z = 0 under the model: minor lines in
     * `--grid-minor` a power of ten apart that suits the model's size, and
     * every tenth a major line in `--gray-50`.
     */
    private rebuildGrid(): void {
        for (const child of [...this.grid.children]) {
            this.grid.remove(child);
            (child as LineSegments).geometry.dispose();
        }
        const size = this.bounds.isEmpty() ? new Vector3(1, 1, 0) : this.bounds.getSize(new Vector3());
        const span = Math.max(size.x, size.y, this.reach / 2, 1e-6);
        const minor = 10 ** Math.floor(Math.log10(span / 2));
        const major = minor * 10;
        const half = Math.max(major, Math.ceil((span * 2) / major) * major);
        const center = this.bounds.isEmpty() ? new Vector3() : this.bounds.getCenter(new Vector3());
        const cx = Math.round(center.x / minor) * minor;
        const cy = Math.round(center.y / minor) * minor;
        const tiers = [{ step: minor, name: TECHNICAL.tokens.gridMinor, minorTier: true }, { step: major, name: TECHNICAL.tokens.gridMajor, minorTier: false }];
        for (const { step, name, minorTier } of tiers) {
            const points: number[] = [];
            const lo = (c: number): number => Math.ceil((c - half) / step);
            const hi = (c: number): number => Math.floor((c + half) / step);
            // A major line is drawn once, by its own tier.
            const skip = (k: number): boolean => minorTier && k % 10 === 0;
            for (let k = lo(cx); k <= hi(cx); k++) if (!skip(k)) points.push(k * step, cy - half, 0, k * step, cy + half, 0);
            for (let k = lo(cy); k <= hi(cy); k++) if (!skip(k)) points.push(cx - half, k * step, 0, cx + half, k * step, 0);
            const geometry = new BufferGeometry();
            geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
            const { color, alpha } = token(name);
            const lines = new LineSegments(geometry, new LineBasicMaterial({ color, transparent: alpha < 1, opacity: alpha, depthWrite: false }));
            lines.renderOrder = -1;
            this.grid.add(lines);
        }
    }

    /** The world axes through the origin: each positive ray solid, each negative ray dashed, in the house axis colors. */
    private rebuildAxes(): void {
        for (const child of [...this.axes.children]) {
            this.axes.remove(child);
            (child as LineSegments2).geometry.dispose();
        }
        const far = Math.max(this.reach * 40, 10);
        for (let i = 0; i < 3; i++) {
            const to = [0, 0, 0];
            to[i] = far;
            const back = [0, 0, 0];
            back[i] = -far;
            this.axes.add(this.lines([0, 0, 0, ...to], this.axisInk[i]));
            const dashed = this.lines([0, 0, 0, ...back], this.axisDash[i]);
            dashed.computeLineDistances();
            this.axes.add(dashed);
        }
    }

    /** Keep the negative rays' dashes a fixed size on screen, measured at the origin. */
    private dashAxes(): void {
        const wpp = worldPerPixel(this.camera, new Vector3(), this.host.clientHeight);
        if (!(wpp > 0)) return;
        for (const m of this.axisDash) { m.dashSize = AXIS_DASH_PX * wpp; m.gapSize = AXIS_GAP_PX * wpp; }
    }

    /** The letters X, Y and Z on each positive ray near the origin, and the origin's dot. */
    private placeAxisLetters(): void {
        const { clientWidth: w, clientHeight: h } = this.host;
        const wpp = worldPerPixel(this.camera, new Vector3(), h);
        const at = (p: Vector3): { x: number; y: number; ok: boolean } => {
            const v = p.clone().project(this.camera);
            return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, ok: v.z > -1 && v.z < 1 };
        };
        const place = (el: HTMLElement, p: { x: number; y: number; ok: boolean }): void => {
            el.hidden = !p.ok || !(wpp > 0);
            el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`;
        };
        place(this.origin, at(new Vector3()));
        this.letters.forEach((el, i) => {
            const p = new Vector3();
            p.setComponent(i, AXIS_LETTER_PX * wpp);
            place(el, at(p));
        });
    }

    /**
     * The scale bar: the house length nearest 160 px at the pivot, in meters
     * (a kernel unit is a meter), drawn as an architect's graphic scale.
     */
    private drawScaleBar(): void {
        const wpp = worldPerPixel(this.camera, this.controls.target, this.host.clientHeight);
        const reading = wpp > 0 ? scaleBarReading(1 / wpp, 'metric', 'm') : null;
        const key = reading ? `${reading.worldLength}|${Math.round(reading.pixelLength)}` : '';
        if (key === this.scaleKey) return;
        this.scaleKey = key;
        this.scaleBar.replaceChildren();
        if (!reading) return;
        const ns = 'http://www.w3.org/2000/svg';
        const L = reading.pixelLength;
        const pad = 1;
        const strip = 6;
        const labelY = strip + 14;
        this.scaleBar.setAttribute('width', String(Math.ceil(L + 2 * pad + 40)));
        this.scaleBar.setAttribute('height', String(labelY + 4));
        const stops = [0, 0.125, 0.25, 0.5, 1];
        for (let i = 0; i + 1 < stops.length; i++) {
            for (let row = 0; row < 2; row++) {
                const r = document.createElementNS(ns, 'rect');
                r.setAttribute('x', String(pad + stops[i] * L));
                r.setAttribute('y', String(pad + (row * strip) / 2));
                r.setAttribute('width', String((stops[i + 1] - stops[i]) * L));
                r.setAttribute('height', String(strip / 2));
                r.setAttribute('class', (i + row) % 2 === 0 ? 'ink' : 'paper');
                this.scaleBar.append(r);
            }
        }
        const frame = document.createElementNS(ns, 'rect');
        frame.setAttribute('x', String(pad));
        frame.setAttribute('y', String(pad));
        frame.setAttribute('width', String(L));
        frame.setAttribute('height', String(strip));
        frame.setAttribute('class', 'frame');
        this.scaleBar.append(frame);
        [0, 0.5, 1].forEach((f, i) => {
            const t = document.createElementNS(ns, 'text');
            t.setAttribute('x', String(pad + f * L));
            t.setAttribute('y', String(labelY));
            t.setAttribute('text-anchor', i === 0 ? 'start' : i === 2 ? 'end' : 'middle');
            const value = i === 0 ? '0' : scaleBarLetter(f * reading.worldLength, reading, 'metric');
            t.textContent = i === 2 && reading.unitTag ? `${value} ${reading.unitTag}` : value;
            this.scaleBar.append(t);
        });
    }

    setSoftVisible(on: boolean): void {
        this.showSoft = on;
        for (const lines of this.softLines) lines.visible = on;
        this.draw();
    }

    setBacksVisible(on: boolean): void {
        this.showBacks = on;
        this.recolor();
        this.draw();
    }

    // --- Camera -------------------------------------------------------------------

    /** Frame the whole model from where the camera looks now (or from the iso direction). */
    fit(direction?: Vector3): void {
        const center = this.bounds.isEmpty() ? new Vector3() : this.bounds.getCenter(new Vector3());
        const along = direction ?? this.camera.position.clone().sub(this.controls.target);
        if (along.lengthSq() === 0) along.set(1, -1.4, 0.9);
        along.normalize();
        this.controls.target.copy(center);
        for (const camera of [this.perspective, this.parallel]) {
            camera.position.copy(center).addScaledVector(along, this.reach * 1.9);
            camera.near = this.reach / 100;
            camera.far = this.reach * 100;
            // Looking straight down, Z-up is degenerate: +Y is up on the screen.
            camera.up.set(0, 0, 1);
            if (Math.abs(along.z) > 0.999) camera.up.set(0, 1, 0);
            camera.lookAt(center);
            camera.updateProjectionMatrix();
        }
        this.frameParallel();
        this.controls.update();
        this.draw();
    }

    setView(name: ViewName): void {
        if (name !== 'iso') this.setParallel(true);
        this.fit(name === 'top' ? new Vector3(0, 0, 1) : name === 'front' ? new Vector3(0, -1, 0) : new Vector3(1, -1.4, 0.9));
    }

    get isParallel(): boolean {
        return this.camera === this.parallel;
    }

    setParallel(on: boolean): void {
        const next = on ? this.parallel : this.perspective;
        if (next === this.camera) return;
        next.position.copy(this.camera.position);
        next.up.copy(this.camera.up);
        next.lookAt(this.controls.target);
        this.camera = next;
        this.controls.object = next;
        this.frameParallel();
        this.controls.update();
        this.draw();
    }

    /** Size the parallel camera's frustum to the model at the current distance. */
    private frameParallel(): void {
        const { clientWidth: w, clientHeight: h } = this.host;
        if (w === 0 || h === 0) return;
        const distance = this.parallel.position.distanceTo(this.controls?.target ?? new Vector3());
        const half = Math.max(distance * Math.tan((this.perspective.fov * Math.PI) / 360), 1e-6);
        this.parallel.left = (-half * w) / h;
        this.parallel.right = (half * w) / h;
        this.parallel.top = half;
        this.parallel.bottom = -half;
        this.parallel.updateProjectionMatrix();
    }

    /** Orbit about the point under the cursor, on a face. */
    private orbitAbout(event: MouseEvent): void {
        const hit = this.raycastFace(event);
        if (!hit) return;
        this.controls.target.copy(hit.point);
        this.controls.update();
        this.draw();
    }

    /** Orbit or pan by a step, for the keyboard. */
    nudge(dx: number, dy: number, pan: boolean): void {
        const offset = this.camera.position.clone().sub(this.controls.target);
        if (pan) {
            const right = new Vector3().crossVectors(offset, this.camera.up).normalize().multiplyScalar(-dx * this.reach * 0.05);
            const up = this.camera.up.clone().normalize().multiplyScalar(dy * this.reach * 0.05);
            this.camera.position.add(right).add(up);
            this.controls.target.add(right).add(up);
        } else {
            offset.applyAxisAngle(new Vector3(0, 0, 1), dx * 0.12);
            const side = new Vector3().crossVectors(offset, new Vector3(0, 0, 1)).normalize();
            const tilted = offset.clone().applyAxisAngle(side, dy * 0.12);
            if (Math.abs(tilted.clone().normalize().z) < 0.995) offset.copy(tilted);
            this.camera.position.copy(this.controls.target).add(offset);
        }
        this.camera.lookAt(this.controls.target);
        this.controls.update();
        this.draw();
    }

    zoom(factor: number): void {
        const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
        this.camera.position.copy(this.controls.target).add(offset);
        if (this.camera === this.parallel) this.frameParallel();
        this.controls.update();
        this.draw();
    }

    // --- Picking -------------------------------------------------------------------

    private pointer(event: MouseEvent): Vector2 {
        const r = this.canvas.getBoundingClientRect();
        return new Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
    }

    private raycastFace(event: MouseEvent): { mesh: number; id: string; point: Vector3 } | null {
        const raycaster = new Raycaster();
        raycaster.setFromCamera(this.pointer(event), this.camera as Camera);
        const hits = raycaster.intersectObjects(this.faceMeshes, false);
        const hit = hits[0];
        if (!hit || hit.faceIndex == null) return null;
        const mesh = this.faceMeshes.indexOf(hit.object as Mesh);
        const drawing = this.meshes[mesh];
        const vertex = hit.faceIndex * 3;
        let lo = 0;
        let hi = drawing.faceIds.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (drawing.faceStarts[mid] <= vertex) lo = mid; else hi = mid - 1;
        }
        return { mesh, id: drawing.faceIds[lo], point: hit.point };
    }

    /** The edge or corner within a few pixels of the cursor, nearest first. */
    private nearEdge(event: MouseEvent): Entity | null {
        const r = this.canvas.getBoundingClientRect();
        const cursor = new Vector2(event.clientX - r.left, event.clientY - r.top);
        const screen = (v: Vector3): Vector2 => {
            const p = v.clone().project(this.camera);
            return new Vector2((p.x + 1) / 2 * r.width, (1 - p.y) / 2 * r.height);
        };
        let best: Entity | null = null;
        let bestDistance = NEAR_PX;
        this.meshes.forEach((m, mesh) => {
            for (let i = 0; i < m.vertexIds.length; i++) {
                const d = screen(new Vector3().fromArray(m.vertexPositions, i * 3)).distanceTo(cursor);
                if (d < bestDistance) { bestDistance = d; best = { mesh, kind: 'vertex', id: m.vertexIds[i] }; }
            }
            if (best?.kind === 'vertex') return;
            for (let e = 0; e < m.edgeIds.length; e++) {
                if (m.edgeKinds[e] === 1 && !this.showSoft) continue;
                for (let i = m.edgeStarts[e]; i + 1 < m.edgeStarts[e + 1]; i++) {
                    const a = screen(new Vector3().fromArray(m.edgePoints, i * 3));
                    const b = screen(new Vector3().fromArray(m.edgePoints, (i + 1) * 3));
                    const ab = b.clone().sub(a);
                    const t = Math.max(0, Math.min(1, cursor.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-9)));
                    const d = a.clone().addScaledVector(ab, t).distanceTo(cursor);
                    if (d < bestDistance) { bestDistance = d; best = { mesh, kind: 'edge', id: m.edgeIds[e] }; }
                }
            }
        });
        return best;
    }

    private hover(event: PointerEvent): void {
        const edge = this.nearEdge(event);
        const face = edge ? null : this.raycastFace(event);
        this.setHover(edge ?? (face ? { mesh: face.mesh, kind: 'face', id: face.id } : null));
        this.canvas.style.cursor = this.hovered ? 'pointer' : '';
    }

    private setHover(entity: Entity | null): void {
        if (entity?.id === this.hovered?.id && entity?.mesh === this.hovered?.mesh) return;
        this.hovered = entity;
        this.rebuildOverlay();
        this.draw();
    }

    /** A click: hand the worker a ray, with the reach that makes about 6 px at any depth. */
    private click(event: MouseEvent): void {
        const raycaster = new Raycaster();
        raycaster.setFromCamera(this.pointer(event), this.camera as Camera);
        const { origin, direction } = raycaster.ray;
        const h = this.canvas.getBoundingClientRect().height || 1;
        const ray: PickRay = this.camera === this.parallel
            ? { origin: origin.toArray(), direction: direction.toArray(), gap: (NEAR_PX * (this.parallel.top - this.parallel.bottom)) / h, gapPerDepth: 0 }
            : { origin: origin.toArray(), direction: direction.toArray(), gap: 0, gapPerDepth: (NEAR_PX * 2 * Math.tan((this.perspective.fov * Math.PI) / 360)) / h };
        const hit = this.nearEdge(event) ?? this.raycastFace(event);
        this.onPick(hit ? ray : null);
    }

    /** Highlight what the Inspector shows. */
    setPicked(entity: Entity | null): void {
        this.picked = entity;
        this.rebuildOverlay();
        this.draw();
    }

    private rebuildOverlay(): void {
        for (const child of [...this.overlay.children]) {
            this.overlay.remove(child);
            (child as Mesh).geometry.dispose();
        }
        for (const [entity, fill, ink] of [[this.picked, this.pickFill, this.pickInk], [this.hovered, this.hoverFill, this.hoverInk]] as const) {
            if (!entity) continue;
            const m = this.meshes[entity.mesh];
            if (!m) continue;
            if (entity.kind === 'face') {
                const i = m.faceIds.indexOf(entity.id);
                if (i < 0) continue;
                const geometry = new BufferGeometry();
                geometry.setAttribute('position', new BufferAttribute(m.positions.slice(m.faceStarts[i] * 3, m.faceStarts[i + 1] * 3), 3));
                this.overlay.add(new Mesh(geometry, fill));
            } else if (entity.kind === 'edge') {
                const i = m.edgeIds.indexOf(entity.id);
                if (i < 0) continue;
                const segments: number[] = [];
                solid(m.edgePoints, m.edgeStarts[i], m.edgeStarts[i + 1], segments);
                if (segments.length > 0) this.overlay.add(this.lines(segments, ink));
            } else {
                const i = m.vertexIds.indexOf(entity.id);
                if (i < 0) continue;
                const p = new Vector3().fromArray(m.vertexPositions, i * 3);
                const s = this.reach / 120;
                this.overlay.add(this.lines([p.x - s, p.y, p.z, p.x + s, p.y, p.z, p.x, p.y - s, p.z, p.x, p.y + s, p.z, p.x, p.y, p.z - s, p.x, p.y, p.z + s], ink));
            }
        }
    }
}
