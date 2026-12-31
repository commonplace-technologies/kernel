import { AmbientLight, BackSide, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, Float32BufferAttribute, Fog, FrontSide, GreaterDepth, Group, InstancedInterleavedBuffer, InterleavedBufferAttribute, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NoToneMapping, OrthographicCamera, PCFShadowMap, PerspectiveCamera, PlaneGeometry, Raycaster, SRGBColorSpace, Scene, SphereGeometry, Vector3, WebGLRenderer, type Camera, type Object3D } from 'three';
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib';
import { HAIRLINE_CSS_PX, PAPER_FACE_FLOOR, PAPER_FACE_KEY, TECHNICAL, objectStrokeCssPx, penMmToCssPx, type DisplayStyle } from '../../render/src/displayStyles';
import { RightPressArbiter, isSecondaryPress } from '../../navigation/src/rightPressArbiter';
import { getNavigationPreset, getPointingDevice, getWheelDirection, rightClickDuringGesture, type CameraAction } from '../../navigation/src/navigationPresets';
import { STREAM_GAP_MS, classifyWheel, createWheelStream, resolveWheelAction } from '../../navigation/src/wheelSource';
import { VIEW_KEY_ORBIT_DEG, VIEW_KEY_PAN_FRACTION, viewKeyCommand, type ViewKeyCommand } from '../../navigation/src/viewKeys';
import { EDGE_KINDS, boundingSphere, boundsOf, type DisplayEdges, type DisplayHit, type DisplayList } from './displayList';
import { CLICK_SLOP_PX, applyDrag, applyWheel, dragAction, retarget, type GestureOptions, type WheelScene } from './gestures';
import { EMPTY_DISTANCE_M, VIEW_PRESETS, basis, clipPlanes, distance, dot, fitInClearRegion, initialCamera, orbitBy, panBy, parallelHalfExtents, sub, toNdc, withProjection, worldPerPixel, zoomAt, type OrbitCamera, type ViewInsets, type Projection, type Ray, type Vec3, type ViewPresetName, type Viewport, } from './orbitCamera';
import { pickAt, pickFace } from './pick';
import { orbitAbout, reseatTarget, resolveOrbitPivot } from './pivotOrbit';
import { hazeRange, type HazeOptions } from './haze';
import { constrainToFloor, type GroundFloor } from './groundFloor';
import { TouchCamera, getTouchCameraModel, type Finger, type TouchCameraModel, type TouchCameraOptions } from './touch';
import { isEmbedded } from '../../web/src/embed';
import { GIZMO_RIGHT_PX, GIZMO_TOP_PX, type GizmoCorner } from './gizmo';
import { OrientationGizmoHud } from './orientationGizmoHud';
import { WorldFrame } from './worldFrame';
import { originCatch } from './originCatch';
import { ViewNameHud, viewNameLabel } from './viewName';
import { DEFAULT_PAPER_KEY, paperKeyDirection, type PaperKeyOffset } from './paperKey';
import { dashSegment, edgeStrokes, styledStrokes } from './styledEdges';
import { intersectionSearch, polylinesAsEdges, profileCandidates, type ProfileCandidates } from './derivedEdges';
import { PerVertexWidthLineGeometry, PerVertexWidthLineMaterial } from '../../render/src/perVertexWidthLine';
export { dashSegment, edgeStrokes } from './styledEdges';
import { createGroundGridMaterial, groundGridRaycast, setGroundGridUnits, updateGroundGridView, type GroundUnits } from './groundGrid';
export interface StageRenderer {
    readonly domElement: HTMLCanvasElement;
    setPixelRatio(ratio: number): void;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    render(scene: Scene, camera: Camera): void;
    dispose(): void;
}
export interface StageOptions extends GestureOptions {
    label?: string;
    keyboard?: boolean;
    originCatch?: boolean;
    viewName?: boolean;
    paperKey?: PaperKeyOffset;
    onPick?(hit: DisplayHit | null): void;
    onHover?(hit: DisplayHit | null): void;
    onCamera?(camera: OrbitCamera): void;
    onGrab?(): void;
    selectionCenter?(): Vec3 | null;
    onResize?(width: number, height: number): void;
    spin?: number;
    ground?: boolean;
    scene?: Scene;
    up?: 'z' | 'y';
    onDraw?(renderer: StageRenderer, camera: PerspectiveCamera | OrthographicCamera): void;
    gizmo?: boolean | GizmoCorner;
    renderer?: StageRenderer;
    wheel?: 'always' | 'after-press';
    scrollZooms?: boolean;
    touchCamera?: TouchCameraModel;
    oneFinger?: 'orbit' | 'none';
    metersPerUnit?: number;
    units?: GroundUnits;
    projection?: Projection;
    hiddenEdges?: boolean;
    profileEdges?: boolean;
    intersectionEdges?: boolean;
}
export interface SunLight {
    readonly azimuth: number;
    readonly elevation: number;
    readonly floor?: number;
    readonly key?: number;
    readonly shadows?: boolean;
    readonly mapSize?: number;
}
const DAY_FLOOR = 0.69;
const DAY_KEY = 0.54;
const PEN = TECHNICAL.pen ?? { hair: 0.18, object: 0.35, frame: 0.7 };
const T = TECHNICAL.tokens;
const HIDDEN_DASH = [0.3, 0.4];
const HIDDEN_OPACITY = 0.45;
function lifted(material: LineMaterial, lift: {
    value: number;
}, key: string): LineMaterial {
    material.onBeforeCompile = (shader) => {
        shader.uniforms.lift = lift;
        shader.vertexShader = shader.vertexShader
            .replace('void main() {', 'uniform float lift;\nvoid main() {')
            .replace('vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );', `vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );
            if ( lift > 0.0 ) {
                if ( projectionMatrix[ 2 ][ 3 ] == - 1.0 ) {
                    start.xyz *= max( 0.05, 1.0 - lift / length( start.xyz ) );
                    end.xyz *= max( 0.05, 1.0 - lift / length( end.xyz ) );
                } else {
                    start.z += lift;
                    end.z += lift;
                }
            }`);
    };
    material.customProgramCacheKey = () => `view3d-lifted-${key}`;
    return material;
}
function profiled(material: LineMaterial, key: string): LineMaterial {
    const before = material.onBeforeCompile.bind(material);
    material.onBeforeCompile = (shader, renderer) => {
        before(shader, renderer);
        shader.vertexShader = shader.vertexShader
            .replace('void main() {', 'attribute vec3 instanceNormal0;\nattribute vec3 instanceNormal1;\nvoid main() {')
            .replace('vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );', `vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );
            {
                vec3 toEye = projectionMatrix[ 2 ][ 3 ] == - 1.0
                    ? - 0.5 * ( start.xyz + ( modelViewMatrix * vec4( instanceEnd, 1.0 ) ).xyz )
                    : vec3( 0.0, 0.0, 1.0 );
                float s0 = dot( normalMatrix * instanceNormal0, toEye );
                float s1 = dot( normalMatrix * instanceNormal1, toEye );
                if ( ( s0 > 0.0 ) == ( s1 > 0.0 ) ) { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); return; }
            }`);
    };
    material.customProgramCacheKey = () => `view3d-profile-${key}`;
    return material;
}
const CROSS_SLICE_MS = 8;
const CROSS_LIFT = 5e-4;
const BACK_FACE_SHADE = 0.9;
const DOUBLE_MS = 400;
const DOUBLE_PX = 6;
const MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(`${navigator.platform} ${navigator.userAgent}`);
function token(probe: HTMLElement, name: string): {
    color: Color;
    alpha: number;
} {
    probe.style.color = `var(${name})`;
    const text = getComputedStyle(probe).color;
    const n = (text.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
    if (text.startsWith('color('))
        return { color: new Color().setRGB(n[0], n[1], n[2], 'srgb'), alpha: n[3] ?? 1 };
    return { color: new Color().setRGB((n[0] ?? 128) / 255, (n[1] ?? 128) / 255, (n[2] ?? 128) / 255, 'srgb'), alpha: n[3] ?? 1 };
}
export function hiddenStrokes(positions: Float32Array, kinds: Uint8Array, dash: number): number[] {
    const out: number[] = [];
    const pattern = HIDDEN_DASH.map((f) => f * dash);
    for (let s = 0; s < kinds.length; s++) {
        const kind = EDGE_KINDS[kinds[s]] ?? 'hard';
        if (kind === 'soft' || kind === 'wire')
            continue;
        const a: Vec3 = [positions[s * 6], positions[s * 6 + 1], positions[s * 6 + 2]];
        const b: Vec3 = [positions[s * 6 + 3], positions[s * 6 + 4], positions[s * 6 + 5]];
        dashSegment(a, b, pattern, out);
    }
    return out;
}
function disposeChildren(group: Group): void {
    for (const child of [...group.children]) {
        group.remove(child);
        (child as Object3D & {
            geometry?: BufferGeometry;
        }).geometry?.dispose();
    }
}
export class View3D {
    readonly canvas: HTMLCanvasElement;
    private readonly host: HTMLElement;
    private readonly opts: StageOptions;
    readonly renderer: StageRenderer;
    readonly scene: Scene;
    readonly house = new Group();
    private readonly paperFloor = new AmbientLight(0xffffff, Math.PI * PAPER_FACE_FLOOR);
    private three: PerspectiveCamera | OrthographicCamera;
    private readonly perspective = new PerspectiveCamera();
    private readonly parallel = new OrthographicCamera();
    private readonly sun = new DirectionalLight(0xffffff, Math.PI * PAPER_FACE_KEY);
    private readonly daylight = new DirectionalLight(0xffffff, Math.PI * DAY_KEY);
    private daySun: SunLight | null = null;
    private paperKey: PaperKeyOffset = DEFAULT_PAPER_KEY;
    private readonly model = new Group();
    private readonly overlay = new Group();
    private readonly ground = new Group();
    private readonly groundMaterial = createGroundGridMaterial();
    private groundMesh: Mesh | null = null;
    private pixelRatio = 1;
    private settleTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly probe: HTMLSpanElement;
    private readonly front = new MeshLambertMaterial({ side: FrontSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly back = new MeshLambertMaterial({ side: BackSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly frontColored = new MeshLambertMaterial({ side: FrontSide, vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private readonly lift = { value: 0 };
    private readonly ink = lifted(new LineMaterial({ linewidth: penMmToCssPx(PEN.object) }), this.lift, 'ink');
    private readonly softInk = lifted(new LineMaterial({ linewidth: penMmToCssPx(PEN.hair) }), this.lift, 'soft');
    private readonly emphasisInk = lifted(new PerVertexWidthLineMaterial({ linewidth: penMmToCssPx(PEN.object) }), this.lift, 'emphasis');
    private readonly entityInks = T.categorical.map((_, i) => lifted(new LineMaterial({ linewidth: HAIRLINE_CSS_PX }), this.lift, `entity-${i}`));
    private readonly profileInk = profiled(lifted(new LineMaterial({ linewidth: penMmToCssPx(PEN.object) }), this.lift, 'profile'), 'ink');
    private readonly profileEntityInks = T.categorical.map((_, i) => profiled(lifted(new LineMaterial({ linewidth: HAIRLINE_CSS_PX }), this.lift, `profile-entity-${i}`), `entity-${i}`));
    private readonly crossLift = { value: 0 };
    private readonly crossInk = lifted(new LineMaterial({ linewidth: penMmToCssPx(PEN.object) }), this.crossLift, 'cross');
    private readonly crossEmphasisInk = lifted(new PerVertexWidthLineMaterial({ linewidth: penMmToCssPx(PEN.object) }), this.crossLift, 'cross-emphasis');
    private derived: {
        list: DisplayList;
        profiles: (ProfileCandidates | null)[];
        intersections: ReturnType<typeof polylinesAsEdges> | null;
    } | null = null;
    private crossTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly flatFaces = new MeshBasicMaterial({ side: DoubleSide, vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    private style: DisplayStyle | null = null;
    private listLift = 0;
    private readonly hiddenInk = (() => {
        const m = lifted(new LineMaterial({ linewidth: penMmToCssPx(PEN.hair), transparent: true, opacity: HIDDEN_OPACITY, depthWrite: false }), this.lift, 'hidden');
        m.depthFunc = GreaterDepth;
        return m;
    })();
    private readonly worldFrame: WorldFrame;
    private contextAxes: WorldFrame | null = null;
    private readonly contextGroup = new Group();
    private localFrame: LocalFrame | null = null;
    private insets: ViewInsets = { top: 0, right: 0, bottom: 0, left: 0 };
    private gizmo: OrientationGizmoHud | null = null;
    private viewName: ViewNameHud | null = null;
    private readonly selectInk = new LineMaterial({ linewidth: 3 });
    private readonly appInks: LineMaterial[] = [];
    private readonly selectFill = new MeshBasicMaterial({
        side: DoubleSide, transparent: true, opacity: 0.18, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    private readonly cleanup: (() => void)[] = [];
    private list: DisplayList = [];
    private hasModel = false;
    private readonly wheelScene: WheelScene = { near: 0, bounds: null, parkedCredit: 0 };
    private readonly raycaster = new Raycaster();
    private readonly pivotMark = new Group();
    private pivot: Vec3 | null = null;
    private cam: OrbitCamera;
    private floor: GroundFloor | null = null;
    private haze: HazeOptions | null = null;
    private center: Vec3 = [0, 0, 0];
    private radius = 1;
    private softLines: LineSegments2[] = [];
    private showSoft = false;
    private selected: DisplayHit | null = null;
    private hovered: DisplayHit | null = null;
    private frame = 0;
    private hoverFrame = 0;
    private spinFrame = 0;
    private spinAt = 0;
    private spinRate = 0;
    private spinOn = false;
    readonly content = new Group();
    constructor(host: HTMLElement, opts: StageOptions = {}) {
        this.host = host;
        this.opts = { mac: MAC, ...opts };
        if (opts.paperKey)
            this.paperKey = opts.paperKey;
        this.worldFrame = new WorldFrame(opts.metersPerUnit ?? 1, opts.units ?? 'metric', () => this.requestDraw());
        if (opts.renderer)
            this.renderer = opts.renderer;
        else {
            const gl = new WebGLRenderer({ antialias: true, alpha: true });
            gl.toneMapping = NoToneMapping;
            this.renderer = gl;
        }
        this.pixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        this.renderer.setPixelRatio(this.pixelRatio);
        this.canvas = this.renderer.domElement;
        this.canvas.style.display = 'block';
        this.canvas.style.width = '100%';
        this.canvas.style.height = '100%';
        this.canvas.style.touchAction = this.oneFinger() === 'orbit' ? 'none' : 'pan-y';
        this.canvas.tabIndex = 0;
        this.canvas.setAttribute('role', 'application');
        this.canvas.setAttribute('aria-roledescription', '3D view');
        this.canvas.setAttribute('aria-label', opts.label ?? '3D view');
        host.prepend(this.canvas);
        if (opts.originCatch !== false) {
            this.originMark = makeOriginMark();
            host.append(this.originMark);
        }
        this.probe = document.createElement('span');
        this.probe.hidden = true;
        host.append(this.probe);
        this.scene = opts.scene ?? new Scene();
        this.three = this.perspective;
        this.house.name = 'view3d';
        if (opts.up === 'y')
            this.house.rotation.x = -Math.PI / 2;
        this.house.add(this.paperFloor, this.sun, this.ground, this.model, this.overlay, this.worldFrame.group, this.contextGroup, this.pivotMark);
        this.contextGroup.matrixAutoUpdate = false;
        this.pivotMark.visible = false;
        this.pivotMark.renderOrder = PIVOT_RENDER_ORDER;
        for (const [px, opacity, segments] of [[PIVOT_DOT_PX, 0.95, 16], [PIVOT_HALO_PX, 0.25, 24]] as const) {
            const mark = new Mesh(new SphereGeometry(1, segments, Math.round(segments * 0.75)), new MeshBasicMaterial({ transparent: true, opacity, depthTest: false, depthWrite: false, toneMapped: false }));
            mark.scale.setScalar(px);
            mark.renderOrder = PIVOT_RENDER_ORDER - (px === PIVOT_HALO_PX ? 1 : 0);
            this.pivotMark.add(mark);
        }
        this.worldFrame.group.visible = opts.ground !== false;
        this.scene.add(this.house, this.content);
        this.cam = this.framed(initialCamera(this.center, this.radius, this.aspect, undefined, opts.projection ?? 'parallel'));
        if (opts.gizmo !== true && opts.gizmo !== false && opts.viewName !== false) {
            if (getComputedStyle(host).position === 'static')
                host.style.position = 'relative';
            this.viewName = new ViewNameHud(host, {
                label: () => viewNameLabel(this.cam),
                turnTo: (name) => this.grab(this.presetCamera(name)),
                projection: () => this.cam.projection,
                toggleProjection: () => this.grab(withProjection(this.cam, this.cam.projection === 'parallel' ? 'perspective' : 'parallel')),
            }, { top: GIZMO_TOP_PX, inset: GIZMO_RIGHT_PX, side: opts.gizmo === 'top-left' ? 'left' : 'right' });
        }
        else if (opts.gizmo === true) {
            const side = 'right';
            if (getComputedStyle(host).position === 'static')
                host.style.position = 'relative';
            this.gizmo = new OrientationGizmoHud(host, {
                quaternion: () => this.house.quaternion.clone().invert().multiply(this.three.quaternion),
                position: () => new Vector3(...this.cam.eye),
                target: () => new Vector3(...this.cam.target),
                ccsToWcs: () => {
                    const f = this.localFrame;
                    return f
                        ? new Matrix4().makeBasis(new Vector3(...f.x), new Vector3(...f.y), new Vector3(...f.z)).setPosition(...f.origin)
                        : new Matrix4();
                },
                moveCamera: (p) => this.grab({ ...this.cam, eye: [p.x, p.y, p.z] }),
                requestView: (name) => this.grab(this.presetCamera(name)),
                toggleProjection: () => this.grab(withProjection(this.cam, this.cam.projection === 'parallel' ? 'perspective' : 'parallel')),
                perspective: () => this.cam.projection === 'perspective',
            }, { top: `${GIZMO_TOP_PX}px`, side, inset: `${GIZMO_RIGHT_PX}px`, stopViewEvents: true });
            this.gizmo.root.classList.add('view3d-gizmo');
            for (const b of this.gizmo.root.querySelectorAll<HTMLButtonElement>('[data-orientation-gizmo-button]')) {
                Object.assign(b.style, { width: '24px', height: '24px', display: 'grid', placeItems: 'center', padding: '0', border: '0', background: 'transparent', color: 'var(--black)', cursor: 'pointer' });
                b.querySelector('svg')?.setAttribute('width', '12');
                b.querySelector('svg')?.setAttribute('height', '12');
            }
            this.gizmo.root.style.zIndex = '1';
        }
        this.recolor();
        this.listen();
        this.resize();
        this.spinRate = opts.spin ?? 0;
        this.spinning = this.spinRate > 0;
    }
    setDisplayList(list: DisplayList, opts: {
        fit?: boolean;
    } = {}): void {
        const first = this.list.length === 0;
        this.list = list;
        this.listLift = Math.max(0, ...list.map((b) => b.edgeLift ?? 0));
        this.selected = null;
        this.hovered = null;
        const sphere = boundingSphere(boundsOf(list));
        this.center = sphere.center;
        this.radius = sphere.radius;
        this.liftEdges();
        this.hasModel = list.length > 0;
        this.rebuild();
        if (opts.fit ?? first)
            this.fit();
        else
            this.requestDraw();
    }
    setBounds(center: Vec3, radius: number, opts: {
        fit?: boolean;
    } = {}): void {
        const r = Math.max(radius, 1e-6);
        const regrid = Math.abs(Math.log10(r) - Math.log10(this.radius)) > 0.3 || Math.hypot(center[0] - this.center[0], center[1] - this.center[1]) > this.radius;
        this.center = center;
        this.radius = r;
        this.hasModel = true;
        this.worldFrame.setReach(r);
        if (regrid)
            this.rebuildGround();
        if (opts.fit)
            this.fit();
        else
            this.requestDraw();
    }
    get bounds(): {
        center: Vec3;
        radius: number;
    } {
        return { center: this.center, radius: this.radius };
    }
    get displayList(): DisplayList {
        return this.list;
    }
    setSoftVisible(on: boolean): void {
        this.showSoft = on;
        for (const lines of this.softLines)
            lines.visible = on;
        this.requestDraw();
    }
    setSelection(hit: DisplayHit | null): void {
        this.selected = hit;
        this.rebuildOverlay();
        this.requestDraw();
    }
    recolor(): void {
        const css = (name: string): Color => token(this.probe, name).color;
        const paper = css(T.paper);
        this.front.color = paper;
        this.back.color = paper.clone().multiplyScalar(BACK_FACE_SHADE);
        this.ink.color = css(T.ink);
        this.softInk.color = css(T.ink);
        this.hiddenInk.color = css(T.ink);
        this.emphasisInk.color = css(T.ink);
        this.entityInks.forEach((m, i) => { m.color = css(T.categorical[i]); });
        this.profileInk.color = css(T.ink);
        this.crossInk.color = css(T.ink);
        this.crossEmphasisInk.color = css(T.ink);
        this.profileEntityInks.forEach((m, i) => { m.color = css(T.categorical[i]); });
        this.worldFrame.recolor(T.axes.map(css), css(T.ink), paper);
        this.contextAxes?.recolor(T.axes.map(css), css(T.ink), paper);
        this.selectInk.color = css(T.selection);
        this.selectFill.color = css(T.selection);
        for (const m of this.pivotMark.children)
            ((m as Mesh).material as MeshBasicMaterial).color = css(T.selection);
        if (this.list.some((b) => b.faces?.colors || b.faces?.rgb) || this.style?.faces === 'authored')
            this.rebuild();
        else
            this.rebuildGround();
        this.requestDraw();
    }
    get camera(): OrbitCamera {
        return this.cam;
    }
    set camera(next: OrbitCamera) {
        this.cam = next;
        this.requestDraw();
        this.opts.onCamera?.(next);
    }
    setFloor(floor: GroundFloor | null): void {
        this.floor = floor;
    }
    setHaze(haze: HazeOptions | null): void {
        this.haze = haze;
        if (!haze) {
            if (this.scene.fog instanceof Fog)
                this.scene.fog = null;
        }
        else if (this.scene.fog instanceof Fog) {
            this.scene.fog.color = new Color(haze.color);
        }
        else {
            this.scene.fog = new Fog(new Color(haze.color), 1, 2);
        }
        for (const m of this.appInks) {
            m.fog = !!haze;
            m.needsUpdate = true;
        }
        this.requestDraw();
    }
    private floorNear(): number {
        const h = this.floor?.heightAt?.(this.cam.eye[0], this.cam.eye[1]);
        if (h === null || h === undefined)
            return Infinity;
        return Math.max(0.1, (this.cam.eye[2] - h) / 2);
    }
    command(command: ViewKeyCommand): boolean {
        if (command === 'fit') {
            this.fit();
            this.opts.onGrab?.();
            return true;
        }
        const { width, height } = this.viewport;
        if (!(width > 0 && height > 0))
            return false;
        const flat = this.opts.flatView ?? false;
        const px = (VIEW_KEY_ORBIT_DEG / 360) * height;
        const sx = VIEW_KEY_PAN_FRACTION * width;
        const sy = VIEW_KEY_PAN_FRACTION * height;
        const cam = this.cam;
        switch (flat ? command.replace('orbit-', 'pan-') : command) {
            case 'orbit-left':
                this.grab(orbitBy(cam, -px, 0, height));
                return true;
            case 'orbit-right':
                this.grab(orbitBy(cam, px, 0, height));
                return true;
            case 'orbit-up':
                this.grab(orbitBy(cam, 0, -px, height));
                return true;
            case 'orbit-down':
                this.grab(orbitBy(cam, 0, px, height));
                return true;
            case 'pan-left':
                this.grab(panBy(cam, sx, 0, height));
                return true;
            case 'pan-right':
                this.grab(panBy(cam, -sx, 0, height));
                return true;
            case 'pan-up':
                this.grab(panBy(cam, 0, sy, height));
                return true;
            case 'pan-down':
                this.grab(panBy(cam, 0, -sy, height));
                return true;
            case 'zoom-in':
                this.grab(zoomAt(cam, [0, 0], 1, this.aspect));
                return true;
            case 'zoom-out':
                this.grab(zoomAt(cam, [0, 0], -1, this.aspect));
                return true;
            default: return false;
        }
    }
    private originMark: HTMLElement | null = null;
    private grab(next: OrbitCamera, fallbacks?: () => OrbitCamera[]): void {
        if (this.spinOn)
            this.spinning = false;
        if (this.floor)
            next = constrainToFloor(this.cam, next, this.floor, fallbacks ? fallbacks() : []);
        this.camera = next;
        this.opts.onGrab?.();
    }
    get spinning(): boolean {
        return this.spinOn;
    }
    set spinning(on: boolean) {
        if (on && this.spinRate <= 0)
            this.spinRate = 2;
        this.spinOn = on;
        if (typeof cancelAnimationFrame !== 'undefined')
            cancelAnimationFrame(this.spinFrame);
        this.spinFrame = 0;
        if (!on || typeof requestAnimationFrame === 'undefined')
            return;
        this.spinAt = 0;
        const step = (now: number): void => {
            if (!this.spinOn)
                return;
            const dt = this.spinAt ? Math.min(now - this.spinAt, 100) : 0;
            this.spinAt = now;
            const h = this.viewport.height;
            if (dt > 0)
                this.camera = orbitBy(this.cam, -h * (this.spinRate / 60000) * dt, 0, h);
            this.spinFrame = requestAnimationFrame(step);
        };
        this.spinFrame = requestAnimationFrame(step);
    }
    get worldPerPixel(): number {
        return worldPerPixel(this.cam, this.viewport.height);
    }
    fit(): void {
        this.camera = this.framed(this.cam);
    }
    setView(name: ViewPresetName): void {
        this.camera = this.presetCamera(name);
    }
    setInset(right: number): void {
        this.setInsets({ ...this.insets, right: Math.max(0, right) });
    }
    setInsets(insets: Partial<ViewInsets>): void {
        const clean = (n: number | undefined) => Math.max(0, Number.isFinite(n) ? (n as number) : 0);
        this.insets = { top: clean(insets.top), right: clean(insets.right), bottom: clean(insets.bottom), left: clean(insets.left) };
    }
    private framed(cam: OrbitCamera, from?: Vec3): OrbitCamera {
        const metersPerUnit = this.opts.metersPerUnit ?? 1;
        return this.hasModel
            ? fitInClearRegion(cam, this.center, this.radius, this.viewport, this.insets, { from })
            : fitInClearRegion(cam, [0, 0, 0], null, this.viewport, this.insets, { from, emptyDistance: EMPTY_DISTANCE_M / metersPerUnit });
    }
    private presetCamera(name: ViewPresetName): OrbitCamera {
        const preset = VIEW_PRESETS[name];
        const f = this.localFrame;
        const from = f ? dirOutOf(f, preset.from) : preset.from;
        const up = f ? dirOutOf(f, preset.up) : preset.up;
        const turned = withProjection({ ...this.cam, poleUp: up }, name === 'iso' ? this.cam.projection : 'parallel');
        return this.framed(turned, from);
    }
    setContextFrame(frame: LocalFrame | null): void {
        this.localFrame = frame;
        if (frame && !this.contextAxes) {
            this.contextAxes = new WorldFrame(this.opts.metersPerUnit ?? 1, this.opts.units ?? 'metric', () => this.requestDraw());
            this.contextAxes.setParts({ scaleBar: false });
            this.contextAxes.setResolution(this.viewport.width, this.viewport.height);
            this.contextGroup.add(this.contextAxes.group);
            this.recolor();
        }
        if (frame) {
            const [o, x, y, z] = [frame.origin, frame.x, frame.y, frame.z];
            this.contextGroup.matrix.set(x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1);
            this.contextGroup.matrixWorldNeedsUpdate = true;
            this.contextAxes!.setReach(this.radius);
        }
        this.contextGroup.visible = frame !== null;
        const recede = frame ? CONTEXT_RECEDE_OPACITY : 1;
        this.worldFrame.setOpacity(recede);
        this.groundMaterial.uniforms.uOpacity.value = recede;
        this.requestDraw();
    }
    setProjection(projection: Projection): void {
        this.camera = withProjection(this.cam, projection);
    }
    private pixelAt(p: Vec3): number {
        const c = this.cam;
        if (c.projection === 'parallel')
            return worldPerPixel(c, this.viewport.height);
        const depth = Math.max(dot(sub(p, c.eye), basis(c).forward), 1e-9);
        return this.viewport.height > 0 ? (2 * depth * Math.tan((c.fov * Math.PI) / 360)) / this.viewport.height : 1;
    }
    private beginOrbit(x: number, y: number, alt: boolean): void {
        const pivot = resolveOrbitPivot(this.cam, toNdc(x, y, this.viewport), this.aspect, {
            selectionCenter: this.opts.selectionCenter?.() ?? null,
            ignoreSelection: alt,
            hit: (ray) => this.firstSurface(ray),
            extentsCenter: this.hasModel ? this.center : null,
        });
        this.pivot = pivot;
        this.camera = reseatTarget(this.cam, pivot);
        this.pivotMark.visible = true;
        this.requestDraw();
    }
    private endOrbit(): void {
        if (!this.pivot)
            return;
        this.pivot = null;
        this.pivotMark.visible = false;
        this.requestDraw();
    }
    private zoomScene(): WheelScene {
        const w = this.wheelScene;
        const d = distance(this.cam);
        w.near = Math.min(clipPlanes(this.radius).near, d / 100);
        w.bounds = this.hasModel ? { center: this.center, radius: this.radius } : null;
        w.hit = (ray) => this.firstSurface(ray);
        return w;
    }
    private firstSurface(ray: Ray): number | null {
        const listHit = pickFace(this.list, ray)?.distance ?? null;
        let contentHit: number | null = null;
        const surfaces = this.contentSurfaces();
        if (surfaces.length) {
            this.raycaster.set(new Vector3(...this.toScene(ray.origin)), new Vector3(...this.toScene(ray.direction)));
            const hit = this.raycaster.intersectObjects(surfaces, false)[0];
            if (hit)
                contentHit = hit.distance;
        }
        if (listHit === null)
            return contentHit;
        return contentHit === null ? listHit : Math.min(listHit, contentHit);
    }
    private contentSurfaces(): Mesh[] {
        const out: Mesh[] = [];
        const roots = this.opts.scene ? this.scene.children.filter((o) => o !== this.house) : [this.content];
        for (const root of roots) {
            root.traverseVisible((o) => {
                if (!(o instanceof Mesh) || isLine(o) || !shown(o))
                    return;
                out.push(o);
            });
        }
        return out;
    }
    pick(x: number, y: number): DisplayHit | null {
        return pickAt(this.list, this.cam, this.viewport, x, y, { showSoft: this.showSoft });
    }
    toScene(v: Vec3): Vec3 {
        return this.opts.up === 'y' ? [v[0], v[2], -v[1]] : [v[0], v[1], v[2]];
    }
    fromScene(v: Vec3): Vec3 {
        return this.opts.up === 'y' ? [v[0], -v[2], v[1]] : [v[0], v[1], v[2]];
    }
    get threeCamera(): PerspectiveCamera | OrthographicCamera {
        return this.three;
    }
    setFrame(parts: {
        grid?: boolean;
        axes?: boolean;
        scaleBar?: boolean;
    }): void {
        if (parts.grid !== undefined)
            this.ground.visible = parts.grid;
        this.worldFrame.setParts(parts);
        this.requestDraw();
    }
    setDisplayStyle(style: DisplayStyle | null): void {
        this.style = style;
        const object = style ? objectStrokeCssPx(style) : penMmToCssPx(PEN.object);
        const hair = style ? (style.pen ? penMmToCssPx(style.pen.hair) : HAIRLINE_CSS_PX) : penMmToCssPx(PEN.hair);
        this.ink.linewidth = object;
        this.emphasisInk.linewidth = object;
        this.profileInk.linewidth = object;
        this.crossInk.linewidth = object;
        this.crossEmphasisInk.linewidth = object;
        this.softInk.linewidth = hair;
        this.hiddenInk.linewidth = hair;
        this.setFrame({ grid: style?.grid ?? true, axes: style?.axes ?? true, scaleBar: style ? style.grid && style.scaleBar : true });
        this.liftEdges();
        this.rebuild();
        this.requestDraw();
    }
    private liftEdges(): void {
        const wobble = this.style?.wobble;
        this.lift.value = Math.max(this.listLift, wobble ? wobble.roughness / (this.opts.metersPerUnit ?? 1) : 0);
        this.crossLift.value = this.lift.value + this.radius * CROSS_LIFT;
    }
    get displayStyle(): DisplayStyle | null {
        return this.style;
    }
    setPaperLight(on: boolean): void {
        this.paperFloor.visible = on;
        this.sun.visible = on;
        this.requestDraw();
    }
    setPaperKey(offset: PaperKeyOffset): void {
        this.paperKey = offset;
        this.requestDraw();
    }
    get paperKeyOffset(): PaperKeyOffset {
        return this.paperKey;
    }
    setSun(sun: SunLight | null): void {
        this.daySun = sun;
        if (!sun) {
            this.house.remove(this.daylight, this.daylight.target);
            this.daylight.visible = false;
            this.daylight.castShadow = false;
            this.paperFloor.intensity = Math.PI * PAPER_FACE_FLOOR;
            this.sun.visible = this.paperFloor.visible;
            this.requestDraw();
            return;
        }
        const shadows = sun.shadows !== false;
        if (!this.daylight.parent)
            this.house.add(this.daylight, this.daylight.target);
        this.sun.visible = false;
        this.paperFloor.visible = true;
        this.paperFloor.intensity = Math.PI * (sun.floor ?? DAY_FLOOR);
        this.daylight.intensity = Math.PI * (sun.key ?? DAY_KEY);
        this.daylight.visible = sun.elevation > 0;
        this.daylight.castShadow = shadows;
        if (shadows) {
            const size = sun.mapSize ?? 4096;
            if (this.daylight.shadow.mapSize.x !== size) {
                this.daylight.shadow.mapSize.set(size, size);
                this.daylight.shadow.map?.dispose();
                this.daylight.shadow.map = null;
            }
            const map = (this.renderer as Partial<WebGLRenderer>).shadowMap;
            if (map && !map.enabled) {
                map.enabled = true;
                if (!this.opts.renderer)
                    map.type = PCFShadowMap;
                map.needsUpdate = true;
            }
            for (const mesh of this.model.children) {
                mesh.castShadow = true;
                mesh.receiveShadow = true;
            }
        }
        this.requestDraw();
    }
    get daylightSun(): SunLight | null {
        return this.daySun;
    }
    private placeDaylight(): void {
        const sun = this.daySun;
        if (!sun || !this.daylight.visible)
            return;
        const az = sun.azimuth * Math.PI / 180, el = sun.elevation * Math.PI / 180;
        const dir: Vec3 = [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
        const t = this.cam.target;
        const reach = 2.5 * this.radius;
        this.daylight.target.position.set(...t);
        this.daylight.position.set(t[0] + dir[0] * reach, t[1] + dir[1] * reach, t[2] + dir[2] * reach);
        const { width, height } = this.viewport;
        const half = Math.min(Math.max(this.worldPerPixel * Math.max(width, height) / 2 * 1.25, this.radius * 0.05), this.radius * 1.2);
        const c = this.daylight.shadow.camera;
        if (Math.abs(c.right - half) > half * 0.01 || c.far !== reach + 2 * this.radius) {
            Object.assign(c, { left: -half, right: half, top: half, bottom: -half, near: reach * 0.02, far: reach + 2 * this.radius });
            c.updateProjectionMatrix();
        }
        this.daylight.shadow.normalBias = this.radius * 3e-4;
        this.daylight.shadow.bias = -0.0004;
    }
    dispose(): void {
        cancelAnimationFrame(this.frame);
        cancelAnimationFrame(this.hoverFrame);
        this.spinOn = false;
        cancelAnimationFrame(this.spinFrame);
        for (const off of this.cleanup)
            off();
        clearTimeout(this.settleTimer);
        clearTimeout(this.crossTimer);
        for (const group of [this.model, this.overlay, this.ground])
            disposeChildren(group);
        this.groundMaterial.dispose();
        for (const m of [this.front, this.frontColored, this.back, this.ink, this.softInk, this.hiddenInk, this.emphasisInk, ...this.entityInks, this.profileInk, ...this.profileEntityInks, this.crossInk, this.crossEmphasisInk, this.flatFaces, this.selectInk, this.selectFill, ...this.appInks])
            m.dispose();
        this.worldFrame.dispose();
        this.daylight.shadow.map?.dispose();
        this.contextAxes?.dispose();
        this.gizmo?.dispose();
        this.viewName?.dispose();
        this.scene.remove(this.house, this.content);
        this.renderer.dispose();
        this.canvas.remove();
        this.probe.remove();
    }
    get viewport(): Viewport {
        return { width: Math.max(this.host.clientWidth, 1), height: Math.max(this.host.clientHeight, 1) };
    }
    private get aspect(): number {
        const v = this.viewport;
        return v.width / v.height;
    }
    private resize(): void {
        const { width, height } = this.viewport;
        this.renderer.setSize(width, height, false);
        for (const m of [this.ink, this.softInk, this.hiddenInk, this.emphasisInk, ...this.entityInks, this.profileInk, ...this.profileEntityInks, this.crossInk, this.crossEmphasisInk, this.selectInk, ...this.appInks])
            m.resolution.set(width, height);
        this.worldFrame.setResolution(width, height);
        this.contextAxes?.setResolution(width, height);
        this.opts.onResize?.(width, height);
        this.requestDraw();
    }
    lineMaterial(opts: {
        color?: Color | string | number;
        pen?: keyof typeof PEN | number;
        lift?: number;
        opacity?: number;
    } = {}): LineMaterial {
        const pen = typeof opts.pen === 'number' ? opts.pen : PEN[opts.pen ?? 'object'] ?? PEN.object;
        const translucent = opts.opacity !== undefined && opts.opacity < 1;
        const m = new LineMaterial({ linewidth: penMmToCssPx(pen), transparent: translucent, opacity: opts.opacity ?? 1 });
        if (opts.color !== undefined)
            m.color = new Color(opts.color);
        const lift = { value: opts.lift ?? 0 };
        if (lift.value > 0)
            lifted(m, lift, `app-${this.appInks.length}`);
        const { width, height } = this.viewport;
        m.resolution.set(width, height);
        m.fog = !!this.haze;
        this.appInks.push(m);
        return m;
    }
    requestDraw(): void {
        if (this.frame || typeof requestAnimationFrame === 'undefined')
            return;
        this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
    }
    draw(): void {
        const three = this.syncCamera();
        this.sun.position.set(...paperKeyDirection(this.cam.eye, this.cam.target, this.cam.poleUp, this.paperKey));
        this.placeDaylight();
        if (this.groundMesh && this.ground.visible) {
            this.groundMaterial.uniforms.uHideAxes.value = this.worldFrame.group.visible && this.worldFrame.showsAxes ? 1 : 0;
            updateGroundGridView(this.groundMaterial, this.cam, this.aspect, three.far, this.pixelRatio);
        }
        if (this.worldFrame.group.visible) {
            const settleIn = this.worldFrame.update(three, this.viewport, performance.now());
            if (this.localFrame && this.contextAxes)
                this.contextAxes.update(three, this.viewport);
            if (settleIn !== null) {
                clearTimeout(this.settleTimer);
                this.settleTimer = setTimeout(() => this.requestDraw(), settleIn);
            }
        }
        this.gizmo?.update();
        this.viewName?.update();
        if (this.originMark)
            placeOriginMark(this.originMark, originCatch(this.cam, this.viewport, this.insets));
        if (this.pivot) {
            this.pivotMark.position.set(...this.pivot);
            this.pivotMark.scale.setScalar(this.pixelAt(this.pivot));
        }
        this.renderer.render(this.scene, three);
        this.opts.onDraw?.(this.renderer, three);
    }
    private syncCamera(): PerspectiveCamera | OrthographicCamera {
        const c = this.cam;
        const { up } = basis(c);
        const d = distance(c);
        const clip = clipPlanes(this.radius);
        const far = Math.max(clip.far, d + 4 * this.radius);
        const three = c.projection === 'parallel' ? this.parallel : this.perspective;
        if (three instanceof OrthographicCamera) {
            const { halfWidth, halfHeight } = parallelHalfExtents(c, this.aspect);
            Object.assign(three, { left: -halfWidth, right: halfWidth, top: halfHeight, bottom: -halfHeight, near: -far, far });
        }
        else {
            Object.assign(three, { fov: c.fov, aspect: this.aspect, near: Math.min(clip.near, d / 100, this.floorNear()), far });
        }
        three.position.set(...this.toScene(c.eye));
        three.up.set(...this.toScene(up));
        three.lookAt(...this.toScene(c.target));
        this.three = three;
        if (this.haze && this.scene.fog instanceof Fog)
            Object.assign(this.scene.fog, hazeRange(d, this.haze));
        three.updateProjectionMatrix();
        three.updateMatrixWorld();
        return three;
    }
    private lines(segments: readonly number[], material: LineMaterial): LineSegments2 {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(segments as number[]);
        return new LineSegments2(geometry, material);
    }
    private faceColors(colors: readonly string[] | undefined, rgb: Float32Array | undefined, entity: Uint32Array): Color[] {
        const read = new Map<string, Color>();
        const own = new Map<number, Color>();
        const paper = this.front.color;
        return Array.from(entity, (f) => {
            const name = colors?.[f];
            if (name) {
                let c = read.get(name);
                if (!c) {
                    c = token(this.probe, name).color;
                    read.set(name, c);
                }
                return c;
            }
            if (rgb && f * 3 + 2 < rgb.length && rgb[f * 3] >= 0) {
                let c = own.get(f);
                if (!c) {
                    c = new Color(rgb[f * 3], rgb[f * 3 + 1], rgb[f * 3 + 2]);
                    own.set(f, c);
                }
                return c;
            }
            return paper;
        });
    }
    private rebuild(): void {
        disposeChildren(this.model);
        this.softLines = [];
        const dash = this.radius / 40;
        const derived = this.derivedEdges();
        this.list.forEach((body, index) => {
            if (body.faces) {
                let geometry = new BufferGeometry();
                geometry.setAttribute('position', new BufferAttribute(body.faces.positions, 3));
                geometry.setIndex(new BufferAttribute(body.faces.indices, 1));
                if (body.faces.normals)
                    geometry.setAttribute('normal', new BufferAttribute(body.faces.normals, 3));
                else {
                    geometry = geometry.toNonIndexed();
                    geometry.computeVertexNormals();
                }
                const { colors: tokens, rgb: own, entity } = body.faces;
                const law = this.style?.faces;
                const colors = law === 'paper' ? null
                    : law === 'authored' ? (entity ? this.faceColors(tokens, own, entity) : null)
                        : (tokens || own) && entity ? this.faceColors(tokens, own, entity) : null;
                if (law === 'authored') {
                    if (geometry.index)
                        geometry = geometry.toNonIndexed();
                    const triangles = geometry.getAttribute('position').count / 3;
                    const paper = this.front.color;
                    const rgb = new Float32Array(triangles * 9);
                    for (let t = 0; t < triangles; t++)
                        for (let k = 0; k < 3; k++)
                            (colors?.[t] ?? paper).toArray(rgb, t * 9 + k * 3);
                    geometry.setAttribute('color', new BufferAttribute(rgb, 3));
                    this.model.add(new Mesh(geometry, this.flatFaces));
                }
                else {
                    if (colors) {
                        if (geometry.index)
                            geometry = geometry.toNonIndexed();
                        const rgb = new Float32Array(colors.length * 9);
                        colors.forEach((c, t) => { for (let k = 0; k < 3; k++)
                            c.toArray(rgb, t * 9 + k * 3); });
                        geometry.setAttribute('color', new BufferAttribute(rgb, 3));
                    }
                    const faces = [new Mesh(geometry, colors ? this.frontColored : this.front), new Mesh(geometry, this.back)];
                    if (this.daylight.castShadow)
                        for (const m of faces) {
                            m.castShadow = true;
                            m.receiveShadow = true;
                        }
                    this.model.add(...faces);
                }
            }
            if (body.edges)
                this.addEdges(body.edges, index, dash);
            const profile = derived.profiles[index];
            if (profile && profile.positions.length > 0)
                this.addProfile(profile, index);
        });
        if (derived.intersections && derived.intersections.kinds.length > 0)
            this.addEdges(derived.intersections, -1, dash, { ink: this.crossInk, emphasis: this.crossEmphasisInk });
        this.worldFrame.setReach(this.radius);
        this.rebuildGround();
        this.rebuildOverlay();
    }
    private derivedEdges(): NonNullable<View3D['derived']> {
        if (this.derived?.list === this.list)
            return this.derived;
        const profiles = this.opts.profileEdges === false ? [] : this.list.map((b) => (b.faces ? profileCandidates(b.faces, b.edges) : null));
        const derived = { list: this.list, profiles, intersections: null };
        this.derived = derived;
        clearTimeout(this.crossTimer);
        if (this.opts.intersectionEdges !== false) {
            const search = intersectionSearch(this.list);
            const slice = (): void => {
                const until = performance.now() + CROSS_SLICE_MS;
                for (;;) {
                    const step = search.next();
                    if (step.done) {
                        if (this.derived !== derived || step.value.length === 0)
                            return;
                        this.derived = { ...derived, intersections: polylinesAsEdges(step.value) };
                        this.rebuild();
                        this.requestDraw();
                        return;
                    }
                    if (performance.now() > until)
                        break;
                }
                this.crossTimer = setTimeout(slice, 0);
            };
            this.crossTimer = setTimeout(slice, 0);
        }
        return derived;
    }
    private addProfile(profile: ProfileCandidates, index: number): void {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(profile.positions);
        const normals = new InstancedInterleavedBuffer(profile.normals, 6, 1);
        geometry.setAttribute('instanceNormal0', new InterleavedBufferAttribute(normals, 3, 0));
        geometry.setAttribute('instanceNormal1', new InterleavedBufferAttribute(normals, 3, 3));
        const material = this.style?.inkPolicy === 'entity' ? this.profileEntityInks[index % this.profileEntityInks.length] : this.profileInk;
        this.model.add(new LineSegments2(geometry, material));
    }
    private addEdges(edges: DisplayEdges, index: number, dash: number, pens?: {
        ink: LineMaterial;
        emphasis: LineMaterial;
    }): void {
        const style = this.style;
        const styled = style && (style.wobble || style.vertexEmphasis)
            ? styledStrokes(edges.positions, edges.kinds, edges.entity, style, { dash, objectPenPx: objectStrokeCssPx(style), metersPerUnit: this.opts.metersPerUnit })
            : { ...edgeStrokes(edges.positions, edges.kinds, dash), inkWidths: null };
        const { ink, soft, inkWidths } = styled;
        const entityInk = style?.inkPolicy === 'entity' && index >= 0 ? this.entityInks[index % this.entityInks.length] : null;
        if (this.opts.hiddenEdges) {
            const hidden = hiddenStrokes(edges.positions, edges.kinds, dash);
            if (hidden.length > 0) {
                const lines = this.lines(hidden, this.hiddenInk);
                lines.renderOrder = 1;
                this.model.add(lines);
            }
        }
        if (ink.length > 0) {
            if (inkWidths) {
                const geometry = new PerVertexWidthLineGeometry();
                geometry.setPositions(ink);
                geometry.setWidths(inkWidths);
                this.model.add(new LineSegments2(geometry, pens?.emphasis ?? this.emphasisInk));
            }
            else
                this.model.add(this.lines(ink, entityInk ?? pens?.ink ?? this.ink));
        }
        if (soft.length > 0) {
            const lines = this.lines(soft, entityInk ?? this.softInk);
            lines.visible = this.showSoft;
            this.softLines.push(lines);
            this.model.add(lines);
        }
    }
    private rebuildOverlay(): void {
        disposeChildren(this.overlay);
        const hit = this.selected;
        const body = hit && this.list.find((b) => b.id === hit.body);
        if (!hit || !body)
            return;
        if (hit.kind === 'face' && body.faces) {
            const f = body.faces;
            const which = hit.id === undefined ? -1 : (f.faceIds ?? []).indexOf(hit.id);
            const tris: number[] = [];
            for (let t = 0; t * 3 + 2 < f.indices.length; t++) {
                if (which >= 0 && f.entity?.[t] !== which)
                    continue;
                for (let k = 0; k < 3; k++) {
                    const v = f.indices[t * 3 + k] * 3;
                    tris.push(f.positions[v], f.positions[v + 1], f.positions[v + 2]);
                }
            }
            const geometry = new BufferGeometry();
            geometry.setAttribute('position', new Float32BufferAttribute(tris, 3));
            this.overlay.add(new Mesh(geometry, this.selectFill));
        }
        else if (hit.kind === 'edge' && body.edges) {
            const e = body.edges;
            const which = hit.id === undefined ? -1 : (e.edgeIds ?? []).indexOf(hit.id);
            const segs: number[] = [];
            for (let s = 0; s < e.kinds.length; s++) {
                if (which >= 0 && e.entity?.[s] !== which)
                    continue;
                for (let k = 0; k < 6; k++)
                    segs.push(e.positions[s * 6 + k]);
            }
            if (segs.length > 0)
                this.overlay.add(this.lines(segs, this.selectInk));
        }
    }
    private rebuildGround(): void {
        if (this.opts.ground === false)
            return;
        if (!this.groundMesh) {
            this.groundMesh = new Mesh(new PlaneGeometry(2, 2), this.groundMaterial);
            this.groundMesh.frustumCulled = false;
            this.groundMesh.raycast = groundGridRaycast;
            this.groundMesh.renderOrder = -1;
            this.ground.add(this.groundMesh);
        }
        setGroundGridUnits(this.groundMaterial, this.opts.units ?? 'metric', this.opts.metersPerUnit ?? 1);
        const field = token(this.probe, T.field).color.getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
        const over = (name: string): Color => {
            const { color, alpha } = token(this.probe, name);
            const c = color.getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
            const mix = (a: number, b: number): number => a * alpha + b * (1 - alpha);
            return new Color().setRGB(mix(c.r, field.r), mix(c.g, field.g), mix(c.b, field.b), SRGBColorSpace);
        };
        (this.groundMaterial.uniforms.uCellColor.value as Color).copy(over(T.gridMinor));
        (this.groundMaterial.uniforms.uSectionColor.value as Color).copy(over(T.gridMajor));
    }
    private on<K extends keyof HTMLElementEventMap>(target: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void {
        target.addEventListener(type, fn as EventListener, options);
        this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, options));
    }
    private gestures(): GestureOptions {
        return { ...this.opts, preset: this.opts.preset ?? getNavigationPreset(), wheelDirection: this.opts.wheelDirection ?? getWheelDirection() };
    }
    private touchOptions(): TouchCameraOptions {
        return {
            model: this.opts.touchCamera ?? getTouchCameraModel(),
            flatView: this.opts.flatView ?? false,
            scene: this.zoomScene(),
            orbitPivot: (x, y) => resolveOrbitPivot(this.cam, toNdc(x, y, this.viewport), this.aspect, {
                selectionCenter: this.opts.selectionCenter?.() ?? null,
                hit: (ray) => this.firstSurface(ray),
                extentsCenter: this.hasModel ? this.center : null,
            }),
        };
    }
    private oneFinger(): 'orbit' | 'none' {
        return this.opts.oneFinger ?? (this.opts.leftOrbits !== false && !isEmbedded() ? 'orbit' : 'none');
    }
    private local(e: {
        clientX: number;
        clientY: number;
    }): {
        x: number;
        y: number;
    } {
        const r = this.canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    private listen(): void {
        const canvas = this.canvas;
        if (this.opts.keyboard !== false) {
            this.on(canvas, 'keydown', (e) => {
                const command = viewKeyCommand(e, this.opts.flatView ?? false);
                if (command && this.command(command))
                    e.preventDefault();
            });
        }
        const mac = this.opts.mac ?? false;
        let drag: {
            id: number;
            button: number;
            action: CameraAction | null;
            x0: number;
            y0: number;
            x: number;
            y: number;
            moved: boolean;
            alt?: boolean;
        } | null = null;
        let lastMiddle: {
            at: number;
            x: number;
            y: number;
        } | null = null;
        const fingers = new Map<number, Finger>();
        const touch = new TouchCamera();
        const touchPoints = (): Finger[] => [...fingers].map(([id, f]) => ({ x: f.x, y: f.y, id }));
        this.on(canvas, 'pointerdown', (e) => {
            if (e.pointerType === 'touch') {
                fingers.set(e.pointerId, this.local(e));
                canvas.setPointerCapture?.(e.pointerId);
                if (fingers.size === 1 && !drag) {
                    const action = this.oneFinger() === 'orbit' ? (this.opts.flatView ? 'pan' : 'orbit') : null;
                    drag = { id: e.pointerId, button: 0, action, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false };
                }
                else {
                    drag = null;
                    touch.move(this.cam, touchPoints(), this.viewport, this.touchOptions());
                }
                return;
            }
            if (drag)
                return;
            const keys = { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey };
            const action = e.pointerType === 'pen' ? null : dragAction(e.button, keys, this.gestures());
            drag = { id: e.pointerId, button: e.button, action, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, alt: e.altKey };
            canvas.setPointerCapture?.(e.pointerId);
        });
        this.on(canvas, 'pointermove', (e) => {
            if (e.pointerType === 'touch' && fingers.has(e.pointerId)) {
                fingers.set(e.pointerId, this.local(e));
                if (fingers.size >= 2) {
                    this.grab(touch.move(this.cam, touchPoints(), this.viewport, this.touchOptions()));
                    return;
                }
            }
            if (!drag) {
                if (e.pointerType !== 'touch')
                    this.scheduleHover(e);
                return;
            }
            if (e.pointerId !== drag.id)
                return;
            if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < CLICK_SLOP_PX)
                return;
            const dx = e.clientX - drag.x;
            const dy = e.clientY - drag.y;
            if (!drag.moved) {
                const at = this.local({ clientX: drag.x0, clientY: drag.y0 });
                if (drag.action === 'orbit')
                    this.beginOrbit(at.x, at.y, drag.alt ?? false);
                canvas.style.cursor = drag.action ? CAMERA_CURSORS[drag.action] ?? '' : '';
            }
            drag.moved = true;
            drag.x = e.clientX;
            drag.y = e.clientY;
            if (drag.action === 'orbit' && this.pivot) {
                const p = this.pivot;
                this.grab(orbitAbout(this.cam, p, dx, dy, this.viewport.height), () => [orbitAbout(this.cam, p, dx, 0, this.viewport.height)]);
            }
            else if (drag.action)
                this.grab(applyDrag(this.cam, drag.action, dx, dy, this.viewport));
        });
        const release = (e: PointerEvent): void => {
            if (e.pointerType === 'touch' && fingers.delete(e.pointerId)) {
                if (fingers.size >= 2)
                    touch.move(this.cam, touchPoints(), this.viewport, this.touchOptions());
                else
                    touch.reset();
            }
            if (!drag || e.pointerId !== drag.id)
                return;
            const click = !drag.moved && drag.button === 0 && !isSecondaryPress(0, e.ctrlKey, mac);
            if (drag.moved) {
                this.endOrbit();
                canvas.style.cursor = '';
            }
            drag = null;
            if (click && e.type === 'pointerup') {
                const { x, y } = this.local(e);
                this.opts.onPick?.(this.pick(x, y));
            }
        };
        this.on(canvas, 'pointerup', release);
        this.on(canvas, 'pointercancel', release);
        this.on(canvas, 'pointerleave', () => { if (!drag)
            this.setHover(null); });
        this.on(canvas, 'mousedown', (e) => {
            if (e.button !== 1)
                return;
            e.preventDefault();
            const prev = lastMiddle;
            lastMiddle = { at: e.timeStamp, x: e.clientX, y: e.clientY };
            if (prev && e.timeStamp - prev.at < DOUBLE_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < DOUBLE_PX) {
                lastMiddle = null;
                this.grab(this.framed(this.cam));
            }
        });
        this.on(canvas, 'dblclick', (e) => {
            const { x, y } = this.local(e);
            const hit = this.pick(x, y);
            if (hit)
                this.grab(retarget(this.cam, hit.point));
        });
        const gestureRightClick = rightClickDuringGesture(this.gestures().preset ?? 'middle-orbits');
        const arbiter = new RightPressArbiter({ idleClick: 'browser' });
        this.on(canvas, 'pointerdown', (e) => {
            if (isSecondaryPress(e.button, e.ctrlKey, mac)) {
                arbiter.onPress({ button: e.button, ctrlKey: e.ctrlKey, x: e.clientX, y: e.clientY, now: e.timeStamp, live: false, mac, gestureRightClick });
            }
        });
        if (typeof window !== 'undefined') {
            this.on(window, 'pointermove', (e) => { if (arbiter.pending)
                arbiter.onMove(e.clientX, e.clientY); });
            this.on(window, 'pointerup', (e) => { if (arbiter.pending)
                arbiter.onRelease({ button: e.button, now: e.timeStamp, live: false }); });
            this.on(window, 'pointercancel', () => arbiter.abort());
            this.on(window, 'contextmenu', (e) => {
                const verdict = canvas.contains(e.target as Node)
                    ? arbiter.onContextMenu({ now: e.timeStamp, live: false, gestureRightClick })
                    : arbiter.onStrayContextMenu(e.timeStamp);
                if (verdict !== 'browser')
                    e.preventDefault();
            }, { capture: true });
        }
        const stream = createWheelStream();
        const wheelMode = this.opts.wheel ?? 'always';
        const scrollZooms = this.opts.scrollZooms ?? this.opts.leftOrbits !== false;
        let armed = false;
        let swipeTimer: ReturnType<typeof setTimeout> | 0 = 0;
        let cursorTimer: ReturnType<typeof setTimeout> | undefined;
        this.cleanup.push(() => { if (swipeTimer)
            clearTimeout(swipeTimer); clearTimeout(cursorTimer); });
        this.on(canvas, 'pointerdown', () => { armed = true; });
        this.on(canvas, 'pointerleave', () => { armed = false; });
        this.on(canvas, 'wheel', (e) => {
            if (wheelMode === 'after-press' && !armed && !e.ctrlKey)
                return;
            e.preventDefault();
            const { x, y } = this.local(e);
            const pinned = getPointingDevice();
            let source = classifyWheel(e, e.timeStamp || performance.now(), stream, pinned);
            if (scrollZooms && pinned === 'auto' && source === 'trackpad' && !e.shiftKey && !e.metaKey)
                source = 'mouse';
            const action = resolveWheelAction(source, e, { flatView: this.opts.flatView ?? false });
            if (action === 'orbit') {
                if (!swipeTimer)
                    this.beginOrbit(x, y, false);
                else
                    clearTimeout(swipeTimer);
                swipeTimer = setTimeout(() => { swipeTimer = 0; this.endOrbit(); }, STREAM_GAP_MS);
                if (this.pivot) {
                    const p = this.pivot;
                    this.grab(orbitAbout(this.cam, p, -e.deltaX, -e.deltaY, this.viewport.height), () => [orbitAbout(this.cam, p, -e.deltaX, 0, this.viewport.height)]);
                }
                return;
            }
            if (swipeTimer) {
                clearTimeout(swipeTimer);
                swipeTimer = 0;
                this.endOrbit();
            }
            this.grab(applyWheel(this.cam, source, e, toNdc(x, y, this.viewport), this.viewport, this.gestures(), this.zoomScene()));
            if (!drag) {
                canvas.style.cursor = action === 'pan' ? CAMERA_CURSORS.pan : CAMERA_CURSORS.zoom;
                clearTimeout(cursorTimer);
                cursorTimer = setTimeout(() => { if (!drag)
                    canvas.style.cursor = ''; }, WHEEL_CURSOR_LINGER_MS);
            }
        }, { passive: false });
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(() => this.resize());
            observer.observe(this.host);
            this.cleanup.push(() => observer.disconnect());
        }
        if (typeof MutationObserver !== 'undefined') {
            const themes = new MutationObserver(() => this.recolor());
            themes.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
            this.cleanup.push(() => themes.disconnect());
        }
        if (typeof window !== 'undefined' && window.matchMedia) {
            const scheme = window.matchMedia('(prefers-color-scheme: dark)');
            const flip = (): void => this.recolor();
            scheme.addEventListener?.('change', flip);
            this.cleanup.push(() => scheme.removeEventListener?.('change', flip));
        }
    }
    private scheduleHover(e: PointerEvent): void {
        if (!this.opts.onHover || typeof requestAnimationFrame === 'undefined')
            return;
        const { x, y } = this.local(e);
        cancelAnimationFrame(this.hoverFrame);
        this.hoverFrame = requestAnimationFrame(() => this.setHover(this.pick(x, y)));
    }
    private setHover(hit: DisplayHit | null): void {
        const same = hit === this.hovered || (hit && this.hovered && hit.body === this.hovered.body && hit.kind === this.hovered.kind && hit.id === this.hovered.id);
        if (same)
            return;
        this.hovered = hit;
        this.opts.onHover?.(hit);
    }
}
function isLine(o: Mesh): boolean {
    const m = o as Mesh & {
        isLine2?: boolean;
        isLineSegments2?: boolean;
    };
    if (m.isLine2 || m.isLineSegments2 || o instanceof LineSegments2)
        return true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    return mats.some((mat) => (mat as {
        isLineMaterial?: boolean;
    } | undefined)?.isLineMaterial === true || mat instanceof LineMaterial);
}
function shown(o: Object3D): boolean {
    for (let p: Object3D | null = o; p; p = p.parent)
        if (!p.visible)
            return false;
    return true;
}
const PIVOT_DOT_PX = 5;
const PIVOT_HALO_PX = 11;
const PIVOT_RENDER_ORDER = 1001;
const WHEEL_CURSOR_LINGER_MS = 450;
const CAMERA_CURSORS: Record<'pan' | 'zoom' | 'dolly', string> & Partial<Record<CameraAction, string>> = { pan: 'grabbing', zoom: 'zoom-in', dolly: 'zoom-in' };
export const CONTEXT_RECEDE_OPACITY = 0.2;
export interface LocalFrame {
    readonly origin: Vec3;
    readonly x: Vec3;
    readonly y: Vec3;
    readonly z: Vec3;
}
function dirOutOf(f: LocalFrame, v: Vec3): Vec3 {
    return [
        f.x[0] * v[0] + f.y[0] * v[1] + f.z[0] * v[2],
        f.x[1] * v[0] + f.y[1] * v[1] + f.z[1] * v[2],
        f.x[2] * v[0] + f.y[2] * v[1] + f.z[2] * v[2],
    ];
}
const ORIGIN_MARK_PX = 22;
function makeOriginMark(): HTMLElement {
    const el = document.createElement('div');
    el.setAttribute('data-origin-catch', '');
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, {
        position: 'absolute', left: '0', top: '0', width: `${ORIGIN_MARK_PX}px`, height: `${ORIGIN_MARK_PX}px`,
        pointerEvents: 'none', color: 'var(--text-color)',
    } satisfies Partial<CSSStyleDeclaration>);
    const c = ORIGIN_MARK_PX / 2;
    el.innerHTML = `<svg width="${ORIGIN_MARK_PX}" height="${ORIGIN_MARK_PX}" viewBox="0 0 ${ORIGIN_MARK_PX} ${ORIGIN_MARK_PX}" style="overflow:visible">`
        + `<circle cx="${c}" cy="${c}" r="5" fill="var(--bg-color)" stroke="currentColor" stroke-width="1.5"/>`
        + `<circle cx="${c}" cy="${c}" r="1.5" fill="currentColor"/>`
        + `<path data-chevron d="M ${c + 8} ${c - 4} L ${c + 12} ${c} L ${c + 8} ${c + 4}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`
        + `</svg>`;
    return el;
}
function placeOriginMark(el: HTMLElement, at: {
    x: number;
    y: number;
    inView: boolean;
    angle: number;
}): void {
    el.style.transform = `translate(${at.x - ORIGIN_MARK_PX / 2}px, ${at.y - ORIGIN_MARK_PX / 2}px)`;
    const chevron = el.querySelector<SVGPathElement>('[data-chevron]');
    if (chevron) {
        chevron.style.display = at.inView ? 'none' : '';
        const c = ORIGIN_MARK_PX / 2;
        chevron.setAttribute('transform', `rotate(${(at.angle * 180) / Math.PI} ${c} ${c})`);
    }
}
