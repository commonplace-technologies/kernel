/**
 * ADR-114 — ISO 10303-21 text: numbered instances, STEP reals and
 * strings, and the file's header and trailer.
 *
 * @module
 */

/**
 * A STEP real: the shortest decimal that round-trips, always with a dot
 * (`1.`, `0.5`, `1.E-07`).
 * @internal
 */
export function stepReal(x: number): string {
    if (!Number.isFinite(x)) throw new Error(`STEP export: non-finite number ${x}`);
    if (x === 0) return '0.';
    const s = String(x);
    const e = s.indexOf('e');
    if (e >= 0) {
        const m = s.slice(0, e);
        return `${m.includes('.') ? m : `${m}.`}E${s.slice(e + 1)}`;
    }
    return s.includes('.') ? s : `${s}.`;
}

/**
 * A STEP string literal: `'` doubled, `\` doubled, non-ASCII as `\X2\…\X0\`.
 * @internal
 */
export function stepString(s: string): string {
    let out = '';
    for (const ch of s) {
        const c = ch.codePointAt(0) as number;
        if (ch === "'") out += "''";
        else if (ch === '\\') out += '\\\\';
        else if (c >= 0x20 && c < 0x7f) out += ch;
        else if (c <= 0xffff) out += `\\X2\\${c.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`;
        else out += `\\X4\\${c.toString(16).toUpperCase().padStart(8, '0')}\\X0\\`;
    }
    return `'${out}'`;
}

/**
 * `(a,b,c)`.
 * @internal
 */
export function stepList(items: readonly (string | number)[]): string {
    return `(${items.join(',')})`;
}

/**
 * `.T.` / `.F.`.
 * @internal
 */
export function stepBool(b: boolean): string {
    return b ? '.T.' : '.F.';
}

/**
 * The DATA section being built: each `add` appends `#n=…;` and returns `#n`.
 * @internal
 */
export class Part21Data {
    private readonly lines: string[] = [];
    private n = 0;

    add(body: string): string {
        this.n++;
        this.lines.push(`#${this.n}=${body};`);
        return `#${this.n}`;
    }

    get count(): number {
        return this.n;
    }

    /** The whole file around this DATA section. */
    file(header: { schema: string; description: string; name: string; timestamp: Date; author: string }): string {
        const stamp = header.timestamp.toISOString().replace(/\.\d{3}Z$/, '');
        return [
            'ISO-10303-21;',
            'HEADER;',
            `FILE_DESCRIPTION((${stepString(header.description)}),'2;1');`,
            `FILE_NAME(${stepString(header.name)},${stepString(stamp)},(${stepString(header.author)}),(''),'Commonplace kernel','Commonplace kernel','');`,
            `FILE_SCHEMA((${stepString(header.schema)}));`,
            'ENDSEC;',
            'DATA;',
            ...this.lines,
            'ENDSEC;',
            'END-ISO-10303-21;',
            '',
        ].join('\n');
    }
}
