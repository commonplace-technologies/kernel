export interface HazeOptions {
    color: string | number;
    start?: number;
    end?: number;
}
export const HAZE_START = 1.2;
export const HAZE_END = 4;
export function hazeRange(distance: number, opts: Pick<HazeOptions, 'start' | 'end'> = {}): {
    near: number;
    far: number;
} {
    const start = Math.max(0, opts.start ?? HAZE_START);
    const end = Math.max(start + 1e-3, opts.end ?? HAZE_END);
    const d = Math.max(distance, 1e-6);
    return { near: start * d, far: end * d };
}
