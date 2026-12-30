// The kernel's half of a LandXML read: each surface's triangles built and
// checked by the kernel's checked import (as an IFC terrain's are), each
// placed by a matrix in the file's frame.

import { buildCheckedThreeDm, checkThreeDm, IFC_MAX_EXTENT_METERS, IMPORT_MIN_EXTENT_METERS, modelOf } from '@commonplace-technologies/kernel/step-support';
import type { ImportIR, LedgerEntry, Model } from '@commonplace-technologies/kernel/step-support';
import type { SurfaceRead } from './landXmlRead';

/**
 * A surface built: its model in its own frame, and the column-major matrix placing it.
 * @internal
 */
export interface SurfaceBuilt {
    readonly name: string;
    /** The surface as read. */
    readonly read: SurfaceRead;
    readonly model: Model;
    readonly matrix: readonly number[];
}

/**
 * Build the surfaces read; those that did not build are left out, with the build's ledger saying why.
 * @internal
 */
export function buildSurfaces(surfaces: readonly SurfaceRead[], precision: number): { built: SurfaceBuilt[]; ledger: LedgerEntry[]; failed: string[] } {
    const definitions = surfaces.flatMap((s) => (s.definition ? [s.definition] : []));
    if (!definitions.length) return { built: [], ledger: [], failed: [] };
    const ir: ImportIR = { irVersion: 1, units: { unit: 'm', basis: 'LandXML Units' }, format: 'LandXML 1.2', definitions, instances: [], notLoaded: [] };
    const checked = checkThreeDm(ir, precision, [IMPORT_MIN_EXTENT_METERS, IFC_MAX_EXTENT_METERS]);
    const result = buildCheckedThreeDm(checked, { objects: 'LandXML surfaces' });
    const byId = new Map((result.built ?? []).map((b) => [b.id, b]));
    const built: SurfaceBuilt[] = [];
    const failed: string[] = [];
    for (const s of surfaces) {
        if (!s.definition) continue;
        const b = byId.get(s.definition.id);
        if (b?.status === 'built' && b.mesh) {
            built.push({ name: s.name, read: s, model: modelOf(b.mesh), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, s.at[0], s.at[1], s.at[2], 1] });
        } else failed.push(s.name);
    }
    return { built, ledger: result.ledger, failed };
}
