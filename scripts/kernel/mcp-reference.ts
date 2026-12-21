/**
 * Writes docs/kernel/MCP_TOOLS.md, the reference for every tool, resource
 * and prompt the kernel's MCP server offers, from what the server itself
 * lists (`tools/list`, `resources/list`, `prompts/list`), so the page
 * cannot fall behind the server. `--check` fails when the page differs
 * from what the server lists now.
 *
 *   npx tsx --tsconfig config/tsconfig.app.json scripts/kernel/mcp-reference.ts [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from '../../packages/kernel-mcp/src/server';
import { Scene } from '../../packages/kernel-mcp/src/scene';
import type { Session } from '../../packages/kernel-mcp/src/tools';

const OUT = 'docs/kernel/MCP_TOOLS.md';

type Schema = {
    type?: string | string[];
    description?: string;
    enum?: unknown[];
    const?: unknown;
    default?: unknown;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    minItems?: number;
    maxItems?: number;
    minLength?: number;
    pattern?: string;
    items?: Schema;
    prefixItems?: Schema[];
    properties?: Record<string, Schema>;
    required?: string[];
    anyOf?: Schema[];
    oneOf?: Schema[];
};

interface Listed {
    name: string;
    title: string;
    description: string;
    inputSchema: Schema;
    annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

function session(editable: boolean): Session {
    return {
        scene: new Scene(),
        path: 'scene',
        editable,
        save: async () => {},
        writeExport: async () => '',
        encodePng: async () => new Uint8Array(),
    };
}

async function list(editable: boolean, method: string): Promise<Record<string, unknown>> {
    const server = createServer(session(editable));
    const r = (await server.handle({ jsonrpc: '2.0', id: 1, method, params: {} })) as { result: Record<string, unknown> };
    return r.result;
}

const code = (v: unknown): string => `\`${typeof v === 'string' ? v : JSON.stringify(v)}\``;
const cell = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** A value's type in words: the JSON Schema read back into a short phrase. */
function typeOf(s: Schema): string {
    if (s.const !== undefined) return code(s.const);
    if (s.enum) return s.enum.map(code).join(', ');
    const union = s.anyOf ?? s.oneOf;
    if (union) return union.map(typeOf).join(' or ');
    if (s.prefixItems) {
        const parts = s.prefixItems.map(typeOf);
        return parts.every((p) => p === 'number') && parts.length === 3 ? '[x, y, z]' : `[${parts.join(', ')}]`;
    }
    switch (s.type) {
        case 'array': {
            const n = s.minItems !== undefined && s.maxItems === s.minItems ? `${s.minItems} × ` : '';
            const least = s.minItems !== undefined && s.maxItems !== s.minItems ? ` (at least ${s.minItems})` : '';
            return `${n}list of ${s.items ? typeOf(s.items) : 'values'}${least}`;
        }
        case 'object': return 'object';
        case 'integer': return `integer${range(s)}`;
        case 'number': return `number${range(s)}`;
        case 'string': return s.pattern ? 'string (a model name)' : 'string';
        case 'boolean': return 'boolean';
        default: return Array.isArray(s.type) ? s.type.join(' or ') : 'any';
    }
}

function range(s: Schema): string {
    const lo = s.exclusiveMinimum !== undefined ? `> ${s.exclusiveMinimum}` : s.minimum !== undefined ? `≥ ${s.minimum}` : '';
    const hi = s.exclusiveMaximum !== undefined ? `< ${s.exclusiveMaximum}` : s.maximum !== undefined ? `≤ ${s.maximum}` : '';
    return lo || hi ? `, ${[lo, hi].filter(Boolean).join(' and ')}` : '';
}

/** One row per field, nested fields as `field.sub`; each shape of a kind union names its kind before its fields. */
function rows(schema: Schema, prefix = '', required = true, when = ''): string[] {
    const out: string[] = [];
    const need = new Set(schema.required ?? []);
    for (const [field, s] of Object.entries(schema.properties ?? {})) {
        if (when && field === 'kind') continue;
        const name = `${prefix}${field}`;
        const isRequired = required && need.has(field) && s.default === undefined;
        const union = s.anyOf ?? s.oneOf;
        const branches = union?.filter((b) => b.type === 'object' || b.properties) ?? [];
        if (branches.length > 0) {
            const kinds = branches.map((b) => b.properties?.kind?.const).filter((k) => k !== undefined);
            out.push(row(name, `object, by \`kind\`: ${kinds.map(code).join(' or ')}`, isRequired, s, when));
            for (const b of branches) {
                const kind = b.properties?.kind?.const;
                out.push(...rows(b, `${name}.`, isRequired, kind !== undefined ? `When \`kind\` is ${code(kind)}: ` : ''));
            }
        } else if (s.type === 'array' && s.items?.type === 'object' && s.items.properties) {
            out.push(row(name, 'list of objects', isRequired, s, when));
            out.push(...rows(s.items, `${name}[].`, true, when));
        } else if (s.type === 'object' && s.properties) {
            out.push(row(name, 'object', isRequired, s, when));
            out.push(...rows(s, `${name}.`, isRequired, when));
        } else {
            out.push(row(name, typeOf(s), isRequired, s, when));
        }
    }
    return out;
}

function row(name: string, type: string, required: boolean, s: Schema, when = ''): string {
    const given = s.default !== undefined ? code(s.default) : required ? 'required' : 'optional';
    const text = s.description ?? '';
    const said = when && text ? `${when}${text[0].toLowerCase()}${text.slice(1)}` : when + text;
    const named = /Id$/.test(name) && type === 'string' ? 'id' : /Ids$/.test(name) ? type.replace('list of string', 'list of ids') : type;
    return `| \`${name}\` | ${cell(named)} | ${given} | ${cell(said)} |`;
}

function kindOf(t: Listed): string {
    if (t.annotations.readOnlyHint) return 'Reads only: the scene is the same after it.';
    return t.annotations.destructiveHint
        ? 'Changes the scene, and may remove what the agent made (undo brings it back).'
        : 'Changes the scene; undo takes it back.';
}

async function build(): Promise<string> {
    const editable = (await list(true, 'tools/list')).tools as Listed[];
    const readOnly = new Set(((await list(false, 'tools/list')).tools as Listed[]).map((t) => t.name));
    const resources = (await list(true, 'resources/list')).resources as { uri: string; title?: string; description?: string; mimeType: string }[];
    const prompts = (await list(true, 'prompts/list')).prompts as { name: string; title?: string; description: string; arguments: { name: string; description: string; required?: boolean }[] }[];
    const lines: string[] = [
        '---',
        'title: "MCP server: every tool"',
        '---',
        '',
        '# MCP server: every tool',
        '',
        '<!-- Written by scripts/kernel/mcp-reference.ts from what the server lists. Do not edit by hand. -->',
        '',
        `The kernel's MCP server offers ${editable.length} tools, ${resources.length} resources and ${prompts.length} prompt${prompts.length === 1 ? '' : 's'}. `
            + `Started with \`--read-only\`, it offers the ${readOnly.size} tools marked "read-only too". `
            + 'How the server works, what every reply and refusal carries, and how a host embeds it: [MCP.md](MCP.md).',
        '',
        'In the tables, a field is `required`, `optional`, or shows the value it takes when left out. Coordinates are `[x, y, z]` '
            + 'in scene units with Z up. A field that takes one of several shapes names the shape in `kind`, and each shape\'s own fields say which shape they belong to.',
        '',
        '## Tools',
        '',
        '| Tool | Title | Read-only too |',
        '|---|---|---|',
        ...editable.map((t) => `| [\`${t.name}\`](#${t.name}) | ${cell(t.title)} | ${readOnly.has(t.name) ? 'yes' : ''} |`),
        '',
    ];
    for (const t of editable) {
        lines.push(`### ${t.name}`, '', `**${t.title}.** ${t.description}`, '', kindOf(t), '');
        const r = rows(t.inputSchema);
        if (r.length === 0) lines.push('It takes no fields.', '');
        else lines.push('| Field | Type | Given | What it is |', '|---|---|---|---|', ...r, '');
    }
    lines.push('## Resources', '', '| URI | Title | Type | What it is |', '|---|---|---|---|');
    for (const r of resources) lines.push(`| \`${r.uri}\` | ${cell(r.title ?? '')} | \`${r.mimeType}\` | ${cell(r.description ?? '')} |`);
    lines.push('', '## Prompts', '');
    for (const p of prompts) {
        lines.push(`### ${p.name}`, '', `**${p.title ?? p.name}.** ${p.description} Offered only when the scene may change.`, '');
        lines.push('| Argument | Given | What it is |', '|---|---|---|');
        for (const a of p.arguments) lines.push(`| \`${a.name}\` | ${a.required ? 'required' : 'optional'} | ${cell(a.description)} |`);
        lines.push('');
    }
    return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

async function main(): Promise<void> {
    const text = await build();
    if (process.argv.includes('--check')) {
        let now = '';
        try { now = readFileSync(OUT, 'utf8'); } catch { /* missing */ }
        if (now !== text) {
            process.stderr.write(`${OUT} is not what the MCP server lists now: run \`npm run docs:mcp\`.\n`);
            process.exit(1);
        }
        process.stdout.write(`mcp-reference: ${OUT} matches the server.\n`);
        return;
    }
    writeFileSync(OUT, text);
    process.stdout.write(`mcp-reference: wrote ${OUT}.\n`);
}

void main();
