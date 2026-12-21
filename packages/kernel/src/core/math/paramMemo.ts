/**
 * A function of a curve parameter, its values kept by parameter.
 * @internal
 */
export function memo<T>(f: (s: number) => T): (s: number) => T {
    const m = new Map<number, T>();
    return (s) => {
        let v = m.get(s);
        if (v === undefined) { v = f(s); m.set(s, v); }
        return v;
    };
}
