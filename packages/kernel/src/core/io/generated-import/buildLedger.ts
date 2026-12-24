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
import { say, sentences, type MessageKey } from '../../messages/say';


/**
 * The ledger of an import that got as far as the builder.
 * @internal
 */
export function buildLedger(ir: ImportIR, oracle: OracleReport, built: BuiltDefinition[]): Writable<LedgerEntry>[] {
    const L: Writable<LedgerEntry>[] = [];
    // Adapter: what the format means that the kernel has no place for.
    for (const e of ir.ledger ?? []) L.push({ stage: 'adapter', ...e });
    for (const n of ir.notLoaded) {
        if (n.count > 0) L.push({ stage: 'adapter', effect: 'lost', subject: n.what, count: n.count, reversible: 'from-source', detail: sentences(say('ledger.read.not-read')) });
    }

    // Oracle: what was checked, and what could not be.
    const declared = oracle.checks.find((c) => c.id === 'declared-plane');
    if (declared?.status === 'pass') {
        L.push({ stage: 'oracle', effect: 'kept', subject: 'faces', count: oracle.stats.faces, reversible: 'exact',
            detail: sentences(say('ledger.read.planes-checked')) });
    } else {
        L.push({ stage: 'oracle', effect: 'assumed', subject: 'faces', count: oracle.stats.faces, reversible: 'from-source',
            detail: sentences(say('ledger.read.closure-checked')) });
    }

    // Build: units, merges, turns, refusals, and what the person gains.
    const unit = ir.units.unit as ImportLengthUnit;
    const units = Object.keys(METERS_PER_UNIT);
    L.push(unit === 'm'
        ? { stage: 'build', effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.read.units-meters', { basis: ir.units.basis })), choice: { id: 'units', options: units, chosen: unit } }
        : { stage: 'build', effect: 'changed', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.read.units-converted', { unit: `term.unit-${unit}`, basis: ir.units.basis })), choice: { id: 'units', options: units, chosen: unit } });

    const ok = built.filter((b) => b.status === 'built');
    const src = ok.reduce((n, b) => n + b.sourceFaces, 0);
    const out = ok.reduce((n, b) => n + (b.builtFaces ?? 0), 0);
    if (src !== out) {
        L.push({ stage: 'build', effect: 'changed', subject: 'faces', count: src, reversible: 'from-source',
            detail: sentences(say(out < src ? 'ledger.read.faces-joined' : 'ledger.read.faces-divided', { from: src, to: out })) });
    }
    // The weld band of each part (ADR-041 amendment 2026-10-20): the band the oracle judged by.
    const welds = ok.filter((b) => b.weldBand !== undefined);
    if (welds.length) {
        const m = (x: number) => `${x.toPrecision(2)} m`;
        const lo = welds.reduce((x, b) => Math.min(x, b.weldBand!), Infinity), hi = welds.reduce((x, b) => Math.max(x, b.weldBand!), 0);
        const parts = [...welds.slice(0, 3).map((b) => `${b.name} ${m(b.weldBand!)}`), ...(welds.length > 3 ? ['…'] : [])];
        const band = { range: lo === hi ? 'one' : 'range', low: m(lo), high: m(hi), parts };
        const welded = welds.reduce((n, b) => n + (b.weldedPoints ?? 0), 0);
        L.push(welded
            ? { stage: 'build', effect: 'changed', subject: 'corners', count: welded, reversible: 'from-source',
                detail: sentences(say('ledger.read.corners-welded', band)) }
            : { stage: 'build', effect: 'kept', subject: 'corners', reversible: 'exact',
                detail: sentences(say('ledger.read.corners-kept', band)) });
    }
    const flipped = ok.reduce((n, b) => n + (b.flippedFaces ?? 0), 0);
    if (flipped) L.push({ stage: 'build', effect: 'changed', subject: 'faces', count: flipped, reversible: 'from-source', detail: sentences(say('ledger.read.faces-turned')) });
    const inverted = ok.filter((b) => b.shellInverted).length;
    if (inverted) L.push({ stage: 'build', effect: 'changed', subject: 'parts', count: inverted, reversible: 'from-source', detail: sentences(say('ledger.read.parts-turned')) });

    const refusedBy = new Map<string, BuiltDefinition[]>();
    for (const b of built) if (b.status === 'refused') refusedBy.set(b.reason!, [...(refusedBy.get(b.reason!) ?? []), b]);
    for (const [reason, bs] of refusedBy) {
        L.push({ stage: 'build', effect: 'lost', subject: 'parts', count: bs.length, reversible: 'from-source',
            detail: sentences(say('ledger.read.parts-not-built', { parts: [...bs.slice(0, 3).map((b) => b.name), ...(bs.length > 3 ? ['…'] : [])], why: refusedTerm(reason) })) });
    }
    const pieceLoss = new Map<string, number>();
    for (const b of ok) for (const p of b.refusedPieces ?? []) pieceLoss.set(p.reason, (pieceLoss.get(p.reason) ?? 0) + p.faces);
    for (const [reason, faces] of pieceLoss) {
        L.push({ stage: 'build', effect: 'lost', subject: 'faces', count: faces, reversible: 'from-source',
            detail: sentences(say('ledger.read.faces-left-out', { why: refusedTerm(reason) })) });
    }
    const nurbs = ok.reduce((n, b) => n + (b.nurbsFaces ?? 0), 0);
    if (nurbs) L.push({ stage: 'build', effect: 'kept', subject: 'NURBS faces', count: nurbs, reversible: 'exact',
        detail: sentences(say('ledger.read.nurbs-exact')) });
    const shells = ok.reduce((n, b) => n + (b.shells ?? 0), 0);
    if (shells) L.push({ stage: 'build', effect: 'kept', subject: 'shells', count: shells, reversible: 'exact',
        detail: sentences(say('ledger.read.shells-exact')) });
    const facetedShells = built.reduce((n, b) => n + (b.facetedShells ?? 0), 0);
    if (facetedShells) L.push({ stage: 'build', effect: 'changed', subject: 'shells', count: facetedShells, reversible: 'from-source',
        detail: sentences(say('ledger.read.shells-faceted')) });
    const facetedFaces = built.reduce((n, b) => n + (b.facetedFaces ?? 0), 0);
    if (facetedFaces) L.push({ stage: 'build', effect: 'changed', subject: 'faceted faces', count: facetedFaces, reversible: 'from-source',
        detail: sentences(say('ledger.read.shell-faces-faceted')) });
    const lostShellFaces = built.reduce((n, b) => n + (b.lostFaces ?? 0), 0);
    if (lostShellFaces) L.push({ stage: 'build', effect: 'lost', subject: 'faces', count: lostShellFaces, reversible: 'from-source',
        detail: sentences(say('ledger.read.shell-faces-lost')) });
    const lostSurfaces = ok.reduce((n, b) => n + (b.refusedSurfaces ?? 0), 0);
    if (lostSurfaces) L.push({ stage: 'build', effect: 'lost', subject: 'NURBS faces', count: lostSurfaces, reversible: 'from-source',
        detail: sentences(say('ledger.read.nurbs-lost')) });
    const cut = ok.reduce((n, b) => n + (b.cutEdges ?? 0), 0);
    if (cut) L.push({ stage: 'build', effect: 'changed', subject: 'edges', count: cut, reversible: 'from-source',
        detail: sentences(say('ledger.read.edges-cut')) });
    const soft = ok.reduce((n, b) => n + (b.softEdges ?? 0), 0);
    if (soft) L.push({ stage: 'build', effect: 'kept', subject: 'smooth edges', count: soft, reversible: 'exact',
        detail: sentences(say('ledger.read.soft-edges')) });
    const creases = ok.reduce((n, b) => n + (b.creases ?? 0), 0);
    if (creases) L.push({ stage: 'build', effect: 'kept', subject: 'creases', count: creases, reversible: 'exact',
        detail: sentences(say('ledger.read.creases')) });
    const empty = ok.reduce((n, b) => n + (b.emptyFaces ?? 0), 0);
    if (empty) L.push({ stage: 'build', effect: 'lost', subject: 'faces', count: empty, reversible: 'from-source',
        detail: sentences(say('ledger.read.empty-face-pairs')) });
    const corners = ok.reduce((n, b) => n + (b.splitCorners ?? 0), 0);
    if (corners) L.push({ stage: 'build', effect: 'changed', subject: 'corners', count: corners, reversible: 'from-source',
        detail: sentences(say('ledger.read.corners-split')) });
    if (ok.length) {
        const sheets = ok.filter((b) => b.open).length;
        // Whether the parts can be edited is the placement's to say (a reference is read-only), not the build's.
        const one = ok.length === 1;
        L.push({ stage: 'build', effect: 'gained', subject: one ? 'part' : 'parts', count: ok.length, reversible: 'exact',
            detail: sheets
                ? sentences(say('ledger.read.parts-built#open', { parts: ok.length, solids: ok.length - sheets, sheets }))
                : sentences(say('ledger.read.parts-built', { parts: ok.length })) });
        if (ir.instances.length === 0) {
            L.push({ stage: 'build', effect: 'assumed', subject: 'placement', reversible: 'exact',
                detail: sentences(say('ledger.read.placed-at-origin')) });
        }
    }
    return L;
}

/** The refusal reasons the builder gives, each with its phrase. */
const REFUSED = new Set(['open-shell', 'non-manifold-edge', 'non-orientable', 'pinched-opening', 'encloses-nothing', 'triangulation-failed', 'validator', 'empty']);

/**
 * The phrase for why the builder refused a part or a piece: a
 * `term.import-refused-*` key (the model checker's, for a reason it
 * does not know).
 * @internal
 */
export function refusedTerm(reason: string): MessageKey {
    return `term.import-refused-${REFUSED.has(reason) ? reason : 'validator'}` as MessageKey;
}
