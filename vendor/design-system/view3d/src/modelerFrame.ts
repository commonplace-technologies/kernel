import { CanvasTexture, CircleGeometry, DoubleSide, Float32BufferAttribute, Group, BufferGeometry, LineBasicMaterial, LineDashedMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Quaternion, Vector3, type Camera, type ColorRepresentation, } from 'three';
import { worldUnitsPerPixelAt } from './axisDash';
import { AXIS_DIRS, AXIS_LENGTH, AXIS_LETTER_NAME, AXIS_NEGATIVE_DISTANCES, AXIS_NEGATIVE_NAME, AXIS_NEGATIVE_POSITIONS, AXIS_UNIT_POSITIONS, DASH_GAP_PX, DASH_PX, DEFAULT_INK_HALF, DOT_ARGS, GLYPH_ALONG, GLYPH_SIZE, LETTERS, PLANE_ARGS, STUB_PX, TEXTURE_PX, _basis, _screenUp, _toCam, axisLabelFont, axisRaySegments, drawLetter, turnLetterAboutAxis, } from './sceneAxes';
import { GROUND_SCALE_BAR_FADE_MS, GROUND_SCALE_BAR_LAYER, GROUND_SCALE_BAR_SETTLE_MS, applyLayout, clearSlot, createSlot, disposeSlot, drawLabel, groundScaleBarLabelFont, setSlotOpacity, type BarSlot, } from './groundScaleBar';
import { groundScaleBarLayout, groundScaleBarSeesGround, type GroundScaleBarLayout } from './groundScaleBarLayout';
import { cameraSettleStep, createCameraSettleState } from './cameraSettle';
import type { DisplayUnits } from './displayUnits';
const AXIS_KEYS = ['x', 'y', 'z'] as const;
const noRaycast = (): void => { };
const _invQ = new Quaternion();
const _frameOrigin = new Vector3();
export class AxesFigure {
    readonly group = new Group();
    private readonly letters = new Group();
    private readonly near: LineSegments[] = [];
    private readonly far: LineSegments[] = [];
    private readonly stub: LineSegments[] = [];
    private readonly negative: LineSegments[] = [];
    private readonly dash: LineDashedMaterial[] = [];
    private readonly lineMaterials: (LineBasicMaterial | LineDashedMaterial)[] = [];
    private readonly letterMeshes: Mesh[] = [];
    private readonly letterMaterials: MeshBasicMaterial[] = [];
    private readonly dot: Mesh;
    private readonly textures: CanvasTexture[];
    private readonly inkHalf = [DEFAULT_INK_HALF, DEFAULT_INK_HALF, DEFAULT_INK_HALF];
    private readonly letterNormals = LETTERS.map(({ normal }) => new Vector3(...normal));
    private live = true;
    constructor(colors: readonly ColorRepresentation[], ink: ColorRepresentation, onFont?: () => void) {
        const line = (positions: Float32Array, material: LineBasicMaterial | LineDashedMaterial, distances?: Float32Array): LineSegments => {
            const g = new BufferGeometry();
            g.setAttribute('position', new Float32BufferAttribute(positions, 3));
            if (distances)
                g.setAttribute('lineDistance', new Float32BufferAttribute(distances, 1));
            const o = new LineSegments(g, material);
            o.raycast = noRaycast;
            this.group.add(o);
            return o;
        };
        for (let i = 0; i < 3; i++) {
            for (const list of [this.near, this.far]) {
                const m = new LineBasicMaterial({ color: colors[i] });
                this.lineMaterials.push(m);
                list.push(line(AXIS_UNIT_POSITIONS[i], m));
            }
        }
        for (let i = 0; i < 3; i++) {
            const m = new LineBasicMaterial({ color: colors[i] });
            this.lineMaterials.push(m);
            this.stub.push(line(AXIS_UNIT_POSITIONS[i], m));
        }
        for (let i = 0; i < 3; i++) {
            const m = new LineDashedMaterial({ color: colors[i], dashSize: DASH_PX, gapSize: DASH_GAP_PX });
            this.lineMaterials.push(m);
            this.dash.push(m);
            const o = line(AXIS_NEGATIVE_POSITIONS[i], m, AXIS_NEGATIVE_DISTANCES);
            o.name = AXIS_NEGATIVE_NAME;
            o.userData = { axis: i };
            this.negative.push(o);
        }
        const font = axisLabelFont();
        this.textures = LETTERS.map(({ char, inkAxis }, i) => {
            const canvas = document.createElement('canvas');
            canvas.width = TEXTURE_PX;
            canvas.height = TEXTURE_PX;
            const drawn = drawLetter(canvas, char, font);
            if (drawn)
                this.inkHalf[i] = (drawn[inkAxis] * GLYPH_SIZE) / TEXTURE_PX / 2;
            return new CanvasTexture(canvas);
        });
        document.fonts?.load(font, 'XYZ').then(() => {
            if (!this.live)
                return;
            this.textures.forEach((t, i) => {
                const drawn = drawLetter(t.image as HTMLCanvasElement, LETTERS[i].char, font);
                if (drawn)
                    this.inkHalf[i] = (drawn[LETTERS[i].inkAxis] * GLYPH_SIZE) / TEXTURE_PX / 2;
                t.needsUpdate = true;
            });
            onFont?.();
        }, () => { });
        const dotMaterial = new MeshBasicMaterial({ color: ink, transparent: true, depthWrite: false, toneMapped: false });
        this.dot = new Mesh(new CircleGeometry(...DOT_ARGS), dotMaterial);
        this.dot.raycast = noRaycast;
        this.dot.renderOrder = 1;
        this.letters.add(this.dot);
        LETTERS.forEach(({ char, position }, i) => {
            const material = new MeshBasicMaterial({
                map: this.textures[i], color: colors[i], transparent: true, depthWrite: false, side: DoubleSide, toneMapped: false,
            });
            const mesh = new Mesh(new PlaneGeometry(...PLANE_ARGS), material);
            mesh.name = AXIS_LETTER_NAME;
            mesh.userData = { char };
            mesh.position.set(position[0], position[1], position[2]);
            mesh.raycast = noRaycast;
            mesh.renderOrder = 1;
            this.letterMaterials.push(material);
            this.letterMeshes.push(mesh);
            this.letters.add(mesh);
        });
        this.group.add(this.letters);
    }
    recolor(colors: readonly ColorRepresentation[], ink: ColorRepresentation): void {
        for (let i = 0; i < 3; i++) {
            for (const m of [this.near[i].material, this.far[i].material, this.stub[i].material, this.dash[i]] as (LineBasicMaterial | LineDashedMaterial)[])
                m.color.set(colors[i]);
            this.letterMaterials[i].color.set(colors[i]);
        }
        (this.dot.material as MeshBasicMaterial).color.set(ink);
    }
    setOpacity(opacity: number): void {
        const transparent = opacity < 1;
        for (const m of this.lineMaterials) {
            if (m.transparent !== transparent) {
                m.transparent = transparent;
                m.needsUpdate = true;
            }
            m.opacity = opacity;
        }
        for (const m of [...this.letterMaterials, this.dot.material as MeshBasicMaterial])
            m.opacity = opacity;
    }
    update(camera: Camera, heightPx: number): void {
        const frame = this.group;
        _frameOrigin.copy(frame.position);
        const s = worldUnitsPerPixelAt(camera, heightPx, _frameOrigin);
        _invQ.copy(frame.quaternion).invert();
        this.letters.visible = s !== null;
        if (s !== null)
            this.letters.scale.setScalar(s);
        _screenUp.set(0, 1, 0).applyQuaternion(camera.quaternion).applyQuaternion(_invQ);
        this.dot.quaternion.copy(_invQ).multiply(camera.quaternion);
        for (let i = 0; i < 3; i++) {
            const mesh = this.letterMeshes[i];
            if (s !== null) {
                if (camera instanceof OrthographicCamera) {
                    camera.getWorldDirection(_toCam).negate().applyQuaternion(_invQ);
                }
                else {
                    _toCam.copy(camera.position).sub(_frameOrigin).applyQuaternion(_invQ).addScaledVector(AXIS_DIRS[i], -GLYPH_ALONG * s);
                }
                turnLetterAboutAxis(AXIS_DIRS[i], LETTERS[i].mount, _toCam, this.letterNormals[i], _basis, _screenUp);
                mesh.quaternion.setFromRotationMatrix(_basis);
            }
            const { nearEnd, farStart } = axisRaySegments(s, this.inkHalf[i]);
            const axis = AXIS_KEYS[i];
            const near = this.near[i];
            near.visible = nearEnd > 0;
            near.scale.set(1, 1, 1);
            if (nearEnd > 0)
                near.scale[axis] = nearEnd;
            const far = this.far[i];
            far.visible = farStart < AXIS_LENGTH;
            far.position.set(0, 0, 0);
            far.position[axis] = farStart;
            far.scale.set(1, 1, 1);
            if (far.visible)
                far.scale[axis] = AXIS_LENGTH - farStart;
            if (s !== null) {
                this.dash[i].dashSize = DASH_PX * s;
                this.dash[i].gapSize = DASH_GAP_PX * s;
            }
            const stub = this.stub[i];
            stub.visible = s !== null;
            stub.scale.set(1, 1, 1);
            if (s !== null)
                stub.scale[axis] = -STUB_PX * s;
            const negative = this.negative[i];
            negative.position.set(0, 0, 0);
            if (s !== null)
                negative.position[axis] = -(STUB_PX + DASH_GAP_PX) * s;
        }
    }
    dispose(): void {
        this.live = false;
        this.group.traverse((o) => {
            if (o instanceof Mesh || o instanceof LineSegments)
                o.geometry.dispose();
        });
        for (const m of [...this.lineMaterials, ...this.letterMaterials, this.dot.material as MeshBasicMaterial])
            m.dispose();
        for (const t of this.textures)
            t.dispose();
    }
}
export class GroundScaleBarFigure {
    readonly group = new Group();
    private readonly labelGeometry = new PlaneGeometry(1, 1);
    private readonly slots: readonly [
        BarSlot,
        BarSlot
    ];
    private layout: GroundScaleBarLayout | null = null;
    private readonly settle = createCameraSettleState();
    private active = 0;
    private fadeStart: number | null = null;
    private units: DisplayUnits;
    private live = true;
    constructor(units: DisplayUnits, onFont?: () => void) {
        this.units = units;
        this.slots = [createSlot(this.labelGeometry), createSlot(this.labelGeometry)];
        this.group.visible = false;
        this.group.userData.groundScaleBar = true;
        this.group.add(this.slots[0].group, this.slots[1].group);
        const font = groundScaleBarLabelFont();
        document.fonts?.load(font, '0123456789').then(() => {
            if (!this.live)
                return;
            for (const slot of this.slots) {
                for (const mesh of slot.labels) {
                    const map = (mesh.material as MeshBasicMaterial).map as CanvasTexture;
                    drawLabel(map.image as HTMLCanvasElement, mesh.userData.text as string, font);
                    map.needsUpdate = true;
                }
            }
            onFont?.();
        }, () => { });
    }
    recolor(ink: ColorRepresentation, paper: ColorRepresentation): void {
        for (const slot of this.slots) {
            slot.materials.ink.color.set(ink);
            slot.materials.lines.color.set(ink);
            slot.materials.paper.color.set(paper);
            for (const mesh of slot.labels)
                (mesh.material as MeshBasicMaterial).color.set(ink);
        }
    }
    setUnits(units: DisplayUnits): void {
        if (units === this.units)
            return;
        this.units = units;
        this.reset();
    }
    reset(): void {
        this.layout = null;
        this.fadeStart = null;
        for (const slot of this.slots)
            clearSlot(slot);
    }
    update(camera: Camera, width: number, height: number, nowMs: number): boolean {
        camera.layers.enable(GROUND_SCALE_BAR_LAYER);
        camera.updateMatrixWorld();
        const hadLayout = this.layout !== null;
        const decision = cameraSettleStep(this.settle, camera, width, height, hadLayout, nowMs, GROUND_SCALE_BAR_SETTLE_MS);
        const held = decision === 'hold';
        let owed = held;
        const [a, b] = this.slots;
        let active = this.slots[this.active];
        const other = active === a ? b : a;
        if (decision === 'layout') {
            const next = groundScaleBarLayout(camera, width, height, this.units);
            const previous = this.layout;
            this.layout = next;
            if (next && (!previous || !hadLayout || !active.layout)) {
                applyLayout(active, next);
                setSlotOpacity(active, 1);
                setSlotOpacity(other, 0);
                this.fadeStart = null;
            }
            else if (next && previous && next.key !== previous.key) {
                applyLayout(other, next);
                this.active = this.active === 0 ? 1 : 0;
                active = other;
                this.fadeStart = nowMs;
            }
        }
        const layout = this.layout;
        if (!layout || (held && !groundScaleBarSeesGround(camera, width, height))) {
            this.group.visible = false;
            return owed;
        }
        this.group.visible = true;
        const outgoing = this.slots[this.active === 0 ? 1 : 0];
        if (this.fadeStart === null) {
            setSlotOpacity(active, 1);
            setSlotOpacity(outgoing, 0);
        }
        else {
            const t = Math.min(1, Math.max(0, (nowMs - this.fadeStart) / GROUND_SCALE_BAR_FADE_MS));
            const eased = t * t * (3 - 2 * t);
            setSlotOpacity(active, eased);
            setSlotOpacity(outgoing, 1 - eased);
            if (t >= 1)
                this.fadeStart = null;
            else
                owed = true;
        }
        return owed;
    }
    dispose(): void {
        this.live = false;
        for (const slot of this.slots)
            disposeSlot(slot);
        this.labelGeometry.dispose();
    }
}
