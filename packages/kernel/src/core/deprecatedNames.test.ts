import { describe, expect, it } from 'vitest';
import { withDeprecatedNames } from './deprecatedNames';

describe('withDeprecatedNames', () => {
    it('reads the new field under the old name, and lists only the new one', () => {
        const value = withDeprecatedNames({ faceCount: 6 }, { faces: 'faceCount' });
        expect(value.faces).toBe(6);
        expect(Object.keys(value)).toEqual(['faceCount']);
        expect({ ...value }).toEqual({ faceCount: 6 });
        expect(JSON.parse(JSON.stringify(value))).toEqual({ faceCount: 6 });
    });

    it('follows a later write to the new field', () => {
        const value = withDeprecatedNames({ drawnCount: 0 }, { drawn: 'drawnCount' });
        value.drawnCount++;
        expect(value.drawn).toBe(1);
    });
});
