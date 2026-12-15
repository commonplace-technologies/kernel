/**
 * The ledger of an import that got as far as the builder, shared by every
 * reader (`checkedImport.ts`, `stepBodies.ts`).
 * Its own module so a reader's chunk does not carry the QuickJS sandbox.
 * @internal
 */

import type { BuiltDefinition } from './buildFromImportIR';
import { METERS_PER_UNIT, type ImportIR, type ImportLengthUnit } from './ImportIR';
import type { LedgerEntry } from './ledger';
import type { OracleReport } from './oracle';
import type { Writable } from '../../math/Writable';

/**
 * The ledger of an import that got as far as the builder.
 * @internal
 */
export function buildLedger(ir: ImportIR, oracle: OracleReport, built: BuiltDefinition[]): Writable<LedgerEntry>[] {
    const L: Writable<LedgerEntry>[] = [];
    // Adapter: what the format means that the kernel has no place for.
    for (const e of ir.ledger ?? []) L.push({ stage: 'adapter', ...e });
    for (const n of ir.notLoaded) {
        if (n.count > 0) L.push({ stage: 'adapter', effect: 'lost', subject: n.what, count: n.count, reversible: 'from-source', detail: 'Present in the file, not read by this importer.' });
    }

    // Oracle: what was checked, and what could not be.
    const declared = oracle.checks.find((c) => c.id === 'declared-plane');
    if (declared?.status === 'pass') {
        L.push({ stage: 'oracle', effect: 'kept', subject: 'faces', count: oracle.stats.faces, reversible: 'exact',
            detail: 'Read exactly: every corner was checked against the plane the file itself stores for its face.' });
    } else {
        L.push({ stage: 'oracle', effect: 'assumed', subject: 'faces', count: oracle.stats.faces, reversible: 'from-source',
            detail: 'Checked for closure and flatness only; the file stores nothing to check the corner positions against.' });
    }

    // Build: units, merges, turns, refusals, and what the person gains.
    const unit = ir.units.unit as ImportLengthUnit;
    const units = Object.keys(METERS_PER_UNIT);
    L.push(unit === 'm'
        ? { stage: 'build', effect: 'kept', subject: 'units', reversible: 'exact', detail: `Meters, as the file states (${ir.units.basis}).`, choice: { id: 'units', options: units, chosen: unit } }
        : { stage: 'build', effect: 'changed', subject: 'units', reversible: 'exact', detail: `Read as ${unit} (${ir.units.basis}) and stored in meters.`, choice: { id: 'units', options: units, chosen: unit } });

    const ok = built.filter((b) => b.status === 'built');
    const src = ok.reduce((n, b) => n + b.sourceFaces, 0);
    const out = ok.reduce((n, b) => n + (b.builtFaces ?? 0), 0);
    if (src !== out) {
        L.push({ stage: 'build', effect: 'changed', subject: 'faces', count: src, reversible: 'from-source',
            detail: out < src
                ? `${src} faces in the file became ${out} faces: neighbors lying in one plane were joined.`
                : `${src} faces in the file became ${out} faces: faces the file holds as one were divided.` });
    }
    // The weld band of each part (ADR-041 amendment 2026-10-20): the band the oracle judged by.
    const welds = ok.filter((b) => b.weldBand !== undefined);
    if (welds.length) {
        const m = (x: number) => `${x.toPrecision(2)} m`;
        const lo = welds.reduce((x, b) => Math.min(x, b.weldBand!), Infinity), hi = welds.reduce((x, b) => Math.max(x, b.weldBand!), 0);
        const each = welds.slice(0, 3).map((b) => `${b.name} ${m(b.weldBand!)}`).join(', ') + (welds.length > 3 ? ', …' : '');
        const band = `the larger of the source's tolerance and a billionth of the part's size: ${lo === hi ? m(lo) : `${m(lo)} to ${m(hi)} (${each})`}`;
        const welded = welds.reduce((n, b) => n + (b.weldedPoints ?? 0), 0);
        L.push(welded
            ? { stage: 'build', effect: 'changed', subject: 'corners', count: welded, reversible: 'from-source',
                detail: `Lay within the weld band of another corner and were joined to it; the band is ${band}.` }
            : { stage: 'build', effect: 'kept', subject: 'corners', reversible: 'exact',
                detail: `No corner was moved: no two distinct corners lay within the weld band, ${band}.` });
    }
    const flipped = ok.reduce((n, b) => n + (b.flippedFaces ?? 0), 0);
    if (flipped) L.push({ stage: 'build', effect: 'changed', subject: 'faces', count: flipped, reversible: 'from-source', detail: 'Turned over so each part faces one way.' });
    const inverted = ok.filter((b) => b.shellInverted).length;
    if (inverted) L.push({ stage: 'build', effect: 'changed', subject: 'parts', count: inverted, reversible: 'from-source', detail: 'Were inside out and were turned right side out.' });

    const refusedBy = new Map<string, BuiltDefinition[]>();
    for (const b of built) if (b.status === 'refused') refusedBy.set(b.reason!, [...(refusedBy.get(b.reason!) ?? []), b]);
    const WHY: Record<string, string> = {
        'open-shell': 'they are open surfaces, and this importer builds closed solids only for now',
        'non-manifold-edge': 'an edge is shared by more than two faces',
        'non-orientable': 'their faces cannot all be made to face one way',
        'pinched-opening': 'an opening in them passes through one corner twice',
        'triangulation-failed': 'their faces could not be filled',
        validator: 'the result did not pass the model checker',
        empty: 'they have no faces',
    };
    for (const [reason, bs] of refusedBy) {
        L.push({ stage: 'build', effect: 'lost', subject: 'parts', count: bs.length, reversible: 'from-source',
            detail: `Not built (${bs.slice(0, 3).map((b) => b.name).join(', ')}${bs.length > 3 ? ', …' : ''}): ${WHY[reason] ?? reason}.` });
    }
    const pieceLoss = new Map<string, number>();
    for (const b of ok) for (const p of b.refusedPieces ?? []) pieceLoss.set(p.reason, (pieceLoss.get(p.reason) ?? 0) + p.faces);
    for (const [reason, faces] of pieceLoss) {
        L.push({ stage: 'build', effect: 'lost', subject: 'faces', count: faces, reversible: 'from-source',
            detail: `Left out of parts that were otherwise built: ${WHY[reason] ?? reason}.` });
    }
    const nurbs = ok.reduce((n, b) => n + (b.nurbsFaces ?? 0), 0);
    if (nurbs) L.push({ stage: 'build', effect: 'kept', subject: 'NURBS faces', count: nurbs, reversible: 'exact',
        detail: 'Built exactly, each from its surface\'s own control points, weights and knots, and checked.' });
    const shells = ok.reduce((n, b) => n + (b.shells ?? 0), 0);
    if (shells) L.push({ stage: 'build', effect: 'kept', subject: 'shells', count: shells, reversible: 'exact',
        detail: 'Built from their own topology: their faces share their edges, flat faces stay flat, NURBS faces stay exact, and each closes where it closed in the file.' });
    const facetedShells = built.reduce((n, b) => n + (b.facetedShells ?? 0), 0);
    if (facetedShells) L.push({ stage: 'build', effect: 'changed', subject: 'shells', count: facetedShells, reversible: 'from-source',
        detail: 'Were refused by the shell builder or the model checker, and came in whole as flat faces and facets instead.' });
    const lostShellFaces = built.reduce((n, b) => n + (b.lostFaces ?? 0), 0);
    if (lostShellFaces) L.push({ stage: 'build', effect: 'lost', subject: 'faces', count: lostShellFaces, reversible: 'from-source',
        detail: 'Were faces of shells that came in as flat faces and facets, but could not be cut into facets, and were left out.' });
    const lostSurfaces = ok.reduce((n, b) => n + (b.refusedSurfaces ?? 0), 0);
    if (lostSurfaces) L.push({ stage: 'build', effect: 'lost', subject: 'NURBS faces', count: lostSurfaces, reversible: 'from-source',
        detail: 'Were refused by the NURBS face builder or the model checker, and were left out.' });
    const cut = ok.reduce((n, b) => n + (b.cutEdges ?? 0), 0);
    if (cut) L.push({ stage: 'build', effect: 'changed', subject: 'edges', count: cut, reversible: 'from-source',
        detail: 'Were shared by more than two faces; the faces were separated there, each with its own edge.' });
    const soft = ok.reduce((n, b) => n + (b.softEdges ?? 0), 0);
    if (soft) L.push({ stage: 'build', effect: 'kept', subject: 'smooth edges', count: soft, reversible: 'exact',
        detail: 'Built as soft edges, so the faces either side read as one curved surface.' });
    const creases = ok.reduce((n, b) => n + (b.creases ?? 0), 0);
    if (creases) L.push({ stage: 'build', effect: 'kept', subject: 'creases', count: creases, reversible: 'exact',
        detail: 'Kept their mountain or valley assignment and fold angle as crease marks.' });
    const corners = ok.reduce((n, b) => n + (b.splitCorners ?? 0), 0);
    if (corners) L.push({ stage: 'build', effect: 'changed', subject: 'corners', count: corners, reversible: 'from-source',
        detail: 'Were points where separate pieces touched; each piece got its own corner.' });
    if (ok.length) {
        const sheets = ok.filter((b) => b.open).length;
        // Whether the parts can be edited is the placement's to say (a reference is read-only), not the build's.
        const one = ok.length === 1;
        L.push({ stage: 'build', effect: 'gained', subject: one ? 'part' : 'parts', count: ok.length, reversible: 'exact',
            detail: sheets
                ? `${one ? 'Is' : 'Are'} now geometry the kernel has checked (${ok.length - sheets} closed solid${ok.length - sheets === 1 ? '' : 's'}, ${sheets} with open surfaces).`
                : `${one ? 'Is now a closed solid' : 'Are now closed solids'} the kernel has checked.` });
        if (ir.instances.length === 0) {
            L.push({ stage: 'build', effect: 'assumed', subject: 'placement', reversible: 'exact',
                detail: 'No placements were read, so each part is placed once, at the origin.' });
        }
    }
    return L;
}
