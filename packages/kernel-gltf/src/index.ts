// The glTF package's entry: writes kernel bodies as binary glTF (.glb).
// It uses the kernel package a consumer has installed (its
// `./step-support` entry), never a second copy. Each name is also in host
// code, which `npm run check:api` keeps equal to the tags.
export { writeGltf } from './gltfApi';
export type { GltfWriteOptions, GltfWriteResult } from './gltfApi';
