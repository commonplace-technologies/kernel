import { Matrix4, Quaternion, Vector3 } from 'three';
import { GIZMO_AXES, ORIENTATION_GIZMO_BACKDROP_PX, ORIENTATION_GIZMO_BALL_PX, ORIENTATION_GIZMO_BUTTON_PX, ORIENTATION_GIZMO_CENTER_PX, ORIENTATION_GIZMO_CLICK_SLOP_PX, ORIENTATION_GIZMO_IDLE_OPACITY, ORIENTATION_GIZMO_NEG_BALL_PX, ORIENTATION_GIZMO_RIGHT_PX, ORIENTATION_GIZMO_SIZE_PX, ORIENTATION_GIZMO_TOP_PX, gizmoAxisKey, hitsOrientationGizmoCenter, layoutOrientationGizmo, orbitCameraPosition, pickOrientationGizmoBall, presetForGizmoAxis, presetForGizmoClick, presetMatchingViewDir, turnViewQuarter, type GizmoAxisId, type GizmoBallLayout, } from './orientationGizmoLayout';
import { VIEW_PRESET_LABELS, type ViewPresetName } from './viewPresets';
export interface OrientationGizmoPlacement {
    readonly top?: string;
    readonly side?: 'right' | 'left';
    readonly inset?: string;
    readonly stopViewEvents?: boolean;
}
export interface OrientationGizmoHost {
    quaternion(): Quaternion;
    position(): Vector3;
    target(): Vector3 | null;
    ccsToWcs(): Matrix4;
    moveCamera(position: Vector3): void;
    requestView(name: ViewPresetName): void;
    toggleProjection(): void;
    perspective(): boolean;
}
const SVG_NS = 'http://www.w3.org/2000/svg';
const INK = 'var(--black, #000)';
const PAPER = 'var(--white, #fff)';
const RULE_OBJECT = 'var(--rule-object, 1.5px)';
const HALF = ORIENTATION_GIZMO_SIZE_PX / 2;
interface BallEls {
    group: SVGGElement;
    stem: SVGLineElement | null;
    disc: SVGCircleElement;
    label: SVGTextElement;
}
interface Hud {
    root: HTMLDivElement;
    svg: SVGSVGElement;
    backdrop: SVGCircleElement;
    center: SVGCircleElement;
    centerTitle: SVGTitleElement;
    turnCcw: HTMLButtonElement;
    iso: HTMLButtonElement;
    turnCw: HTMLButtonElement;
    balls: Map<string, BallEls>;
    last: Map<string, string>;
    order: string;
}
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs))
        el.setAttribute(k, String(v));
    return el;
}
function setAttr(h: Hud, key: string, el: Element, name: string, value: string): void {
    if (h.last.get(key) === value)
        return;
    h.last.set(key, value);
    el.setAttribute(name, value);
}
function setFill(h: Hud, key: string, el: SVGElement, value: string): void {
    if (h.last.get(key) === value)
        return;
    h.last.set(key, value);
    el.style.fill = value;
}
function axisLabel(id: GizmoAxisId): string {
    return `${id.sign > 0 ? '' : '−'}${id.axis.toUpperCase()}`;
}
const ICON_TURN_CW = '<path d="M9.5 3.2A4.5 4.5 0 1 0 10.5 7"/><path d="M10.2 0.8v2.9H7.3"/>';
const ICON_TURN_CCW = '<path d="M2.5 3.2A4.5 4.5 0 1 1 1.5 7"/><path d="M1.8 0.8v2.9h2.9"/>';
const ICON_ISO = '<path d="M6 1 10.5 3.5v5L6 11 1.5 8.5v-5Z"/><path d="M1.5 3.5 6 6l4.5-2.5M6 6v5"/>';
function iconButton(label: string, icon: string, key: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'house-icon-button house-icon-button--compact';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('data-orientation-gizmo-button', key);
    button.style.pointerEvents = 'auto';
    button.innerHTML =
        `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" ` +
            `stroke-linecap="square" aria-hidden="true">${icon}</svg>`;
    return button;
}
function createHud(placement: OrientationGizmoPlacement): Hud {
    const root = document.createElement('div');
    root.setAttribute('data-orientation-gizmo', '');
    Object.assign(root.style, {
        position: 'absolute',
        top: placement.top ?? `calc(var(--clear-top, 0px) + ${ORIENTATION_GIZMO_TOP_PX}px)`,
        [placement.side ?? 'right']: placement.inset ?? `calc(var(--clear-${placement.side ?? 'right'}, 0px) + ${ORIENTATION_GIZMO_RIGHT_PX}px)`,
        width: `${ORIENTATION_GIZMO_SIZE_PX}px`,
        pointerEvents: 'none',
        userSelect: 'none',
        touchAction: 'none',
        opacity: String(ORIENTATION_GIZMO_IDLE_OPACITY),
        transition: 'opacity 150ms ease-out',
    } satisfies Partial<CSSStyleDeclaration>);
    const size = ORIENTATION_GIZMO_SIZE_PX;
    const svg = svgEl('svg', {
        width: size,
        height: size,
        viewBox: `${-HALF} ${-HALF} ${size} ${size}`,
        role: 'group',
        'aria-label': 'View orientation',
    });
    svg.style.display = 'block';
    svg.style.overflow = 'visible';
    const backdrop = svgEl('circle', { cx: 0, cy: 0, r: ORIENTATION_GIZMO_BACKDROP_PX });
    backdrop.setAttribute('data-orientation-gizmo-backdrop', '');
    Object.assign(backdrop.style, {
        fill: INK,
        fillOpacity: '0',
        pointerEvents: 'all',
        cursor: 'grab',
        transition: 'fill-opacity 120ms ease-out',
    } satisfies Partial<CSSStyleDeclaration>);
    svg.appendChild(backdrop);
    const balls = new Map<string, BallEls>();
    for (const id of GIZMO_AXES) {
        const key = gizmoAxisKey(id);
        const group = svgEl('g', {});
        group.setAttribute('data-orientation-gizmo-ball', key);
        group.style.cursor = 'pointer';
        const title = svgEl('title', {});
        title.textContent = `${VIEW_PRESET_LABELS[presetForGizmoAxis(id)]} view (${axisLabel(id)})`;
        group.appendChild(title);
        let stem: SVGLineElement | null = null;
        if (id.sign > 0) {
            stem = svgEl('line', { x1: 0, y1: 0 });
            Object.assign(stem.style, {
                stroke: INK,
                strokeWidth: RULE_OBJECT,
                pointerEvents: 'none',
            } satisfies Partial<CSSStyleDeclaration>);
            group.appendChild(stem);
        }
        const disc = svgEl('circle', {
            r: id.sign > 0 ? ORIENTATION_GIZMO_BALL_PX : ORIENTATION_GIZMO_NEG_BALL_PX,
        });
        Object.assign(disc.style, {
            stroke: INK,
            strokeWidth: RULE_OBJECT,
            pointerEvents: 'all',
        } satisfies Partial<CSSStyleDeclaration>);
        group.appendChild(disc);
        const label = svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' });
        Object.assign(label.style, {
            fontFamily: 'var(--font-sans, sans-serif)',
            fontSize: id.sign > 0 ? '11px' : '9px',
            fontVariantNumeric: 'tabular-nums',
            fontWeight: '700',
            pointerEvents: 'none',
        } satisfies Partial<CSSStyleDeclaration>);
        label.textContent = axisLabel(id);
        group.appendChild(label);
        svg.appendChild(group);
        balls.set(key, { group, stem, disc, label });
    }
    const center = svgEl('circle', { cx: 0, cy: 0, r: ORIENTATION_GIZMO_CENTER_PX - 1 });
    center.setAttribute('data-orientation-gizmo-center', '');
    Object.assign(center.style, {
        stroke: INK,
        strokeWidth: RULE_OBJECT,
        fill: PAPER,
        pointerEvents: 'all',
        cursor: 'pointer',
        visibility: 'hidden',
    } satisfies Partial<CSSStyleDeclaration>);
    const centerTitle = svgEl('title', {});
    center.appendChild(centerTitle);
    svg.appendChild(center);
    root.appendChild(svg);
    const row = document.createElement('div');
    Object.assign(row.style, {
        display: 'flex',
        justifyContent: 'center',
        height: `${ORIENTATION_GIZMO_BUTTON_PX}px`,
    } satisfies Partial<CSSStyleDeclaration>);
    const turnCcw = iconButton('Turn view 90° counter-clockwise', ICON_TURN_CCW, 'turn-ccw');
    const iso = iconButton('Iso view', ICON_ISO, 'iso');
    const turnCw = iconButton('Turn view 90° clockwise', ICON_TURN_CW, 'turn-cw');
    row.append(turnCcw, iso, turnCw);
    root.appendChild(row);
    return {
        root, svg, backdrop, center, centerTitle, turnCcw, iso, turnCw,
        balls, last: new Map(), order: '',
    };
}
interface DragState {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    ball: GizmoAxisId | null;
    center: boolean;
    orbiting: boolean;
}
export class OrientationGizmoHud {
    readonly root: HTMLDivElement;
    private readonly hud: Hud;
    private readonly host: OrientationGizmoHost;
    private balls: GizmoBallLayout[] = [];
    private hover: {
        over: boolean;
        ball: string | null;
        center: boolean;
    } = { over: false, ball: null, center: false };
    private readonly engaged = { pointer: false, focus: false };
    private drag: DragState | null = null;
    private readonly off: (() => void)[] = [];
    constructor(container: Node, host: OrientationGizmoHost, placement: OrientationGizmoPlacement = {}) {
        this.host = host;
        const hud = createHud(placement);
        this.hud = hud;
        this.root = hud.root;
        container.appendChild(hud.root);
        const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | SVGElement, type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
            el.addEventListener(type, fn as EventListener);
            this.off.push(() => el.removeEventListener(type, fn as EventListener));
        };
        const local = (e: PointerEvent) => {
            const r = hud.svg.getBoundingClientRect();
            return { x: e.clientX - r.left - HALF, y: e.clientY - r.top - HALF };
        };
        const setHover = (over: boolean, ball: string | null, center = false) => {
            this.hover = { over, ball, center };
        };
        on(hud.svg, 'pointerdown', (e) => {
            if (e.button !== 0)
                return;
            e.preventDefault();
            e.stopPropagation();
            const p = local(e);
            const center = hitsOrientationGizmoCenter(p.x, p.y);
            const hit = center ? null : pickOrientationGizmoBall(this.balls, p.x, p.y);
            this.drag = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                lastX: e.clientX,
                lastY: e.clientY,
                ball: hit ? { axis: hit.axis, sign: hit.sign } : null,
                center,
                orbiting: false,
            };
            hud.svg.setPointerCapture?.(e.pointerId);
            this.update();
        });
        on(hud.svg, 'pointermove', (e) => {
            const drag = this.drag;
            if (!drag || drag.pointerId !== e.pointerId) {
                const p = local(e);
                const inside = p.x * p.x + p.y * p.y <= ORIENTATION_GIZMO_BACKDROP_PX ** 2;
                const center = inside && hitsOrientationGizmoCenter(p.x, p.y);
                const hit = inside && !center ? pickOrientationGizmoBall(this.balls, p.x, p.y) : null;
                setHover(inside, hit ? gizmoAxisKey(hit) : null, center);
                this.update();
                return;
            }
            if (!drag.orbiting) {
                const travel = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
                if (travel < ORIENTATION_GIZMO_CLICK_SLOP_PX)
                    return;
                drag.orbiting = true;
                hud.backdrop.style.cursor = 'grabbing';
                setHover(true, null);
            }
            const target = host.target();
            if (target) {
                host.moveCamera(orbitCameraPosition(host.position(), target, e.clientX - drag.lastX, e.clientY - drag.lastY));
            }
            drag.lastX = e.clientX;
            drag.lastY = e.clientY;
        });
        on(hud.svg, 'pointerup', (e) => {
            const drag = this.drag;
            if (!drag || drag.pointerId !== e.pointerId)
                return;
            this.drag = null;
            hud.backdrop.style.cursor = 'grab';
            if (hud.svg.hasPointerCapture?.(e.pointerId))
                hud.svg.releasePointerCapture(e.pointerId);
            this.update();
            if (drag.orbiting)
                return;
            if (drag.center) {
                host.toggleProjection();
                return;
            }
            if (!drag.ball)
                return;
            const target = host.target();
            const viewDir = target
                ? new Vector3().subVectors(host.position(), target).normalize()
                : new Vector3(0, 0, 1).applyQuaternion(host.quaternion());
            host.requestView(presetForGizmoClick(drag.ball, viewDir, host.ccsToWcs()));
        });
        on(hud.svg, 'pointercancel', (e) => {
            if (this.drag?.pointerId !== e.pointerId)
                return;
            this.drag = null;
            hud.backdrop.style.cursor = 'grab';
        });
        on(hud.svg, 'pointerleave', () => {
            if (!this.drag) {
                setHover(false, null);
                this.update();
            }
        });
        on(hud.svg, 'contextmenu', (e) => e.preventDefault());
        const turn = (sense: 1 | -1) => {
            const target = host.target();
            if (!target)
                return;
            const next = turnViewQuarter(host.position(), target, sense);
            const landed = presetMatchingViewDir(new Vector3().subVectors(next, target).normalize(), host.ccsToWcs());
            if (landed === 'front' || landed === 'back' || landed === 'left' || landed === 'right') {
                host.requestView(landed);
                return;
            }
            host.moveCamera(next);
        };
        on(hud.turnCcw, 'click', () => turn(-1));
        on(hud.turnCw, 'click', () => turn(1));
        on(hud.iso, 'click', () => host.requestView('iso'));
        on(hud.root, 'pointerover', () => { this.engaged.pointer = true; this.update(); });
        on(hud.root, 'pointerout', (e) => {
            if (!hud.root.contains(e.relatedTarget as Node | null)) {
                this.engaged.pointer = false;
                this.update();
            }
        });
        on(hud.root, 'focusin', (e) => {
            this.engaged.focus = (e.target as Element).matches(':focus-visible');
            this.update();
        });
        on(hud.root, 'focusout', (e) => {
            if (!hud.root.contains(e.relatedTarget as Node | null)) {
                this.engaged.focus = false;
                this.update();
            }
        });
        if (placement.stopViewEvents)
            for (const t of ['wheel', 'dblclick'] as const)
                on(hud.root, t, (e) => e.stopPropagation());
        this.update();
    }
    update(): void {
        const h = this.hud;
        const balls = layoutOrientationGizmo(this.host.quaternion(), this.host.ccsToWcs());
        this.balls = balls;
        const hover = this.hover;
        const backdropOpacity = hover.over || this.drag ? '0.07' : '0';
        if (h.last.get('backdrop.opacity') !== backdropOpacity) {
            h.last.set('backdrop.opacity', backdropOpacity);
            h.backdrop.style.fillOpacity = backdropOpacity;
        }
        const engaged = this.engaged.pointer || this.engaged.focus || this.drag !== null;
        const rootOpacity = engaged ? '1' : String(ORIENTATION_GIZMO_IDLE_OPACITY);
        if (h.last.get('root.opacity') !== rootOpacity) {
            h.last.set('root.opacity', rootOpacity);
            h.root.style.opacity = rootOpacity;
        }
        const perspective = this.host.perspective();
        const centerVisible = hover.over ? 'visible' : 'hidden';
        if (h.last.get('center.visible') !== centerVisible) {
            h.last.set('center.visible', centerVisible);
            h.center.style.visibility = centerVisible;
        }
        setFill(h, 'center.fill', h.center, perspective !== hover.center ? INK : PAPER);
        const centerTitle = perspective ? 'Switch to parallel projection' : 'Switch to perspective';
        if (h.last.get('center.title') !== centerTitle) {
            h.last.set('center.title', centerTitle);
            h.centerTitle.textContent = centerTitle;
        }
        for (const b of balls) {
            const key = gizmoAxisKey(b);
            const els = h.balls.get(key)!;
            const x = b.x.toFixed(2);
            const y = b.y.toFixed(2);
            setAttr(h, `${key}.cx`, els.disc, 'cx', x);
            setAttr(h, `${key}.cy`, els.disc, 'cy', y);
            setAttr(h, `${key}.tx`, els.label, 'x', x);
            setAttr(h, `${key}.ty`, els.label, 'y', y);
            if (els.stem) {
                setAttr(h, `${key}.x2`, els.stem, 'x2', x);
                setAttr(h, `${key}.y2`, els.stem, 'y2', y);
            }
            const hovered = hover.ball === key;
            const fade = 0.45 + 0.55 * ((b.depth + 1) / 2);
            setAttr(h, `${key}.opacity`, els.group, 'opacity', (hovered ? 1 : fade).toFixed(2));
            const filled = (b.sign > 0) !== hovered;
            setFill(h, `${key}.disc`, els.disc, filled ? INK : PAPER);
            setFill(h, `${key}.ink`, els.label, filled ? PAPER : INK);
            if (b.sign < 0)
                setAttr(h, `${key}.label`, els.label, 'visibility', hovered ? 'visible' : 'hidden');
        }
        const order = balls.map(gizmoAxisKey).join(',');
        if (order !== h.order) {
            h.order = order;
            for (const b of balls)
                h.svg.appendChild(h.balls.get(gizmoAxisKey(b))!.group);
            h.svg.appendChild(h.center);
        }
    }
    dispose(): void {
        for (const f of this.off)
            f();
        this.hud.root.remove();
        this.drag = null;
    }
}
