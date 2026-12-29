/**
 * The `.3dm` import as the reader's tests drive it: rhino3dm, the import
 * checker and the build, with every stage's output kept (`read3dm` keeps
 * only the bodies). Ported with the tests from Modeler's
 * `importThreeDm.ts`; the header check is `isThreeDm`.
 */
import { buildCheckedThreeDm, checkThreeDm, loadShellEvaluator } from '../../kernel/src/core/io/generated-import/checkedImport';
import type { CheckedThreeDm, OracleCheckedThreeDm } from '../../kernel/src/core/io/generated-import/checkedImport';
import type { BuiltDefinition } from '../../kernel/src/core/io/generated-import/buildFromImportIR';
import type { ImportIR } from '../../kernel/src/core/io/generated-import/ImportIR';
import type { LedgerEntry } from '../../kernel/src/core/io/generated-import/ledger';
import type { OracleReport } from '../../kernel/src/core/io/generated-import/oracle';
import { readThreeDm, type ThreeDmStats } from './rhino3dmReader';
import { isThreeDm } from './threeDmRead';

/**
 * What a test sees of an import.
 * @internal
 */
export interface ThreeDmImport {
    stage: 'gate' | 'sandbox' | 'oracle' | 'checked' | 'built';
    ir?: ImportIR;
    oracle?: OracleReport;
    built?: BuiltDefinition[];
    ledger: LedgerEntry[];
    stats?: ThreeDmStats;
}

/**
 * Check a `.3dm` IR at the file's tolerance and build what passes, open sheets included.
 * @internal
 */
export function checkAndBuildThreeDm(read: ImportIR, absoluteTolerance: number, stats?: ThreeDmStats): CheckedThreeDm {
    return buildCheckedThreeDm(checkThreeDm(read, absoluteTolerance), { stats });
}

/**
 * The reading half: rhino3dm and the checker, nothing built.
 * @internal
 */
export async function readThreeDmFile(bytes: Uint8Array): Promise<{ stage: ThreeDmImport['stage']; ir?: ImportIR; stats?: ThreeDmStats; absoluteTolerance?: number; checked?: OracleCheckedThreeDm }> {
    if (!isThreeDm(bytes)) return { stage: 'gate' };
    let read;
    try { read = await readThreeDm(bytes); } catch { return { stage: 'sandbox' }; }
    const { ir, absoluteTolerance, stats } = read;
    if (ir.definitions.some((d) => d.shells?.length)) await loadShellEvaluator();
    const checked = checkThreeDm(ir, absoluteTolerance);
    return { stage: checked.kept ? 'checked' : 'oracle', ir, stats, absoluteTolerance, checked };
}

/**
 * Read and build a `.3dm` file, keeping every stage's output.
 * @internal
 */
export async function importThreeDm(bytes: Uint8Array): Promise<ThreeDmImport> {
    const read = await readThreeDmFile(bytes);
    const { stage, ir, stats, checked } = read;
    if (stage !== 'checked' || !checked?.kept) return { stage, ir, stats, ledger: checked?.ledger ?? [], ...(checked ? { oracle: checked.oracle } : {}) };
    if (checked.kept.definitions.some((d) => d.shells?.length)) await loadShellEvaluator();
    const done = buildCheckedThreeDm(checked, { stats }) as Extract<CheckedThreeDm, { built: BuiltDefinition[] }>;
    return { stage: 'built', ir: done.kept, oracle: done.oracle, built: done.built, ledger: done.ledger, stats };
}
