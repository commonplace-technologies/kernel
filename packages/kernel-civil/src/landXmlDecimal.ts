// Coordinates as the file writes them, less an origin, in decimal: survey
// coordinates are millions of units from zero, and parsing 6783172.777001
// to a double first rounds it at about 1e-9 before the origin comes off.
// Subtracting the origin from the digits themselves and parsing what is
// left (172.777001) keeps every digit the file wrote.

/**
 * A decimal number as an integer `digits` times 10^`exponent`.
 * @internal
 */
export interface Decimal {
    readonly digits: bigint;
    readonly exponent: number;
}

const NUMBER = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/**
 * `s` as a {@link Decimal}, or undefined when it is not a decimal number.
 * @internal
 */
export function parseDecimal(s: string): Decimal | undefined {
    // Trimmed first: spaces either side of a pattern that can match nothing would take polynomial time.
    const m = NUMBER.exec(s.trim());
    if (!m) return undefined;
    const [, sign, whole, frac = '', exp] = m;
    if (!whole && !frac) return undefined;
    const digits = BigInt(`${sign === '-' ? '-' : ''}${whole}${frac}` || '0');
    return { digits, exponent: (exp ? Number(exp) : 0) - frac.length };
}

/**
 * `n` as the decimal its shortest round-trip spelling states.
 * @internal
 */
export function decimalOf(n: number): Decimal {
    const d = parseDecimal(String(n));
    if (!d) throw new RangeError(`not a finite number: ${n}`);
    return d;
}

/**
 * `a − b`, in decimal, exactly.
 * @internal
 */
export function subtractDecimal(a: Decimal, b: Decimal): Decimal {
    const e = Math.min(a.exponent, b.exponent);
    const scale = (d: Decimal) => d.digits * 10n ** BigInt(d.exponent - e);
    return { digits: scale(a) - scale(b), exponent: e };
}

/**
 * The double nearest `d` (the decimal's spelling, parsed: correctly rounded).
 * @internal
 */
export function decimalToNumber(d: Decimal): number {
    return Number(`${d.digits}e${d.exponent}`);
}

/**
 * The largest multiple of `step` (a power of ten) at or below `x`.
 * @internal
 */
export function floorTo(x: number, step: number): number {
    return Math.floor(x / step) * step;
}

/**
 * The digits after the point `s` is written with (0 for an integer, and for
 * a number written with an exponent, those its value has): how finely the
 * file states it.
 * @internal
 */
export function writtenDecimals(s: string): number {
    const d = parseDecimal(s);
    return d ? Math.max(0, -d.exponent) : 0;
}
