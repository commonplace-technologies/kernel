/**
 * The testbed's view: what the worker sent (`MeshDrawing`, from
 * `tessellate`) drawn by the house's 3D View
 * (`vendor/design-system/view3d`). 3D View owns the camera, the house
 * navigation and its keys (arrows orbit, Shift and arrows pan, plus and
 * minus zoom, Shift+Z fits), the Technical display style, the grid, the
 * lettered world axes, the ground scale bar, hover, and the view's name in
 * the corner with its menu of views and the projection. This file turns a
 * drawing into 3D View's display list and turns a click into a ray the
 * worker answers with `query(model).pickEdge` / `pickFace`.
 */
import { PerspectiveCamera, Raycaster, Vector2 } from 'three';
import { LineSegments2, LineSegmentsGeometry } from 'three-stdlib';
import { EDGE_KINDS as VIEW_EDGE_KINDS, boundsOf, type Bounds, type DisplayBody, type DisplayHit, type DisplayList } from '../../../vendor/design-system/view3d/src/displayList';
import { View3D } from '../../../vendor/design-system/view3d/src/stage';
import { EDGE_KINDS, type MeshDrawing } from './protocol';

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

/** The worker's edge kinds, as 3D View's indices. */
const KIND = EDGE_KINDS.map((k) => VIEW_EDGE_KINDS.indexOf(k));

/** A body's id in the display list: its place in the run's `show` order, and its label. */
const bodyId = (index: number, m: MeshDrawing): string => `${index}:${m.label}`;

/** One shown mesh as a 3D View display body: the same triangles, the edges as segments, and the kernel's ids. */
function displayBody(m: MeshDrawing, index: number): DisplayBody {
    const vertices = m.positions.length / 3;
    const indices = new Uint32Array(vertices);
    for (let i = 0; i < vertices; i++) indices[i] = i;
    const faceOf = new Uint32Array(vertices / 3);
    for (let f = 0; f + 1 < m.faceStarts.length; f++) faceOf.fill(f, m.faceStarts[f] / 3, m.faceStarts[f + 1] / 3);
    let segments = 0;
    for (let e = 0; e + 1 < m.edgeStarts.length; e++) segments += Math.max(0, m.edgeStarts[e + 1] - m.edgeStarts[e] - 1);
    const positions = new Float32Array(segments * 6);
    const kinds = new Uint8Array(segments);
    const entity = new Uint32Array(segments);
    let s = 0;
    for (let e = 0; e + 1 < m.edgeStarts.length; e++) {
        for (let p = m.edgeStarts[e]; p + 1 < m.edgeStarts[e + 1]; p++, s++) {
            positions.set(m.edgePoints.subarray(p * 3, p * 3 + 6), s * 6);
            kinds[s] = KIND[m.edgeKinds[e]];
            entity[s] = e;
        }
    }
    return {
        id: bodyId(index, m),
        faces: { positions: m.positions, normals: m.normals, indices, entity: faceOf, faceIds: m.faceIds },
        edges: { positions, kinds, entity, edgeIds: m.edgeIds },
    };
}

export interface ViewOptions {
    /** The view's accessible name. */
    label: string;
    /** The element that describes the view's keys. */
    helpId: string;
    /** A click: a ray for the worker's pick, or null when it landed on nothing. */
    onPick(ray: PickRay | null): void;
    /** The projection may have changed, here or in the corner's menu. */
    onProjection(parallel: boolean): void;
}

export class View {
    private readonly stage: View3D;
    private meshes: readonly MeshDrawing[] = [];
    private shown: Bounds | null = null;
    /** Where the last press was, in CSS px from the canvas's corner: the click a pick answers. */
    private press = new Vector2();
    /** The corner the Inspector shows, as a small cross (3D View selects faces and edges only). */
    private corner: LineSegments2 | null = null;
    showSoft = false;

    private readonly opts: ViewOptions;

    constructor(host: HTMLElement, opts: ViewOptions) {
        this.opts = opts;
        this.stage = new View3D(host, {
            label: opts.label,
            onPick: (hit) => this.picked(hit),
            onCamera: (camera) => opts.onProjection(camera.projection === 'parallel'),
        });
        this.stage.canvas.setAttribute('aria-describedby', opts.helpId);
        this.stage.canvas.addEventListener('pointerdown', (event) => {
            const r = this.stage.canvas.getBoundingClientRect();
            this.press.set(event.clientX - r.left, event.clientY - r.top);
        }, { capture: true });
        opts.onProjection(this.isParallel);
    }

    /** The canvas, which takes the view's keys when focused. */
    get canvas(): HTMLCanvasElement {
        return this.stage.canvas;
    }

    /** Show a run's meshes. The camera stays where it is if the model is about where it was. */
    setMeshes(meshes: readonly MeshDrawing[]): void {
        this.meshes = meshes;
        this.setPicked(null);
        const list: DisplayList = meshes.map(displayBody);
        const before = this.shown;
        const after = boundsOf(list);
        this.shown = after;
        const reach = after ? Math.hypot(...after.max.map((v, i) => v - after.min[i])) : 0;
        const moved = !before || !after
            || Math.hypot(...before.min.map((v, i) => v - after.min[i])) + Math.hypot(...before.max.map((v, i) => v - after.max[i])) > 0.25 * Math.max(reach, 1e-9);
        this.stage.setDisplayList(list, { fit: moved });
    }

    fit(): void {
        this.stage.fit();
    }

    setView(name: ViewName): void {
        this.stage.setView(name === 'top' ? 'plan' : name);
    }

    get isParallel(): boolean {
        return this.stage.camera.projection === 'parallel';
    }

    setParallel(on: boolean): void {
        this.stage.setProjection(on ? 'parallel' : 'perspective');
    }

    setSoftVisible(on: boolean): void {
        this.showSoft = on;
        this.stage.setSoftVisible(on);
    }

    /** Highlight what the Inspector shows. */
    setPicked(entity: Entity | null): void {
        if (this.corner) {
            this.stage.content.remove(this.corner);
            this.corner.geometry.dispose();
            this.corner = null;
        }
        const m = entity ? this.meshes[entity.mesh] : undefined;
        if (!entity || !m || entity.kind === 'vertex') this.stage.setSelection(null);
        else this.stage.setSelection({ body: bodyId(entity.mesh, m), kind: entity.kind, id: entity.id, point: [0, 0, 0], distance: 0 });
        if (entity?.kind === 'vertex' && m) {
            const i = m.vertexIds.indexOf(entity.id);
            if (i >= 0) {
                const [x, y, z] = m.vertexPositions.subarray(i * 3, i * 3 + 3);
                const s = NEAR_PX * this.stage.worldPerPixel;
                const geometry = new LineSegmentsGeometry().setPositions([x - s, y, z, x + s, y, z, x, y - s, z, x, y + s, z, x, y, z - s, x, y, z + s]);
                this.corner = new LineSegments2(geometry, this.stage.lineMaterial({ pen: 'object' }));
                this.stage.content.add(this.corner);
            }
        }
        this.stage.requestDraw();
    }

    /** A click 3D View answered: hand the worker a ray through it, with the reach that makes about 6 px at any depth. */
    private picked(hit: DisplayHit | null): void {
        if (!hit) { this.opts.onPick(null); return; }
        const camera = this.stage.threeCamera;
        const { width, height } = this.stage.viewport;
        const ndc = new Vector2((this.press.x / width) * 2 - 1, -(this.press.y / height) * 2 + 1);
        const raycaster = new Raycaster();
        raycaster.setFromCamera(ndc, camera);
        const origin = this.stage.fromScene(raycaster.ray.origin.toArray()) as [number, number, number];
        const direction = this.stage.fromScene(raycaster.ray.direction.toArray()) as [number, number, number];
        this.opts.onPick(!(camera instanceof PerspectiveCamera)
            ? { origin, direction, gap: NEAR_PX * this.stage.worldPerPixel, gapPerDepth: 0 }
            : { origin, direction, gap: 0, gapPerDepth: (NEAR_PX * 2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(height, 1) });
    }
}
