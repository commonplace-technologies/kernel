/**
 * A saved model records the weld the host set and the two tunable ratios,
 * and a load puts them back unless the host says otherwise
 * (docs/kernel/SAVE_AND_LOAD.md, "Tolerances").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { LINEAR_REL, PLANARITY_REL } from '../math/ScaleRelativeTolerance';
import { toleranceContext } from '../ToleranceContext';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { loadMesh, saveMesh } from './MeshDocument';
import { getLinearRel, getPlanarityRel, setLinearRel, setPlanarityRel } from './useExactTopology';

function cube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return mesh;
}

/** The three settings a document records, as they are in force now. */
function inForce() {
    return { weld: toleranceContext.hostLinear, linearRatio: getLinearRel(), planarityRatio: getPlanarityRel() };
}

/** Put the process back to the defaults: weld unset, default ratios. */
function defaults(): void {
    toleranceContext.resetLinear();
    setLinearRel(LINEAR_REL);
    setPlanarityRel(PLANARITY_REL);
}

beforeEach(defaults);
afterEach(defaults);

describe('a saved model records its tolerances', () => {
    it('writes the host weld and both ratios, and a load puts them back', () => {
        toleranceContext.update({ linearTolerance: 4e-4 });
        setLinearRel(2e-6);
        setPlanarityRel(3e-5);
        const text = JSON.stringify(saveMesh(cube()));
        expect(JSON.parse(text).tolerances).toEqual({ weld: 4e-4, linearRatio: 2e-6, planarityRatio: 3e-5 });

        defaults();
        const loaded = loadMesh(JSON.parse(text));
        expect(loaded.ok).toBe(true);
        expect(inForce()).toEqual({ weld: 4e-4, linearRatio: 2e-6, planarityRatio: 3e-5 });
        expect(toleranceContext.linear).toBe(4e-4);
        // Saved again, the same JSON: the round trip is a fixed point.
        if (loaded.ok) expect(JSON.stringify(saveMesh(loaded.mesh))).toBe(text);
    });

    it('leaves the weld out when the host left it unset, and a load leaves it unset', () => {
        const doc = saveMesh(cube());
        expect(doc.tolerances).toEqual({ linearRatio: LINEAR_REL, planarityRatio: PLANARITY_REL });
        expect(loadMesh(JSON.parse(JSON.stringify(doc))).ok).toBe(true);
        expect(toleranceContext.hostLinear).toBeNull();
        expect(toleranceContext.linearSet).toBe(false);
    });
});

describe('an older file loads exactly as before', () => {
    it('changes no tolerance when the document has no tolerances', () => {
        toleranceContext.update({ linearTolerance: 7e-3 });
        setLinearRel(5e-6);
        setPlanarityRel(4e-5);
        const before = inForce();
        const { tolerances: _dropped, ...old } = saveMesh(cube());
        void _dropped;
        expect('tolerances' in old).toBe(false);
        expect(loadMesh(JSON.parse(JSON.stringify(old))).ok).toBe(true);
        expect(inForce()).toEqual(before);
    });

    it('changes no tolerance for a bare toJSON() payload', () => {
        toleranceContext.update({ linearTolerance: 7e-3 });
        const before = inForce();
        expect(loadMesh(cube().toJSON()).ok).toBe(true);
        expect(inForce()).toEqual(before);
    });

    it('changes no tolerance when the document is refused', () => {
        const doc = { ...saveMesh(cube()), tolerances: { weld: 9, linearRatio: 9, planarityRatio: 9 } };
        const broken = { ...doc, mesh: { ...doc.mesh, vertices: [] } };
        const before = inForce();
        expect(loadMesh(broken).ok).toBe(false);
        expect(inForce()).toEqual(before);
    });

    it('ignores a saved value that is not a finite positive number', () => {
        const doc = { ...saveMesh(cube()), tolerances: { weld: -1, linearRatio: 'x', planarityRatio: Infinity } };
        const before = inForce();
        expect(loadMesh(doc).ok).toBe(true);
        expect(inForce()).toEqual(before);
    });
});

describe('a host override wins over the saved tolerances', () => {
    const saved = () => {
        toleranceContext.update({ linearTolerance: 4e-4 });
        setLinearRel(2e-6);
        setPlanarityRel(3e-5);
        const doc = JSON.parse(JSON.stringify(saveMesh(cube())));
        defaults();
        return doc;
    };

    it('takes each setting the host gives, and the document\'s for the rest', () => {
        expect(loadMesh(saved(), { tolerances: { weld: 1e-3 } }).ok).toBe(true);
        expect(inForce()).toEqual({ weld: 1e-3, linearRatio: 2e-6, planarityRatio: 3e-5 });
    });

    it('takes every setting the host gives', () => {
        const host = { weld: 2e-2, linearRatio: 1e-7, planarityRatio: 1e-4 };
        expect(loadMesh(saved(), { tolerances: host }).ok).toBe(true);
        expect(inForce()).toEqual(host);
    });

    it("keeps every current setting with 'keep'", () => {
        const doc = saved();
        toleranceContext.update({ linearTolerance: 5e-5 });
        const before = inForce();
        expect(loadMesh(doc, { tolerances: 'keep' }).ok).toBe(true);
        expect(inForce()).toEqual(before);
    });

    it('applies a host value even to a document with no tolerances', () => {
        expect(loadMesh(cube().toJSON(), { tolerances: { planarityRatio: 2e-5 } }).ok).toBe(true);
        expect(inForce()).toEqual({ weld: null, linearRatio: LINEAR_REL, planarityRatio: 2e-5 });
    });
});
