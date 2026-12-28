import { LineBasicMaterial, MeshBasicMaterial, type Texture } from 'three';
const COMMON = {
    transparent: true,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
} as const;
export function groundScaleBarFillMaterial(map?: Texture): MeshBasicMaterial {
    return new MeshBasicMaterial(map ? { ...COMMON, map } : COMMON);
}
export function groundScaleBarLineMaterial(): LineBasicMaterial {
    return new LineBasicMaterial({ transparent: true, depthTest: true, depthWrite: false, toneMapped: false });
}
