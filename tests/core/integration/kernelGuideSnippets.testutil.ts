/**
 * Runs the TypeScript snippets of a kernel guide (docs/kernel/*.md) through
 * the kernel package's own entry, so a change that breaks a guide's code
 * breaks a test. A guide's first ```ts block is its preamble (imports and
 * the empty model); each `## ` section's blocks then run, in order, after a
 * fresh copy of the preamble. Every verb a snippet calls is recorded, so a
 * test can require that each one committed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import * as kernel from '../../../packages/kernel/src/kernel/index';

/**
 * One section of a guide: its heading and its code, preamble excluded.
 * @internal
 */
export interface GuideSection {
    heading: string;
    code: string;
}

/**
 * What running a section did.
 * @internal
 */
export interface SectionRun {
    /** Each verb call: its name and whether it committed. */
    calls: { verb: string; ok: boolean; code?: string }[];
    /** The bindings the preamble made (`model`, or `mesh` and `ctx`; `q`), and anything the code returned. */
    scope: Record<string, unknown>;
}

const ROOT = join(__dirname, '../../..');

/**
 * The guide's preamble and its sections with code.
 * @internal
 */
export function guideSections(file: string): { preamble: string; sections: GuideSection[] } {
    const text = readFileSync(join(ROOT, file), 'utf8');
    const blocks: { heading: string; code: string }[] = [];
    let heading = '';
    for (const part of text.split(/^(## .*)$/m)) {
        if (part.startsWith('## ')) { heading = part.slice(3).trim(); continue; }
        for (const m of part.matchAll(/```ts\n([\s\S]*?)```/g)) blocks.push({ heading, code: m[1] });
    }
    const [first, ...rest] = blocks;
    const sections: GuideSection[] = [];
    for (const b of rest) {
        const last = sections[sections.length - 1];
        if (last && last.heading === b.heading) last.code += `\n{\n${b.code}\n}\n`;
        else sections.push({ heading: b.heading, code: `{\n${b.code}\n}\n` });
    }
    return { preamble: first.code, sections };
}

const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>;

/** `kernel`, with every function that resolves to a verb result recorded in `calls`. */
function recorded(calls: SectionRun['calls']): Record<string, unknown> {
    const wrap = (name: string, fn: (...a: unknown[]) => unknown) => (...args: unknown[]) => {
        const out = fn(...args);
        if (out instanceof Promise) {
            return out.then((r: unknown) => {
                if (r && typeof r === 'object' && 'ok' in r && 'created' in r) {
                    const v = r as { ok: boolean; error?: { code: string } };
                    calls.push({ verb: name, ok: v.ok, code: v.error?.code });
                }
                return r;
            });
        }
        return out;
    };
    const k: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(kernel)) {
        if (name === 'draw') {
            k.draw = Object.fromEntries(Object.entries(value as Record<string, (...a: unknown[]) => unknown>).map(([m, f]) => [m, wrap(`draw.${m}`, f)]));
        } else if (typeof value === 'function' && !/^[A-Z]/.test(name)) {
            k[name] = wrap(name, value as (...a: unknown[]) => unknown);
        } else {
            k[name] = value;
        }
    }
    return k;
}

/**
 * Run one section after the preamble, with the kernel package in scope.
 * @internal
 */
export async function runSection(preamble: string, section: GuideSection): Promise<SectionRun> {
    const calls: SectionRun['calls'] = [];
    // Imports become bindings of the recorded kernel; everything else runs as written.
    const body = (preamble + '\n' + section.code)
        .replace(/import\s*\{([\s\S]*?)\}\s*from\s*'@commonplace-technologies\/kernel';/g, 'const {$1} = kernel;')
        + '\nreturn { model: typeof model === "undefined" ? undefined : model, mesh: typeof mesh === "undefined" ? undefined : mesh, ctx: typeof ctx === "undefined" ? undefined : ctx, q: typeof q === "undefined" ? undefined : q };';
    const js = transformSync(`async function run(kernel: any) {\n${body}\n}`, { loader: 'ts' }).code;
    const scope = await new AsyncFunction('kernel', `${js}\nreturn run(kernel);`)(recorded(calls)) as Record<string, unknown>;
    return { calls, scope };
}
