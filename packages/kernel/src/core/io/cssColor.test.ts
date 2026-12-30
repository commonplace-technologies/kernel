/**
 * The STEP, 3MF and glTF writers' CSS color reader (no `three`, ADR-132 §4) against
 * three.js r181 `Color.setStyle` read back as sRGB, on the 8-bit grid the
 * writer keeps.
 */
import { describe, expect, it } from 'vitest';
import { Color, SRGBColorSpace } from 'three';
import { cssColorToSRGB } from './cssColor';

const grid = (x: number) => Math.round(x * 255) / 255;

describe('cssColorToSRGB', () => {
    it('reads every form three.js reads, to the same 8-bit color', () => {
        const styles = [
            '#a1b2c3', '#ABC', '#fff', '#000000', '#abcde', 'rgb(10, 20, 30)', 'rgba(255,0,0,0.5)', 'rgb(300,0,0)',
            'rgb(10%, 50%, 100%)', 'hsl(120, 50%, 50%)', 'hsla(300,100%,25%,0.2)', 'hsl(0.5, 0%, 73%)', 'hsl(725, 40%, 60%)',
            'red', 'RebeccaPurple', 'darkgrey', 'lightgoldenrodyellow', 'not-a-color', '', 'cmyk(1,2,3)', 'rgb(1,2)',
        ];
        for (const css of styles) {
            const c = new Color();
            c.setStyle(css);
            const t = c.getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
            const k = cssColorToSRGB(css);
            expect([grid(k.r), grid(k.g), grid(k.b)], css).toEqual([grid(t.r), grid(t.g), grid(t.b)]);
        }
    });
});
