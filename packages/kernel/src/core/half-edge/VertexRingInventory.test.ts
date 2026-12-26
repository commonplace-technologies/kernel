/**
 * ADR-109 — the inventory of `h.twin.next` and `h.prev.twin` in the
 * shipped source, pinned.
 *
 * Before ADR-109 the ring of edges around a vertex was read off the face
 * loops: its successor step was `h.twin.next`, its predecessor step
 * `h.prev.twin`. Since ADR-109 the ring is stored (`rotationNext`, read
 * through `VertexRing.ringNext` / `collectVertexRing` /
 * `ringPredecessor`), and a face loop is the face's boundary. A walk
 * around a vertex written the old way skips every detached wire there, and
 * stops dead at a vertex whose anchor is one.
 *
 * Phase 0 classified each use: (a) a walk around a vertex, (b) a step
 * along a face's loop, (c) both. Phases 2–4 moved every (a) and (c) site
 * to the stored ring. What is left is listed here, by file and enclosing
 * function, each with the reason it reads the face loops. A new use fails
 * this test: read the ring through `VertexRing.ts`, or, if it really is a
 * step along a face's loop, add it here with the reason.
 *
 * Counted by a TypeScript AST walk of every non-test file under `src/`
 * (`*.test.*` and `*.testutil.*` excluded): property accesses `X.twin.next`
 * and `X.prev.twin`, through `?.` and `!` too. A use through a local alias
 * (`const t = h.twin; … t.next`) is not counted; phase 0's walk did not
 * count those either, and they are all face-loop surgery today.
 */
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SRC = join(__dirname, '..', '..');

/** `file > function` → [count, why it reads the face loops]. */
const ALLOWED = new Map<string, [number, string]>([
    ['core/arrangement/EntangledSyncPlan.ts > planMixedRing', [1,
        'ADR-080 W19b step 2: two members off the plane are one block when a face has a corner between them, '
        + 'read off that face\'s loop; the ring is what this function rewrites.']],
    ['core/arrangement/EntangledSyncPlan.ts > closedFanRing', [2,
        'Plan 080 P7: a face\'s corner at the vertex is its edge in and its edge out, read off that face\'s loop, '
        + 'to ask whether a member in the face\'s plane lies inside the corner.']],
    ['core/half-edge/SectorCycleSort.ts > sectorCycleSortAndRelink', [4,
        'ADR-053 sector graph: the other side of each face\'s sector at the vertex, read off that face\'s loop. '
        + 'The ring is this sort\'s output, and is not yet right where the faces are (a shell builder\'s new faces, '
        + 'the load migration\'s scan-ordered ring).']],
    ['core/half-edge/MeshKill.ts > killVertex', [5,
        'the face-loop splice on the twin side of a degree-2 merge; the ring keeps its members. ADR-110 phase 3: '
        + 'each other use\'s arriving half, read off its own loop (`o.prev.twin`), as the first use\'s is.']],
    ['core/half-edge/MeshReverse.ts > reverseSheetFrom', [1,
        'threads a turned sheet\'s boundary by turning about a vertex through the sheet\'s NEW face loops; '
        + 'the ring is stale there until it is written from that threading.']],
    ['core/half-edge/PartedCorner.ts > touchingSheets', [1,
        'which edges at a corner a sheet\'s own faces join: the other side of each face\'s corner, read off its loop.']],
    ['core/half-edge/RadialEdgeOps.ts > fanForDirection', [1,
        'the corner a face has at the vertex, its edge in and its edge out, read off that face\'s loop: '
        + 'it is asked before the rings of the fans it chooses from are written.']],
    ['core/half-edge/HalfEdgeMeshIO.ts > settleLoadedMesh', [1,
        'load step 5a: whether a free wire in an older document is still threaded.']],
    ['core/half-edge/MeshClone.ts > cloneMeshInto', [1,
        'a copy stores the ring where the save would (it differs from `twin.next`) and derives it elsewhere, as the load does.']],
    ['core/half-edge/MeshDeltaReplay.ts > replayIntoMesh', [2,
        'an undo replayed in place gives a half-edge saved with no `rotationNext` the entry the load '
        + 'derives from the threading, and checks a neighbor left as it was had that entry.']],
    ['core/half-edge/MeshValidator.ts > validateMeshInto', [3,
        'rule 11 walks the threaded loops through a vertex (opt-in); rule 25 checks the face loops follow the ring.']],
    ['core/half-edge/SolidEdgeFillet.ts > readSolidFilletEdge', [1,
        'the edge is left along `h.twin.next` in the second face\'s loop (a face step).']],
    ['core/half-edge/VertexRing.ts > writeFanOrder', [3,
        'writes the face loops through a vertex FROM the ring (the threading follows the ring).']],
]);

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) sourceFiles(p, out);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.testutil\.|\.d\.ts$/.test(name)) out.push(p);
    }
    return out;
}

function unwrap(n: ts.Expression): ts.Expression {
    let e = n;
    while (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
    return e;
}

function enclosing(n: ts.Node): string {
    const names: string[] = [];
    for (let c: ts.Node | undefined = n.parent; c; c = c.parent) {
        if ((ts.isFunctionDeclaration(c) || ts.isMethodDeclaration(c)) && c.name) names.unshift(c.name.getText());
        else if ((ts.isArrowFunction(c) || ts.isFunctionExpression(c)) && ts.isVariableDeclaration(c.parent)) {
            names.unshift(c.parent.name.getText());
        }
    }
    return names.join('>') || '<module>';
}

/** Every `X.twin.next` and `X.prev.twin` in `src/`, counted by `file > function`. */
function inventory(): Map<string, number> {
    const out = new Map<string, number>();
    for (const file of sourceFiles(SRC)) {
        const text = readFileSync(file, 'utf8');
        if (!text.includes('.twin') && !text.includes('twin?')) continue;
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        const visit = (n: ts.Node): void => {
            if (ts.isPropertyAccessExpression(n)) {
                const inner = unwrap(n.expression);
                const hit = ts.isPropertyAccessExpression(inner)
                    && ((n.name.text === 'next' && inner.name.text === 'twin')
                        || (n.name.text === 'twin' && inner.name.text === 'prev'));
                if (hit) {
                    const key = `${relative(SRC, file).split(sep).join('/')} > ${enclosing(n).split('>')[0]}`;
                    out.set(key, (out.get(key) ?? 0) + 1);
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    return out;
}

describe('ADR-109 — no walk around a vertex reads the face loops', () => {
    it('every remaining `X.twin.next` / `X.prev.twin` in src/ is a listed face-loop step', () => {
        const found = inventory();
        const expected = new Map([...ALLOWED].map(([k, [n]]) => [k, n]));
        expect(Object.fromEntries([...found].sort())).toEqual(Object.fromEntries([...expected].sort()));
    });
});
