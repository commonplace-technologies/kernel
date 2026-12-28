export const DISPLAY_STYLE_CONTRACT_VERSION = '0.8';
export const DISPLAY_STYLE_VERSION = 1;
export const CANONICAL_DISPLAY_STYLE_IDS = [
    'builtin-technical',
    'builtin-sketching',
    'builtin-cad',
    'builtin-diagrammatic',
] as const;
export type CanonicalDisplayStyleId = (typeof CANONICAL_DISPLAY_STYLE_IDS)[number];
export const DEFAULT_DISPLAY_STYLE_ID: CanonicalDisplayStyleId = 'builtin-technical';
export interface PenSetMm {
    readonly hair: number;
    readonly object: number;
    readonly frame: number;
}
export const TECHNICAL_PEN_SET: PenSetMm = Object.freeze({ hair: 0.18, object: 0.35, frame: 0.7 });
export const DIAGRAMMATIC_PEN_SET: PenSetMm = Object.freeze({ hair: 0.18, object: 0.5, frame: 0.7 });
export interface WobbleParams {
    readonly roughness: number;
    readonly resolution: number;
    readonly overshoot: number;
    readonly bow: number;
}
export const CANONICAL_WOBBLE: WobbleParams = Object.freeze({
    roughness: 0.15,
    resolution: 0.6,
    overshoot: 0.08,
    bow: 0.5,
});
export const PAPER_FACE_FLOOR = 0.88;
export const PAPER_FACE_KEY = 1 - PAPER_FACE_FLOOR;
export type FaceLaw = 'paper' | 'authored';
export type InkPolicy = 'mono' | 'entity';
export type EdgeTreatment = 'pen' | 'hairline';
export const HAIRLINE_CSS_PX = 1;
export interface DisplayStyleTokens {
    readonly field: '--bg-canvas';
    readonly paper: '--white';
    readonly ink: '--black';
    readonly construction: '--construction';
    readonly selection: '--canvas-selection';
    readonly gridMajor: '--grid-major';
    readonly gridMinor: '--grid-minor';
    readonly axes: readonly [
        '--axis-x',
        '--axis-y',
        '--axis-z'
    ];
    readonly categorical: readonly [
        '--cat-2',
        '--cat-3',
        '--cat-4',
        '--cat-5',
        '--cat-6',
        '--cat-7',
        '--cat-1',
        '--cat-8'
    ];
}
export const DISPLAY_STYLE_TOKENS: DisplayStyleTokens = Object.freeze({
    field: '--bg-canvas',
    paper: '--white',
    ink: '--black',
    construction: '--construction',
    selection: '--canvas-selection',
    gridMajor: '--grid-major',
    gridMinor: '--grid-minor',
    axes: Object.freeze(['--axis-x', '--axis-y', '--axis-z'] as const),
    categorical: Object.freeze([
        '--cat-2',
        '--cat-3',
        '--cat-4',
        '--cat-5',
        '--cat-6',
        '--cat-7',
        '--cat-1',
        '--cat-8',
    ] as const),
});
export interface DisplayStyle {
    readonly id: CanonicalDisplayStyleId;
    readonly name: 'Technical' | 'Sketching' | 'CAD' | 'Diagrammatic';
    readonly role: 'working' | 'presentation';
    readonly summary: string;
    readonly builtin: true;
    readonly version: typeof DISPLAY_STYLE_VERSION;
    readonly themeAware: true;
    readonly inkPolicy: InkPolicy;
    readonly edgeTreatment: EdgeTreatment;
    readonly pen: PenSetMm | null;
    readonly wobble: WobbleParams | null;
    readonly vertexEmphasis: boolean;
    readonly faces: FaceLaw;
    readonly shadows: false;
    readonly ambientOcclusion: false;
    readonly grid: boolean;
    readonly axes: boolean;
    readonly scaleBar: boolean;
    readonly construction: boolean;
    readonly tokens: DisplayStyleTokens;
}
function style(s: Omit<DisplayStyle, 'builtin' | 'version' | 'themeAware' | 'shadows' | 'ambientOcclusion' | 'tokens'>): DisplayStyle {
    return Object.freeze({
        ...s,
        builtin: true as const,
        version: DISPLAY_STYLE_VERSION,
        themeAware: true as const,
        shadows: false as const,
        ambientOcclusion: false as const,
        tokens: DISPLAY_STYLE_TOKENS,
    });
}
export const TECHNICAL: DisplayStyle = style({
    id: 'builtin-technical',
    name: 'Technical',
    role: 'working',
    summary: 'Ink on paper at true pen weight. The working default.',
    inkPolicy: 'mono',
    edgeTreatment: 'pen',
    pen: TECHNICAL_PEN_SET,
    wobble: null,
    vertexEmphasis: true,
    faces: 'paper',
    grid: true,
    axes: true,
    scaleBar: true,
    construction: true,
});
export const SKETCHING: DisplayStyle = style({
    id: 'builtin-sketching',
    name: 'Sketching',
    role: 'working',
    summary: 'Ink on paper, drawn by hand. Unruled.',
    inkPolicy: 'mono',
    edgeTreatment: 'pen',
    pen: TECHNICAL_PEN_SET,
    wobble: CANONICAL_WOBBLE,
    vertexEmphasis: false,
    faces: 'paper',
    grid: false,
    axes: false,
    scaleBar: false,
    construction: true,
});
export const CAD: DisplayStyle = style({
    id: 'builtin-cad',
    name: 'CAD',
    role: 'working',
    summary: 'Each mark in its own color, at a one-pixel hairline.',
    inkPolicy: 'entity',
    edgeTreatment: 'hairline',
    pen: null,
    wobble: null,
    vertexEmphasis: false,
    faces: 'paper',
    grid: true,
    axes: true,
    scaleBar: true,
    construction: true,
});
export const DIAGRAMMATIC: DisplayStyle = style({
    id: 'builtin-diagrammatic',
    name: 'Diagrammatic',
    role: 'presentation',
    summary: 'Bold ink outlines over flat, unlit color. The work as an image.',
    inkPolicy: 'mono',
    edgeTreatment: 'pen',
    pen: DIAGRAMMATIC_PEN_SET,
    wobble: null,
    vertexEmphasis: false,
    faces: 'authored',
    grid: false,
    axes: false,
    scaleBar: false,
    construction: false,
});
export const DISPLAY_STYLES: readonly DisplayStyle[] = Object.freeze([
    TECHNICAL,
    SKETCHING,
    CAD,
    DIAGRAMMATIC,
]);
export function isCanonicalDisplayStyleId(id: unknown): id is CanonicalDisplayStyleId {
    return typeof id === 'string' && (CANONICAL_DISPLAY_STYLE_IDS as readonly string[]).includes(id);
}
export function canonicalDisplayStyle(id: unknown): DisplayStyle | undefined {
    return DISPLAY_STYLES.find((s) => s.id === id);
}
export function penMmToCssPx(mm: number): number {
    return (mm * 96) / 25.4;
}
export function objectStrokeCssPx(s: DisplayStyle): number {
    return s.pen ? penMmToCssPx(s.pen.object) : HAIRLINE_CSS_PX;
}
