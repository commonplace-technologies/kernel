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
