/**
 * `T` with `readonly` taken off its own fields, and off the lists those
 * fields hold (a list's items, and a tuple, stay as they are): the shape a
 * function fills in while it builds a value it then hands out read-only
 * (a reader's stats, a report). On a list type, the list itself.
 *
 * The published types are read-only (API oracle rule C8); the code that
 * makes one writes into a `Writable` of it and returns that, which the
 * read-only type accepts.
 * @internal
 */
export type Writable<T> = { -readonly [K in keyof T]: WritableList<T[K]> };

/**
 * A list (not a tuple) with its `readonly` taken off; anything else as it is.
 * @internal
 */
export type WritableList<V> = V extends readonly unknown[]
    ? number extends V['length'] ? V[number][] : V
    : V;

/**
 * A curve or surface record (or any plain value) with `readonly` taken off
 * all the way down, for the copy a writer changes before it assigns it
 * (`EdgeCurveCopy.ts`: a record is never written in place). Stops at
 * values with their own methods (`Vector3`) and at functions.
 * @internal
 */
export type WritableRecord<T> = T extends (...args: never[]) => unknown
    ? T
    : T extends { clone(): unknown } ? T
    : T extends object ? { -readonly [K in keyof T]: WritableRecord<T[K]> } : T;
