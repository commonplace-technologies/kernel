/**
 * The composer seam (decided 2026-11-24): a committed
 * push composes with the kernel's own Boolean; the host's `manifold-3d`
 * composer composes what the Boolean refuses (a self-intersecting soup)
 * and stands in for it in a build that holds it out; with
 * neither, every call declines as a composer still loading does. A host's
 * loader is awaited by `initLiveComposer`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    composeAssemblySyncIfReady,
    composePolyhedralSyncIfReady,
    initLiveComposer,
    kernelComposerOrNull,
    letHostComposerCommit,
    liveComposerOrNull,
    liveComposerReady,
    registerKernelComposer,
    registerLiveComposer,
    registerLiveComposerLoader,
    type LiveComposer,
} from './LiveComposer';

const before = { host: liveComposerOrNull(), kernel: kernelComposerOrNull() };
afterEach(() => {
    registerLiveComposer(before.host);
    registerKernelComposer(before.kernel);
    registerLiveComposerLoader(null);
    letHostComposerCommit(false);
});

/** A composer that answers with `tag` once ready. */
function fakeComposer(tag: HalfEdgeMesh, ready = () => true, init = async () => {}): LiveComposer {
    return {
        composePolyhedralSyncIfReady: () => (ready() ? { mesh: tag, interiorFaceIds: [] } : null),
        composeAssemblySyncIfReady: () => (ready() ? { mesh: tag, interiorFaceIds: [] } : null),
        isReady: ready,
        init,
    };
}

describe('LiveComposer seam', () => {
    it('declines every call when no composer is registered', async () => {
        registerLiveComposer(null);
        registerKernelComposer(null);
        const m = new HalfEdgeMesh();
        expect(liveComposerReady()).toBe(false);
        expect(composePolyhedralSyncIfReady(m, m)).toBeNull();
        expect(composeAssemblySyncIfReady([m], [])).toBeNull();
        await expect(initLiveComposer()).resolves.toBeUndefined();
    });

    it('composes a committed result with the kernel\'s Boolean, even with a host composer ready', () => {
        const [kernel, host] = [new HalfEdgeMesh(), new HalfEdgeMesh()];
        registerKernelComposer(fakeComposer(kernel));
        registerLiveComposer(fakeComposer(host));
        letHostComposerCommit(true);
        const m = new HalfEdgeMesh();
        expect(composePolyhedralSyncIfReady(m, m)?.mesh).toBe(kernel);
        expect(composeAssemblySyncIfReady([m], [])?.mesh).toBe(kernel);
    });

    it('where the Boolean refuses its input, the host\'s composer composes it; without one the refusal stands', () => {
        const host = new HalfEdgeMesh();
        const refusing: LiveComposer = {
            ...fakeComposer(new HalfEdgeMesh()),
            composePolyhedralSyncIfReady: () => { throw new Error('self-intersecting input'); },
            composeAssemblySyncIfReady: () => { throw new Error('self-intersecting input'); },
        };
        registerKernelComposer(refusing);
        registerLiveComposer(fakeComposer(host));
        const m = new HalfEdgeMesh();
        expect(composePolyhedralSyncIfReady(m, m)?.mesh).toBe(host);
        expect(composeAssemblySyncIfReady([m], [])?.mesh).toBe(host);
        registerLiveComposer(fakeComposer(host, () => false));
        expect(() => composePolyhedralSyncIfReady(m, m)).toThrow(/self-intersecting/);
        registerLiveComposer(null);
        expect(() => composeAssemblySyncIfReady([m], [])).toThrow(/self-intersecting/);
    });

    it('where the Boolean ships but has not loaded, the host\'s composer does not stand in: the push declines as loading', () => {
        registerKernelComposer(null);
        registerLiveComposer(fakeComposer(new HalfEdgeMesh()));
        letHostComposerCommit(false);
        const m = new HalfEdgeMesh();
        expect(liveComposerReady()).toBe(false);
        expect(composePolyhedralSyncIfReady(m, m)).toBeNull();
    });

    it('in a build that holds the Boolean out, loads the host\'s composer through its loader, then its WASM', async () => {
        registerKernelComposer(null);
        registerLiveComposer(null);
        letHostComposerCommit(true);
        let ready = false;
        const host = new HalfEdgeMesh();
        registerLiveComposerLoader(async () => { registerLiveComposer(fakeComposer(host, () => ready, async () => { ready = true; })); });
        expect(liveComposerReady()).toBe(false);
        await initLiveComposer();
        expect(liveComposerReady()).toBe(true);
        const m = new HalfEdgeMesh();
        expect(composePolyhedralSyncIfReady(m, m)?.mesh).toBe(host);
    });

    it('a failed load leaves the host composer unready', async () => {
        registerKernelComposer(null);
        registerLiveComposer(null);
        letHostComposerCommit(true);
        registerLiveComposerLoader(async () => { throw new Error('wasm fetch failed'); });
        await expect(initLiveComposer()).resolves.toBeUndefined();
        expect(liveComposerReady()).toBe(false);
    });
});
