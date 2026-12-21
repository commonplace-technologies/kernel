/**
 * ADR-100 amendment (2026-10-19) — `ruled-chain` face-kind policy.
 *
 * An n-sided ruled face reads its surface off its own straight boundary
 * edges (`RuledChain.ts`), so every rigid or vertex transform carries the
 * surface with it: permit. A split, merge, deleted or collapsed edge
 * changes the loop the rulings were chosen on; the kernel re-plans the
 * rulings on each resulting face (`reconcileRuledChain`), so those are
 * permitted too, with the re-derivation named in the explanation.
 */
import type { Face, HalfEdgeMesh } from '../HalfEdgeMesh';
import type { FaceKindInvariantPolicy, TopologyEdit, EditAnalysis } from '../FaceKindInvariantPolicy';

const permit = (userExplanation: string): EditAnalysis => ({
    resultKind: 'ruled-chain',
    brokenInvariants: [],
    permitted: 'permit',
    userExplanation,
});

/** @internal */
export const RULED_CHAIN_POLICY: FaceKindInvariantPolicy = {
    kind: 'ruled-chain',
    analyzeEdit(_face: Face, edit: TopologyEdit, _mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
            case 'translate-edge':
            case 'translate-face':
            case 'rotate-face':
                return permit(/* internal */ 'The ruled surface is read off the face\'s own straight edges, so it follows them.');
            case 'split-face-by-edge':
            case 'split-face-by-loop':
            case 'merge-faces-across-edge':
            case 'delete-edge':
            case 'collapse-edge':
                return permit(/* internal */ 'Each face the edit leaves is ruled again on its own edges, or flat where it lies in a plane.');
        }
    },
};
