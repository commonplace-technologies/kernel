/**
 * The 3D corpus erase scripts of `EraseController.fuzz3d.test.ts`, run
 * with the rail-sweep chunk loaded first (#919). Without it the punch in
 * seed 63971448 changes nothing; with it the punch carves its pocket, and
 * the last erase, a line taken in pieces, splits into the edges whose
 * faces merge and the rest. The per-op postcondition ran between the two
 * and saw the face that the second puts right. A
 * suite that runs many files in one worker loads the chunk before this
 * file does; this one loads it on purpose.
 */
import { loadRailSweep } from '../scene/railSweepLoader';

await loadRailSweep();
await import('./EraseController.fuzz3d.test');
