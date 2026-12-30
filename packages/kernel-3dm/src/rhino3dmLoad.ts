/**
 * Loads McNeel's rhino3dm (MIT; openNURBS compiled to WebAssembly,
 * github.com/mcneel/rhino3dm) on first use: its 3.7 MB wasm is fetched
 * only when a `.3dm` file is read or written. Each call gets a fresh
 * module, which the caller drops afterwards: every object the bindings
 * hand back holds wasm memory until it is deleted, and a module thrown
 * away frees all of it at once.
 *
 * In Node the package's CommonJS entry reads the wasm from its own folder;
 * in a browser its ES module fetches it beside itself
 * (`new URL('rhino3dm.wasm', import.meta.url)`), which bundlers resolve.
 * @internal
 */
export async function loadRhino3dm<T = unknown>(): Promise<T> {
    const loaded = await import('rhino3dm');
    const start = (loaded as { default?: unknown }).default ?? loaded;
    return (await (start as () => Promise<unknown>)()) as T;
}
