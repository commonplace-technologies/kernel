/** The Part 21 reader's complex instances (ADR-131 S1). */
import { describe, expect, it } from 'vitest';

import { partArgs, readStepFile, StepParseError } from './StepFile';

const FILE = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));
ENDSEC;
DATA;
#1 = CARTESIAN_POINT('', (0., 0., 0.));
#2 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI., .METRE.) );
#3 = ( BOUNDED_CURVE() B_SPLINE_CURVE(2, (#1, #1, #1), .UNSPECIFIED., .F., .F.)
  B_SPLINE_CURVE_WITH_KNOTS((3, 3), (0., 1.), .UNSPECIFIED.) CURVE() GEOMETRIC_REPRESENTATION_ITEM()
  RATIONAL_B_SPLINE_CURVE((1., 0.7071, 1.)) REPRESENTATION_ITEM('a ''quoted'' name (with parens)') );
ENDSEC;
END-ISO-10303-21;
`;

describe('STEP complex instances', () => {
    const f = readStepFile(FILE);

    it('are found under each partial type', () => {
        expect(f.ofType('SI_UNIT').map((e) => e.id)).toEqual([2]);
        expect(f.ofType('LENGTH_UNIT').map((e) => e.id)).toEqual([2]);
        expect(f.ofType('RATIONAL_B_SPLINE_CURVE').map((e) => e.id)).toEqual([3]);
        expect(f.ofType('REPRESENTATION_ITEM').map((e) => e.id)).toEqual([3]);
        expect(f.ofType('CARTESIAN_POINT').map((e) => e.id)).toEqual([1]);
    });

    it('give each part its parameters', () => {
        const unit = f.get(2)!;
        expect(unit.type).toBe('LENGTH_UNIT');
        expect(partArgs(unit, 'SI_UNIT')).toEqual([{ k: 'enum', v: 'MILLI' }, { k: 'enum', v: 'METRE' }]);
        const c = f.get(3)!;
        expect(c.parts?.map((p) => p.type)).toEqual([
            'BOUNDED_CURVE', 'B_SPLINE_CURVE', 'B_SPLINE_CURVE_WITH_KNOTS', 'CURVE', 'GEOMETRIC_REPRESENTATION_ITEM', 'RATIONAL_B_SPLINE_CURVE', 'REPRESENTATION_ITEM',
        ]);
        const w = partArgs(c, 'RATIONAL_B_SPLINE_CURVE')![0];
        expect(w).toEqual({ k: 'list', items: [{ k: 'num', v: 1, int: false }, { k: 'num', v: 0.7071, int: false }, { k: 'num', v: 1, int: false }] });
        expect(partArgs(c, 'REPRESENTATION_ITEM')).toEqual([{ k: 'str', v: "a 'quoted' name (with parens)" }]);
    });

    it('leave a simple instance as it was', () => {
        const p = f.get(1)!;
        expect(p.parts).toBeUndefined();
        expect(partArgs(p, 'CARTESIAN_POINT')).toBe(p.args);
        expect(partArgs(p, 'LINE')).toBeUndefined();
    });
});

/** A file of one DATA section holding `data` as it is (no `ENDSEC` added when `truncated`). */
const fileOf = (data: string, truncated = false) =>
    `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AP214'));\nENDSEC;\nDATA;\n${data}${truncated ? '' : '\nENDSEC;\nEND-ISO-10303-21;\n'}`;

/** What reading every instance's parameters throws, or null. */
function parseError(text: string): unknown {
    try {
        const f = readStepFile(text);
        for (let id = 1; id <= 9; id++) {
            const e = f.get(id);
            if (e) void (e.parts ?? e.args);
        }
        return null;
    } catch (err) {
        return err;
    }
}

describe('STEP malformed and truncated instances', () => {
    it.each([
        ['a bare #', "#1 = CARTESIAN_POINT('', (#, 0., 0.));", /reference.*'#'.*without an id/],
        ['an unterminated binary at the end of the file', '#1 = FOO("0AB', /unterminated binary/],
        ['an unterminated enumeration at the end of the file', '#1 = FOO(.UNSPECIFIED', /unterminated enumeration/],
        ['a string cut off by the end of the file', "#1 = FOO('abc", /unterminated string/],
        ['a list cut off by the end of the file', '#1 = FOO((1., 2.,', /end of the file/],
        ['a binary holding a character that is not hex', '#1 = FOO("0AZ");', /unterminated binary/],
        ['an enumeration with a space in it', '#1 = FOO(.NOT AN ENUM.);', /unterminated enumeration/],
    ])('%s throws a StepParseError saying where', (_, data, message) => {
        const err = parseError(fileOf(data, !data.endsWith(';')));
        expect(err).toBeInstanceOf(StepParseError);
        expect((err as StepParseError).message).toMatch(message);
        expect((err as StepParseError).at).toBeGreaterThanOrEqual(0);
    });

    it('an unterminated binary does not read on into the next instance', () => {
        const f = readStepFile(fileOf('#1 = FOO("0AB);\n#2 = BAR("1F", 2);'));
        expect(() => f.get(1)!.args).toThrow(StepParseError);
        expect(f.get(2)!.args).toEqual([{ k: 'bin', v: '1F' }, { k: 'num', v: 2, int: true }]);
    });

    it('an unterminated enumeration does not read on into the next instance', () => {
        const f = readStepFile(fileOf('#1 = FOO(.T);\n#2 = BAR(.F., 2);'));
        expect(() => f.get(1)!.args).toThrow(StepParseError);
        expect(f.get(2)!.args).toEqual([{ k: 'enum', v: 'F' }, { k: 'num', v: 2, int: true }]);
    });

    it('well-formed binaries and enumerations still read', () => {
        const f = readStepFile(fileOf('#1 = FOO("", "3FF", .T., .unspecified., .PIECEWISE_BEZIER_KNOTS.);'));
        expect(f.get(1)!.args).toEqual([
            { k: 'bin', v: '' }, { k: 'bin', v: '3FF' }, { k: 'enum', v: 'T' }, { k: 'enum', v: 'UNSPECIFIED' }, { k: 'enum', v: 'PIECEWISE_BEZIER_KNOTS' },
        ]);
    });

    it('a file that is not STEP throws a StepParseError', () => {
        expect(() => readStepFile('not a STEP file')).toThrow(StepParseError);
        expect(() => readStepFile('ISO-10303-21;\nHEADER;\nENDSEC;\n')).toThrow(StepParseError);
    });
});

describe('\\X4\\ strings from an untrusted file', () => {
    const named = (s: string) => {
        const file = readStepFile(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AP214'));\nENDSEC;\nDATA;\n#1 = PRODUCT('${s}', '', '', ());\nENDSEC;\nEND-ISO-10303-21;\n`);
        const a = file.get(1)!.args[0];
        return a.k === 'str' ? a.v : null;
    };
    it('reads a code point in range', () => {
        expect(named('\\X4\\0001F600\\X0\\')).toBe('\u{1F600}');
    });
    it('puts U+FFFD for a code past U+10FFFF or a lone surrogate, without throwing', () => {
        expect(named('a\\X4\\FFFFFFFF\\X0\\b')).toBe('a�b');
        expect(named('\\X4\\0000D800\\X0\\')).toBe('�');
    });
});
