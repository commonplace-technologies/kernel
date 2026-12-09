/**
 * The eager seam of `ArcCurvedHost.ts` (an arc drawn on a curved wall,
 * ADR-108 Layer 4): the Arc tools load it when they activate and the Arc
 * verbs before they run, and both read it at commit. Until it has loaded
 * an arc is drawn as a 3D arc, as before.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { kernelPart } from '../kernelPart';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { VerbNoticeSink } from '../verbs/VerbNotice';

type ArcCurvedHostModule = typeof import('./ArcCurvedHost');

/**
 * A curved-wall arc the plan accepted, with the module that commits it.
 * @internal
 */
export interface ArcOnCurvedWall {
    module: ArcCurvedHostModule;
    plan: Extract<ReturnType<ArcCurvedHostModule['planArcOnCurvedWall']>, { ok: true }>;
}

let loaded: ArcCurvedHostModule | null = null;

/**
 * Load (once) the curved-wall arc and the developed-arc evaluator it reads.
 * @internal
 */
export const loadArcCurvedHost = kernelPart('arc-curved-host', async () => {
    await loadDevelopedArcEvaluator();
    const mod = await import('./ArcCurvedHost');
    loaded = mod;
    return mod;
});

/**
 * The loaded module, or `null` (and the load started).
 * @internal
 */
export function arcCurvedHostOrNull(): ArcCurvedHostModule | null {
    if (!loaded) void loadArcCurvedHost().catch(() => undefined);
    return loaded;
}

/**
 * The plan for an arc through three local points when they all lie on one
 * curved wall (see `ArcCurvedHost.planArcOnCurvedWall`); a fallback goes
 * to `notify` as a warning (`arc.curved-wall.<reason>`, the message
 * prefixed with `toolName`) and returns `null` (the 3D arc is drawn).
 * `null` too when the points are not on a curved wall, or the module has
 * not loaded.
 * @internal
 */
export function planArcOnCurvedWall(
    mesh: HalfEdgeMesh,
    start: Vector3,
    through: Vector3,
    end: Vector3,
    toolName: string,
    notify: VerbNoticeSink,
): ArcOnCurvedWall | null {
    const mod = arcCurvedHostOrNull();
    if (!mod) return null;
    const plan = mod.planArcOnCurvedWall(mesh, start, through, end);
    if (!plan) return null;
    if (!plan.ok) {
        notify({ level: 'warning', code: `arc.curved-wall.${plan.reason}`, message: `${toolName}: ${plan.message}` });
        return null;
    }
    return { module: mod, plan };
}
