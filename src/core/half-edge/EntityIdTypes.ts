// The kinds of id (plan: the model behind a handle, D3). Each is a string
// at run time; to the type checker an id of one kind is not an id of
// another, so passing an edge's id where a face's belongs does not
// compile. A plain string is still taken anywhere, so a host that reads
// ids back from its own storage passes them as they are.

/** What tells the kinds of id apart; declared only, never a value. */
declare const idKind: unique symbol;

/**
 * A face's id.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FaceId = string & { readonly [idKind]?: 'face' };

/**
 * An edge's id: the id of its oldest half-edge.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type EdgeId = string & { readonly [idKind]?: 'edge' };

/**
 * A vertex's id.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VertexId = string & { readonly [idKind]?: 'vertex' };

/**
 * A body's id: the id of its oldest face.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type BodyId = string & { readonly [idKind]?: 'body' };
