// The kernel package's `./three` entry, `@commonplace-technologies/kernel/three`
// (ADR-132 §4): converters to three.js classes and geometry builders for a
// tessellation frame. The only entry that imports `three`, an optional peer
// dependency of the package (packages/kernel/src/kernel/threeAdapter.ts).
export {
    edgesToBufferGeometry,
    facesToBufferGeometry,
    toThreeBox3,
    toThreeMatrix4,
    toThreeQuaternion,
    toThreeVector3,
} from './threeAdapter';
