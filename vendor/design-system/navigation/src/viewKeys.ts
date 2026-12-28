export type ViewKeyCommand = 'pan-left' | 'pan-right' | 'pan-up' | 'pan-down' | 'orbit-left' | 'orbit-right' | 'orbit-up' | 'orbit-down' | 'zoom-in' | 'zoom-out' | 'fit';
export interface ViewKeyLike {
    readonly key: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
}
export const VIEW_KEY_PAN_FRACTION = 0.1;
export const VIEW_KEY_ORBIT_DEG = 15;
const ARROWS: Record<string, 'left' | 'right' | 'up' | 'down'> = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
};
export function viewKeyCommand(e: ViewKeyLike, flat: boolean): ViewKeyCommand | null {
    if (e.ctrlKey || e.metaKey || e.altKey)
        return null;
    const arrow = ARROWS[e.key];
    if (arrow)
        return flat || e.shiftKey ? `pan-${arrow}` : `orbit-${arrow}`;
    if (e.key === '+' || e.key === '=')
        return 'zoom-in';
    if (e.key === '-' || e.key === '_')
        return 'zoom-out';
    if (e.shiftKey && e.key.toLowerCase() === 'z')
        return 'fit';
    return null;
}
export interface ViewKeyAction {
    readonly id: string;
    readonly label: string;
    readonly command: ViewKeyCommand;
    readonly keys: string;
    readonly views: '2d+3d' | '3d';
}
export const VIEW_KEY_ACTIONS: readonly ViewKeyAction[] = Object.freeze([
    { id: 'view.pan.left', label: 'Pan Left', command: 'pan-left', keys: '←', views: '2d+3d' },
    { id: 'view.pan.right', label: 'Pan Right', command: 'pan-right', keys: '→', views: '2d+3d' },
    { id: 'view.pan.up', label: 'Pan Up', command: 'pan-up', keys: '↑', views: '2d+3d' },
    { id: 'view.pan.down', label: 'Pan Down', command: 'pan-down', keys: '↓', views: '2d+3d' },
    { id: 'view.orbit.left', label: 'Orbit Left', command: 'orbit-left', keys: '←', views: '3d' },
    { id: 'view.orbit.right', label: 'Orbit Right', command: 'orbit-right', keys: '→', views: '3d' },
    { id: 'view.orbit.up', label: 'Orbit Up', command: 'orbit-up', keys: '↑', views: '3d' },
    { id: 'view.orbit.down', label: 'Orbit Down', command: 'orbit-down', keys: '↓', views: '3d' },
    { id: 'view.zoom.in', label: 'Zoom In', command: 'zoom-in', keys: '+', views: '2d+3d' },
    { id: 'view.zoom.out', label: 'Zoom Out', command: 'zoom-out', keys: '−', views: '2d+3d' },
    { id: 'view.zoom.fit', label: 'Zoom to Fit', command: 'fit', keys: '⇧Z', views: '2d+3d' },
] as const);
export function viewActionKeys(action: ViewKeyAction, flat: boolean): string {
    return !flat && action.command.startsWith('pan-') ? `⇧${action.keys}` : action.keys;
}
