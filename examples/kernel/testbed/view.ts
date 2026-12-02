/**
 * The testbed's viewport: plain three.js drawing exactly what the
 * worker sent (`MeshDrawing`, from `kernelTessellation`), meant to be
 * read and lifted into an app. Z-up. Faces in paper white with their
 * backs darker; hard edges in ink, creases dashed (valley) or dash-dot
 * (mountain), soft edges hidden unless asked for. Hover is local (a
 * raycast on the triangles, a pixel distance to the edges); a click
 * becomes a ray the worker answers with `kernelQuery.pickEdge` /
 * `pickFace`.
 */
import {
    AmbientLight, BackSide, Box3, BufferAttribute, BufferGeometry, Camera, Color, DirectionalLight, DoubleSide, FrontSide, GridHelper,
    Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, OrthographicCamera, PerspectiveCamera, Raycaster, Scene, Vector2,
    Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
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
const css = (name: string): Color => new Color(getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#808080');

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
    private grid: GridHelper | null = null;
    private readonly front = new MeshLambertMaterial({ side: FrontSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly back = new MeshLambertMaterial({ side: BackSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly ink = new LineMaterial({ linewidth: 1.5 });
    private readonly softInk = new LineMaterial({ linewidth: 1 });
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
    private readonly triad: SVGSVGElement;
    private readonly gridLabel: HTMLElement;
    private readonly onPick: (ray: PickRay | null) => void;

    constructor(host: HTMLElement, triad: SVGSVGElement, gridLabel: HTMLElement, onPick: (ray: PickRay | null) => void) {
        this.host = host;
        this.triad = triad;
        this.gridLabel = gridLabel;
        this.onPick = onPick;
        this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.canvas = this.renderer.domElement;
        host.prepend(this.canvas);
        for (const camera of [this.perspective, this.parallel]) camera.up.set(0, 0, 1); // the kernel is Z-up
        this.controls = new OrbitControls(this.camera, this.canvas);
        this.controls.addEventListener('change', () => this.draw());
        this.scene.add(new AmbientLight(0xffffff, 1.4), this.sun, this.model, this.overlay);
        this.recolor();
        new ResizeObserver(() => this.resize()).observe(host);
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { this.recolor(); this.rebuild(); });
        this.canvas.addEventListener('pointerdown', (e) => { this.down = { x: e.clientX, y: e.clientY }; });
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

    /** Read the ink and paper from the page's color tokens. */
    private recolor(): void {
        this.front.color = css('--pg-face');
        this.back.color = this.showBacks ? css('--pg-face-back') : css('--pg-face');
        this.ink.color = css('--pg-ink');
        this.softInk.color = css('--pg-rule');
        this.pickInk.color = css('--pg-pick');
        this.hoverInk.color = css('--pg-pick');
        this.pickFill.color = css('--pg-pick');
        this.hoverFill.color = css('--pg-pick');
    }

    private resize(): void {
        const { clientWidth: w, clientHeight: h } = this.host;
        if (w === 0 || h === 0) return;
        this.renderer.setSize(w, h, false);
        for (const m of [this.ink, this.softInk, this.pickInk, this.hoverInk]) m.resolution.set(w, h);
        this.perspective.aspect = w / h;
        this.perspective.updateProjectionMatrix();
        this.frameParallel();
        this.draw();
    }

    draw(): void {
        this.sun.position.copy(this.camera.position);
        this.renderer.render(this.scene, this.camera);
        this.drawTriad();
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
        this.rebuildOverlay();
        this.frameParallel();
        this.draw();
    }

    private lines(segments: readonly number[], material: LineMaterial): LineSegments2 {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(segments as number[]);
        return new LineSegments2(geometry, material);
    }

    /** A grid on z = 0 under the model, its spacing a power of ten that suits the model's size. */
    private rebuildGrid(): void {
        if (this.grid) {
            this.scene.remove(this.grid);
            this.grid.geometry.dispose();
        }
        const size = this.bounds.isEmpty() ? new Vector3(1, 1, 0) : this.bounds.getSize(new Vector3());
        const span = Math.max(size.x, size.y, this.reach / 2, 1e-6);
        const step = 10 ** Math.floor(Math.log10(span / 2));
        const cells = Math.min(200, Math.ceil((span * 2) / step / 2) * 2);
        const rule = css('--pg-rule');
        this.grid = new GridHelper(cells * step, cells, rule, rule);
        this.grid.rotation.x = Math.PI / 2; // GridHelper lies in XZ; the kernel's ground is XY
        const center = this.bounds.isEmpty() ? new Vector3() : this.bounds.getCenter(new Vector3());
        this.grid.position.set(Math.round(center.x / step) * step, Math.round(center.y / step) * step, 0);
        this.grid.renderOrder = -1;
        this.scene.add(this.grid);
        this.gridLabel.textContent = `grid ${+step.toPrecision(3)}`;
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

    /** The axis triad: X, Y and Z as the camera sees them. */
    private drawTriad(): void {
        const m = this.camera.matrixWorldInverse;
        for (const [axis, v] of [['x', new Vector3(1, 0, 0)], ['y', new Vector3(0, 1, 0)], ['z', new Vector3(0, 0, 1)]] as const) {
            const d = v.transformDirection(m);
            const line = this.triad.querySelector<SVGLineElement>(`line[data-axis="${axis}"]`);
            const label = this.triad.querySelector<SVGTextElement>(`text[data-axis="${axis}"]`);
            line?.setAttribute('x2', String(24 + d.x * 16));
            line?.setAttribute('y2', String(24 - d.y * 16));
            label?.setAttribute('x', String(24 + d.x * 21));
            label?.setAttribute('y', String(24 - d.y * 21 + 3));
        }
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
