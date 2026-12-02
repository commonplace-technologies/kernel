/**
 * The Inspect tab: an `Inspection` (from the worker, `inspect.ts`) as
 * property lists, each under the `kernelQuery` call that produced it, with
 * the raw record behind a disclosure. Ids of the shown mesh are links that
 * inspect that entity.
 */
import type { Inspection } from './inspect';

export type EntityKind = 'face' | 'edge' | 'vertex';

/** Which kind each id of the shown meshes is, so an id in a record can be a link. */
export type IdIndex = (mesh: number, id: string) => EntityKind | null;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
};

const number = (n: number): string => (Number.isInteger(n) ? String(n) : String(+n.toPrecision(6)));

export class Inspector {
    private readonly root: HTMLElement;
    private readonly kindOf: IdIndex;
    private readonly onFollow: (mesh: number, kind: EntityKind, id: string) => void;

    constructor(root: HTMLElement, kindOf: IdIndex, onFollow: (mesh: number, kind: EntityKind, id: string) => void) {
        this.root = root;
        this.kindOf = kindOf;
        this.onFollow = onFollow;
    }

    clear(message: string): void {
        this.root.replaceChildren(el('p', 'inspect-empty', message));
    }

    show(inspection: Inspection): void {
        const title = el('h2', 'inspect-title', inspection.title);
        const parts: HTMLElement[] = [title];
        for (const block of inspection.blocks) {
            const section = el('section', 'inspect-block');
            const head = el('div', 'inspect-call');
            const code = el('code', undefined, block.call);
            const copy = el('button', 'tool copy', 'Copy');
            copy.type = 'button';
            copy.title = 'Copy this call';
            copy.addEventListener('click', () => { void navigator.clipboard?.writeText(block.call).then(() => { copy.textContent = 'Copied'; }, () => {}); });
            head.append(code, copy);
            section.append(head, this.value(block.value, inspection.mesh, 0));
            const raw = el('details', 'inspect-raw');
            raw.append(el('summary', undefined, 'JSON'), el('pre', undefined, JSON.stringify(block.value, null, 2)));
            section.append(raw);
            parts.push(section);
        }
        this.root.replaceChildren(...parts);
    }

    /** A value as the reader wants it: scalars inline, points as [x, y, z], ids as links, objects as a property list. */
    private value(value: unknown, mesh: number, depth: number): HTMLElement {
        if (value === null || value === undefined) return el('span', 'inspect-null', value === null ? 'null' : 'undefined');
        if (typeof value === 'number') return el('span', 'inspect-number', number(value));
        if (typeof value === 'string') {
            const kind = this.kindOf(mesh, value);
            if (!kind) return el('span', 'inspect-string', value);
            const link = el('button', 'inspect-link', value);
            link.type = 'button';
            link.title = `Inspect ${kind} ${value}`;
            link.addEventListener('click', () => this.onFollow(mesh, kind, value));
            return link;
        }
        if (typeof value === 'boolean') return el('span', 'inspect-bool', String(value));
        if (Array.isArray(value)) {
            if (value.length === 3 && value.every((v) => typeof v === 'number')) return el('span', 'inspect-number', `[${value.map(number).join(', ')}]`);
            if (value.length === 0) return el('span', 'inspect-null', '[]');
            if (value.every((v) => typeof v !== 'object' || v === null) || depth > 1) {
                const span = el('span', 'inspect-list');
                value.slice(0, 40).forEach((v, i) => {
                    if (i > 0) span.append(', ');
                    span.append(typeof v === 'object' && v !== null ? el('span', 'inspect-null', '{…}') : this.value(v, mesh, depth + 1));
                });
                if (value.length > 40) span.append(`, … ${value.length - 40} more`);
                return span;
            }
            const list = el('ol', 'inspect-items');
            for (const v of value.slice(0, 40)) {
                const li = el('li');
                li.append(this.value(v, mesh, depth + 1));
                list.append(li);
            }
            return list;
        }
        const table = el('dl', 'inspect-props');
        for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
            table.append(el('dt', undefined, key));
            const dd = el('dd');
            dd.append(depth > 2 ? el('span', 'inspect-null', '{…}') : this.value(v, mesh, depth + 1));
            table.append(dd);
        }
        return table;
    }
}
