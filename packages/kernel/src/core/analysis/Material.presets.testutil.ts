/**
 * The starter material libraries under `materials/`, read for tests. The
 * kernel ships no presets (2026-12-01: materials are presets in
 * external libraries); tests take theirs from the same files a host does.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateMaterialLibrary, sheetStockFromMaterial, type MaterialSpec } from './Material';
import type { SheetStock } from './SheetStock';

const LIBRARIES = ['plywood', 'sheet-metal', 'membrane', 'fabric', 'paper', 'plastics'] as const;

/**
 * Every entry of the library `materials/<name>.json`; throws on an unreadable entry.
 * @internal
 */
function libraryMaterials(name: string): readonly MaterialSpec[] {
    let json: unknown;
    try {
        json = JSON.parse(readFileSync(resolve(__dirname, `../../../../../materials/${name}.json`), 'utf8'));
    } catch {
        return [];
    }
    const { materials, errors } = validateMaterialLibrary(json);
    if (errors.length > 0) throw new Error(`materials/${name}.json: ${JSON.stringify(errors)}`);
    return materials;
}

/**
 * The starter material with this id, from any library.
 * @internal
 */
export function presetMaterial(id: string): MaterialSpec {
    for (const name of LIBRARIES) {
        const m = libraryMaterials(name).find((x) => x.id === id);
        if (m) return m;
    }
    throw new Error(`No starter material '${id}'.`);
}

/**
 * The starter sheet material with this id, as a sheet stock.
 * @internal
 */
export function presetStock(id: string): SheetStock {
    const s = sheetStockFromMaterial(presetMaterial(id));
    if (!s.ok) throw new Error(s.error.message);
    return s.stock;
}

/**
 * Every starter sheet stock (the plywood and sheet-metal libraries).
 * @internal
 */
export function presetStocks(): SheetStock[] {
    return [...libraryMaterials('plywood'), ...libraryMaterials('sheet-metal')].map((m) => {
        const s = sheetStockFromMaterial(m);
        if (!s.ok) throw new Error(s.error.message);
        return s.stock;
    });
}
