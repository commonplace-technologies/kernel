/**
 * Earlier names of public fields, kept until 0.2.0 as getters that read the
 * new field. They are not enumerable, so a spread, `Object.keys` or
 * `JSON.stringify` shows only the new names.
 * @internal
 */
export function withDeprecatedNames<T extends object, const N extends { readonly [earlier: string]: keyof T & string }>(
    value: T,
    names: N,
): T & { readonly [K in keyof N]: T[N[K]] } {
    for (const [earlier, current] of Object.entries(names)) {
        Object.defineProperty(value, earlier, { get: () => value[current], enumerable: false, configurable: true });
    }
    return value as T & { readonly [K in keyof N]: T[N[K]] };
}

/**
 * The value of operand `name`, or of `earlier`, its name before, when the
 * caller used that one (read until 0.2.0).
 * @internal
 */
export function operand<V, N extends string, E extends string>(
    params: { readonly [K in N]: V } | { readonly [K in E]: V },
    name: N,
    earlier: E,
): V {
    return name in params ? (params as { readonly [K in N]: V })[name] : (params as { readonly [K in E]: V })[earlier];
}

/**
 * Earlier fields of a value whose new fields give the same quantity in
 * another unit (radians where it now gives degrees), kept until 0.2.0 with
 * the values the earlier ones held. Not enumerable, as
 * {@link withDeprecatedNames}.
 * @internal
 */
export function withEarlierValues<T extends object, const N extends { readonly [earlier: string]: number | null }>(
    value: T,
    earlier: N,
): T & { readonly [K in keyof N]: N[K] } {
    for (const [name, v] of Object.entries(earlier)) {
        Object.defineProperty(value, name, { value: v, enumerable: false, configurable: true, writable: false });
    }
    return value as T & { readonly [K in keyof N]: N[K] };
}

/**
 * Radians from an angle operand given under `degrees` (in degrees), or
 * under `earlier` (in radians, read until 0.2.0); `undefined` when
 * neither is.
 * @internal
 */
export function radiansOperand(params: object, degrees: string, earlier: string): number | undefined {
    const p = params as Record<string, unknown>;
    if (typeof p[degrees] === 'number') return (p[degrees] as number) / 180 * Math.PI;
    return typeof p[earlier] === 'number' ? (p[earlier] as number) : undefined;
}

/**
 * A grain angle given as `{ grainDegrees }`, or in radians as a bare number
 * (the earlier form, read until 0.2.0), in radians; `null` stays `null`.
 * @internal
 */
export function grainRadians(grain: { readonly grainDegrees: number } | number | null): number | null {
    if (grain === null || typeof grain === 'number') return grain;
    return grain.grainDegrees / 180 * Math.PI;
}

/**
 * Degrees in `radians`.
 * @internal
 */
export const toDegrees = (radians: number): number => radians * 180 / Math.PI;
