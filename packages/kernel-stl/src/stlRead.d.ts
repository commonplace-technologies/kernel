import { type ReadControl } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { type StepBody, type StepBodyPlacement, type StepReadControl } from '@commonplace-technologies/kernel/step-support';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
/** @internal */
export interface StlReadOptions {
    /** The unit the file's numbers are in; STL states none. Millimeters when left out. */
    readonly units?: LengthUnit;
    /**
     * The old name of `units`.
     * @deprecated Use `units`; this name goes in 0.2.0.
     */
    readonly unit?: LengthUnit;
    /** How far a vertex may lie from its fitted surface, in `units`. */
    readonly tolerance?: number;
    /** False to bring the triangles in as they are, with no fitting. */
    readonly fit?: boolean;
    /** The body's name when the file gives none. */
    readonly name?: string;
    /** Stops the read between steps; see `ReadControl`. */
    readonly signal?: ReadControl['signal'];
    /** Where the read stands; see `ReadControl`. */
    readonly onProgress?: ReadControl['onProgress'];
    /** Run the read on a worker; see `ReadControl`. */
    readonly workers?: ReadControl['workers'];
    /**
     * Each body, with where it stands, once it is final: for an STL file,
     * when all are built, since a fitted body the model checker refuses is
     * built again from its triangles beside the rest.
     */
    readonly onBody?: StepReadControl['onBody'];
}
/**

 * What the fitter found and what came of it.

 * @internal

 */
export interface StlFitReport {
    /** Triangles read from the file. */
    readonly triangles: number;
    /** Triangles left out: two equal corners. */
    readonly degenerate: number;
    /** Connected pieces of the mesh, and how many are closed. */
    readonly componentCount: number;
    /** How many of them are closed. */
    readonly closedComponentCount: number;
    /** The earlier name of `componentCount`, kept until 0.2.0. @deprecated Use `componentCount`. */
    readonly components: number;
    /** The earlier name of `closedComponentCount`, kept until 0.2.0. @deprecated Use `closedComponentCount`. */
    readonly closedComponents: number;
    /** Faces the fitter made, by surface; `facet` counts flat faces in a smooth patch no surface fitted. */
    readonly faces: {
        /** Flat faces fitted to planes. */
        readonly plane: number;
        /** Faces fitted to cylinders. */
        readonly cylinder: number;
        /** Faces fitted to cones. */
        readonly cone: number;
        /** Faces fitted to spheres. */
        readonly sphere: number;
        /** Faces fitted to tori. */
        readonly torus: number;
        /** Flat faces in a smooth patch that no surface fitted. */
        readonly facet: number;
    };
    /** Components brought in as their triangles, and why. */
    readonly unfitted: readonly {
        /** The component's index. */
        readonly component: number;
        /** Why no surfaces were fitted to it. */
        readonly reason: string;
    }[];
    /** The farthest a vertex of a fitted body was moved onto its surfaces, in `units`. */
    readonly moved: number;
    /** Faces of the built bodies: flat, and curved (exact). */
    readonly built: {
        /** Flat faces. */
        readonly flat: number;
        /** Curved faces, each on an exact surface. */
        readonly curved: number;
    };
    /** The fitted model as a STEP file (lengths in millimeters for inches and feet). */
    readonly step?: string;
    /**
     * Where each built body's geometry came from: `fitted`, its faces are
     * planes, cylinders, cones, spheres and tori fitted to the file's
     * triangles, every vertex within `tolerance` (in `units`) of them; else
     * the file's triangles as they are. An application that keeps or shows a
     * body should keep this with it: the surfaces are a reading of the mesh,
     * not the file's own.
     */
    readonly bodies: readonly {
        /** The body's id. */
        readonly bodyId: string;
        /** True when the body's faces are fitted surfaces; false when they are the file's own triangles. */
        readonly fitted: boolean;
        /** The farthest any vertex of the body may lie from its fitted surfaces, in `units`. */
        readonly tolerance: number;
    }[];
}
/** @internal */
export type StlReadResult = {
    /** The file was read. */
    readonly ok: true;
    /** The bodies read, ready to load into a model. */
    readonly bodies: readonly StepBody[];
    /** Where each body stands. */
    readonly placements: readonly StepBodyPlacement[];
    /** The length unit the file was read in. */
    readonly unit: LengthUnit;
    /** The distance within which the fitted surfaces follow the file's triangles, in `unit`. */
    readonly tolerance: number;
    /** What the fitter found and what came of it. */
    readonly report: StlFitReport;
    /** The import ledger: what reading kept, changed or left out of the file. */
    readonly ledger: readonly LedgerEntry[];
} | {
    ok: false;
    /** Why: its code and the sentence a host may show. */
    readonly error: Refusal<'unreadable' | 'rejected'>;
    /** The same code as `error.code`. @deprecated Read `error.code`; this field goes in 0.2.0. */
    readonly code: 'unreadable' | 'rejected';
    /** The same sentence as `error.message`. @deprecated Read `error.message`; this field goes in 0.2.0. */
    readonly message: string;
    /** The import ledger up to where reading stopped. */
    ledger: LedgerEntry[];
};
/**
 * Read an STL file (binary or ASCII) into kernel bodies with fitted faces.
 * @internal
 */
export declare function readStlBodies(bytes: Uint8Array, options?: StlReadOptions): Promise<StlReadResult>;
