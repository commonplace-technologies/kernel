import { LineMaterial, LineSegmentsGeometry } from 'three-stdlib';
import { InstancedInterleavedBuffer, InterleavedBufferAttribute } from 'three';
export class PerVertexWidthLineGeometry extends LineSegmentsGeometry {
    setWidths(widths: number[] | Float32Array): this {
        const array = widths instanceof Float32Array ? widths : new Float32Array(widths);
        const buffer = new InstancedInterleavedBuffer(array, 2, 1);
        this.setAttribute('instanceWidthStart', new InterleavedBufferAttribute(buffer, 1, 0));
        this.setAttribute('instanceWidthEnd', new InterleavedBufferAttribute(buffer, 1, 1));
        return this;
    }
}
function patchVertexShader(source: string): string {
    const replacements: Array<[
        string,
        string
    ]> = [
        [
            'attribute vec3 instanceEnd;',
            'attribute vec3 instanceEnd;\n' +
                '\t\t\t\tattribute float instanceWidthStart;\n' +
                '\t\t\t\tattribute float instanceWidthEnd;',
        ],
        [
            'void main() {',
            'void main() {\n' +
                '\t\t\t\t\t// Per-vertex width: the pen width scaled by this\n' +
                '\t\t\t\t\t// quad vertex\'s end-of-segment multiplier.\n' +
                '\t\t\t\t\tfloat perVertexWidth = linewidth * ( ( position.y < 0.5 ) ? instanceWidthStart : instanceWidthEnd );',
        ],
        ['start.xyz += - worldDir * linewidth * 0.5;', 'start.xyz += - worldDir * perVertexWidth * 0.5;'],
        ['end.xyz += worldDir * linewidth * 0.5;', 'end.xyz += worldDir * perVertexWidth * 0.5;'],
        ['offset *= linewidth * 0.5;', 'offset *= perVertexWidth * 0.5;'],
        ['offset *= linewidth;', 'offset *= perVertexWidth;'],
    ];
    let patched = source;
    for (const [from, to] of replacements) {
        if (!patched.includes(from)) {
            throw new Error(`PerVertexWidthLineMaterial: upstream LineMaterial vertex shader drifted — could not find "${from}"`);
        }
        patched = patched.replace(from, to);
    }
    return patched;
}
export class PerVertexWidthLineMaterial extends LineMaterial {
    constructor(parameters?: ConstructorParameters<typeof LineMaterial>[0]) {
        super(parameters);
        this.vertexShader = patchVertexShader(this.vertexShader);
        (this as {
            type: string;
        }).type = 'PerVertexWidthLineMaterial';
    }
}
