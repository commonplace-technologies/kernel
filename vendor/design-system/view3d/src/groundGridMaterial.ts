import { Color, DoubleSide, OrthographicCamera, ShaderMaterial, Vector2, Vector3, type Camera, type Intersection, type Raycaster, } from 'three';
import { GROUND_GRID_FADE_SPAN, GROUND_GRID_MIN_SPACING_PX, GROUND_LADDER_MAX_RUNGS, groundLadder, type GroundUnits } from './groundLadder';
export type { GroundUnits } from './groundLadder';
export function groundGridRaycast(_raycaster: Raycaster, _intersects: Intersection[]): void {
}
const VERTEX_SHADER = `
    uniform vec2 uCenter;
    uniform float uExtent;
    varying vec2 vRel;
    varying vec3 vViewPos;
    varying vec3 vViewNormal;

    void main() {
        // Relative to the view center, so the fine rungs keep float precision.
        vRel = position.xy * uExtent;
        vec4 mv = modelViewMatrix * vec4(uCenter + vRel, 0.0, 1.0);
        vViewPos = mv.xyz;
        vViewNormal = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));
        gl_Position = projectionMatrix * mv;
    }
`;
const FRAGMENT_SHADER = `
    #define MAX_RUNGS ${GROUND_LADDER_MAX_RUNGS}

    uniform float uRungs[MAX_RUNGS];
    uniform vec2 uPhase[MAX_RUNGS];
    uniform int uRungCount;
    uniform float uMinPx;
    uniform vec3 uCellColor;
    uniform vec3 uSectionColor;
    uniform vec2 uCenter;
    uniform float uHideAxes;
    uniform float uOpacity;
    uniform vec2 uFade;

    varying vec2 vRel;
    varying vec3 vViewPos;
    varying vec3 vViewNormal;

    // Anti-aliased coverage of one line family on rung i, about 1 px wide.
    float lineCoverage(int i, int axis, float fwA) {
        vec2 phase = uPhase[i];
        float c = (axis == 0 ? vRel.x / uRungs[i] + phase.x : vRel.y / uRungs[i] + phase.y);
        float d = max(fwA / uRungs[i], 1e-12);
        float g = abs(fract(c - 0.5) - 0.5) / d;
        return 1.0 - clamp(g, 0.0, 1.0);
    }

    // One line family, fine to coarse, its level chosen from its own on-screen
    // spacing along the axis it steps in.
    vec4 lineFamily(int axis, float fwA, float footprint) {
        int idx = -1;
        for (int i = 0; i < MAX_RUNGS; i++) {
            if (i >= uRungCount) break;
            if (uRungs[i] / footprint >= uMinPx) { idx = i; break; }
        }
        if (idx < 0) return vec4(uCellColor, 0.0);

        float ratio = idx > 0
            ? uRungs[idx] / uRungs[idx - 1]
            : (uRungCount > 1 ? uRungs[1] / uRungs[0] : 10.0);
        float band = min(ratio, ${GROUND_GRID_FADE_SPAN.toFixed(4)});
        float u = clamp(log(uRungs[idx] / footprint / uMinPx) / log(band), 0.0, 1.0);
        float fade = u * u * (3.0 - 2.0 * u);
        float t = 1.0 - fade;

        vec3 color = uCellColor;
        float alpha = 0.0;

        float a0 = lineCoverage(idx, axis, fwA) * fade * 0.75;
        color = mix(color, uCellColor, a0);
        alpha = alpha + (1.0 - alpha) * a0;

        if (idx + 1 < uRungCount) {
            float a1 = lineCoverage(idx + 1, axis, fwA);
            vec3 c1 = mix(uCellColor, uSectionColor, 1.0 - t);
            color = mix(color, c1, a1);
            alpha = alpha + (1.0 - alpha) * a1 * mix(0.75, 1.0, 1.0 - t);
        }
        if (idx + 2 < uRungCount) {
            float a2 = lineCoverage(idx + 2, axis, fwA) * t;
            color = mix(color, uSectionColor, a2);
            alpha = alpha + (1.0 - alpha) * a2;
        }
        return vec4(color, alpha);
    }

    void main() {
        vec2 fw = fwidth(vRel);
        vec2 dx = dFdx(vRel);
        vec2 dy = dFdy(vRel);
        float detM = dx.x * dy.y - dy.x * dx.y;
        float absDet = max(abs(detM), 1e-20);
        float footprintX = absDet / max(length(vec2(dy.y, dx.y)), 1e-20);
        float footprintY = absDet / max(length(vec2(dy.x, dx.x)), 1e-20);

        vec4 gx = lineFamily(0, fw.x, footprintX);
        vec4 gy = lineFamily(1, fw.y, footprintY);
        // The axes draw through the origin: leave those lines to them.
        if (uHideAxes > 0.5) {
            vec2 world = uCenter + vRel;
            gx.a *= smoothstep(0.5, 1.5, abs(world.x) / max(fw.x, 1e-20));
            gy.a *= smoothstep(0.5, 1.5, abs(world.y) / max(fw.y, 1e-20));
        }
        if (gx.a <= 0.0 && gy.a <= 0.0) discard;

        float alpha = gy.a + gx.a * (1.0 - gy.a);
        vec3 color = (gy.rgb * gy.a + gx.rgb * gx.a * (1.0 - gy.a)) / max(alpha, 1e-6);

        // Grazing: the lines alias however coarse, so thin them to nothing.
        vec3 viewDir = isOrthographic ? vec3(0.0, 0.0, -1.0) : normalize(vViewPos);
        float cosView = abs(dot(viewDir, vViewNormal));
        alpha *= smoothstep(0.02, 0.2, cosView);
        // Distance: in perspective the grid recedes, so the model leads.
        if (!isOrthographic && uFade.y > uFade.x) {
            alpha *= 1.0 - smoothstep(uFade.x, uFade.y, length(vViewPos));
        }
        alpha *= uOpacity;

        if (alpha <= 0.001) discard;
        gl_FragColor = vec4(color, alpha);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
    }
`;
export function createGroundGridMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        uniforms: {
            uCenter: { value: new Vector2() },
            uExtent: { value: 1e4 },
            uRungs: { value: new Array<number>(GROUND_LADDER_MAX_RUNGS).fill(1) },
            uPhase: { value: Array.from({ length: GROUND_LADDER_MAX_RUNGS }, () => new Vector2()) },
            uRungCount: { value: 0 },
            uMinPx: { value: GROUND_GRID_MIN_SPACING_PX },
            uCellColor: { value: new Color() },
            uSectionColor: { value: new Color() },
            uHideAxes: { value: 0 },
            uOpacity: { value: 1 },
            uFade: { value: new Vector2() },
        },
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
    });
}
export function setGroundGridUnits(material: ShaderMaterial, units: GroundUnits, metersPerUnit = 1): void {
    const rungs = groundLadder(units);
    const mpu = metersPerUnit > 0 ? metersPerUnit : 1;
    const arr = material.uniforms.uRungs.value as number[];
    for (let i = 0; i < GROUND_LADDER_MAX_RUNGS; i++)
        arr[i] = (rungs[i] ?? rungs[rungs.length - 1]) / mpu;
    material.uniforms.uRungCount.value = rungs.length;
}
export function setGroundGridHideAxes(material: ShaderMaterial, hide: boolean): void {
    material.uniforms.uHideAxes.value = hide ? 1 : 0;
}
export function setGroundGridOpacity(material: ShaderMaterial, opacity: number): void {
    material.uniforms.uOpacity.value = opacity;
}
export const GROUND_GRID_FADE_START = 20;
export const GROUND_GRID_FADE_END = 60;
export function setGroundGridFade(material: ShaderMaterial, eyeHeight: number): void {
    const h = Math.abs(eyeHeight);
    const fade = material.uniforms.uFade.value as Vector2;
    if (!(h > 0) || !Number.isFinite(h))
        fade.set(0, 0);
    else
        fade.set(GROUND_GRID_FADE_START * h, GROUND_GRID_FADE_END * h);
}
const scratchDir = new Vector3();
export function updateGroundGridViewForCamera(material: ShaderMaterial, camera: Camera, pixelRatio: number): void {
    const u = material.uniforms;
    let cx = camera.position.x;
    let cy = camera.position.y;
    let extent: number;
    if (camera instanceof OrthographicCamera) {
        const depth = Math.max(Math.abs(camera.far), Math.abs(camera.near));
        camera.getWorldDirection(scratchDir);
        if (scratchDir.z < -1e-9) {
            const s = Math.min(-camera.position.z / scratchDir.z, depth);
            cx += scratchDir.x * s;
            cy += scratchDir.y * s;
        }
        const zoom = camera.zoom || 1;
        const w = Math.abs(camera.right - camera.left) / zoom;
        const h = Math.abs(camera.top - camera.bottom) / zoom;
        extent = 2 * depth + Math.hypot(w, h);
    }
    else {
        const far = (camera as Camera & {
            far?: number;
        }).far;
        extent = typeof far === 'number' && Number.isFinite(far) ? far : 1e4;
    }
    (u.uCenter.value as Vector2).set(cx, cy);
    u.uExtent.value = extent;
    setGroundGridFade(material, camera instanceof OrthographicCamera ? 0 : camera.position.z);
    u.uMinPx.value = GROUND_GRID_MIN_SPACING_PX * (pixelRatio > 0 ? pixelRatio : 1);
    const rungs = u.uRungs.value as number[];
    const phases = u.uPhase.value as Vector2[];
    const count = u.uRungCount.value as number;
    for (let i = 0; i < count; i++) {
        const px = cx / rungs[i];
        const py = cy / rungs[i];
        phases[i].set(px - Math.floor(px), py - Math.floor(py));
    }
}
