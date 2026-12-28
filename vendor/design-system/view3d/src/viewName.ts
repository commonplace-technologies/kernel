import { VIEW_PRESETS, normalize, sub, type OrbitCamera, type ViewPresetName } from './orbitCamera';
export const VIEW_NAME_LABELS: Readonly<Record<ViewPresetName, string>> = Object.freeze({
    plan: 'Top', bottom: 'Bottom', front: 'Front', back: 'Back', left: 'Left', right: 'Right', iso: 'Iso',
});
export const VIEW_NAME_MENU: readonly ViewPresetName[] = Object.freeze(['front', 'right', 'plan', 'iso']);
export const FREE_VIEW_LABEL = 'View';
export const VIEW_NAME_TOLERANCE = (0.5 * Math.PI) / 180;
export function viewNameOf(cam: OrbitCamera, tolerance = VIEW_NAME_TOLERANCE): ViewPresetName | null {
    const dir = normalize(sub(cam.eye, cam.target));
    const cos = Math.cos(tolerance);
    for (const name of Object.keys(VIEW_PRESETS) as ViewPresetName[]) {
        const f = VIEW_PRESETS[name].from;
        if (dir[0] * f[0] + dir[1] * f[1] + dir[2] * f[2] >= cos)
            return name;
    }
    return null;
}
export function viewNameLabel(cam: OrbitCamera): string {
    const name = viewNameOf(cam);
    const base = name ? VIEW_NAME_LABELS[name] : FREE_VIEW_LABEL;
    return cam.projection === 'perspective' ? `${base} · Perspective` : base;
}
export interface ViewNameHost {
    label(): string;
    turnTo(name: ViewPresetName): void;
    projection?(): 'parallel' | 'perspective';
    toggleProjection?(): void;
}
export const VIEW_NAME_TARGET_PX = 24;
export class ViewNameHud {
    readonly root: HTMLElement;
    private readonly button: HTMLButtonElement;
    private readonly menu: HTMLElement;
    private shown = '';
    private projectionItem: HTMLButtonElement | null = null;
    private readonly outside: (e: PointerEvent) => void;
    private readonly view: ViewNameHost;
    constructor(host: HTMLElement, view: ViewNameHost, place: {
        top: number;
        inset: number;
        side: 'left' | 'right';
    } = { top: 8, inset: 8, side: 'right' }) {
        this.view = view;
        const root = document.createElement('div');
        root.setAttribute('data-view-name', '');
        Object.assign(root.style, {
            position: 'absolute', zIndex: '1',
            top: `${place.top}px`, [place.side]: `${place.inset}px`,
            display: 'flex', flexDirection: 'column', alignItems: place.side === 'right' ? 'flex-end' : 'flex-start',
            font: '400 11px/1 var(--font-sans, sans-serif)', letterSpacing: '0.08em', textTransform: 'uppercase',
            color: 'var(--text-color)', userSelect: 'none',
        } satisfies Partial<CSSStyleDeclaration>);
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        Object.assign(button.style, targetStyle());
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        Object.assign(menu.style, {
            marginTop: '4px', background: 'var(--bg-color, #fff)', border: 'var(--rule-hair, 1px) solid var(--border-color, currentColor)',
            flexDirection: 'column', minWidth: '72px',
        } satisfies Partial<CSSStyleDeclaration>);
        menu.hidden = true;
        menu.style.display = 'none';
        for (const name of VIEW_NAME_MENU) {
            const item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'menuitem');
            item.textContent = VIEW_NAME_LABELS[name];
            Object.assign(item.style, targetStyle(), { justifyContent: 'flex-start', width: '100%' });
            item.addEventListener('click', () => { this.close(); view.turnTo(name); });
            menu.append(item);
        }
        if (view.projection && view.toggleProjection) {
            const toggle = view.toggleProjection;
            const item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'menuitem');
            item.setAttribute('data-view-projection', '');
            Object.assign(item.style, targetStyle(), { justifyContent: 'flex-start', width: '100%', borderTop: 'var(--rule-hair, 1px) solid var(--border-color, currentColor)' });
            item.addEventListener('click', () => { this.close(); toggle(); });
            menu.append(item);
            this.projectionItem = item;
        }
        button.addEventListener('click', () => (menu.hidden ? this.open() : this.close()));
        this.outside = (e: PointerEvent) => { if (!this.menu.hidden && !root.contains(e.target as Node))
            this.close(); };
        document.addEventListener('pointerdown', this.outside, true);
        root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) {
            e.stopPropagation();
            this.close();
            button.focus();
        } });
        for (const t of ['pointerdown', 'wheel', 'dblclick'] as const)
            root.addEventListener(t, (e) => e.stopPropagation());
        root.append(button, menu);
        host.append(root);
        this.root = root;
        this.button = button;
        this.menu = menu;
        this.update();
    }
    update(): void {
        if (this.projectionItem && this.view.projection)
            this.projectionItem.textContent = this.view.projection() === 'parallel' ? 'Perspective' : 'Parallel';
        const label = this.view.label();
        if (label === this.shown)
            return;
        this.shown = label;
        this.button.textContent = label;
        this.button.setAttribute('aria-label', `View: ${label}. Choose a view`);
    }
    open(): void {
        this.menu.hidden = false;
        this.menu.style.display = 'flex';
        this.button.setAttribute('aria-expanded', 'true');
        this.menu.querySelector<HTMLButtonElement>('button')?.focus();
    }
    close(): void {
        this.menu.hidden = true;
        this.menu.style.display = 'none';
        this.button.setAttribute('aria-expanded', 'false');
    }
    get isOpen(): boolean {
        return !this.menu.hidden;
    }
    dispose(): void {
        document.removeEventListener('pointerdown', this.outside, true);
        this.root.remove();
    }
}
function targetStyle(): Partial<CSSStyleDeclaration> {
    return {
        minHeight: `${VIEW_NAME_TARGET_PX}px`, minWidth: `${VIEW_NAME_TARGET_PX}px`, padding: '0 8px',
        display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
        border: '0', background: 'transparent', color: 'inherit', font: 'inherit', letterSpacing: 'inherit',
        textTransform: 'inherit', cursor: 'pointer',
    };
}
