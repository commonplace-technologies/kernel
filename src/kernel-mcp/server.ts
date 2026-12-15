/**
 * The kernel's MCP server, assembled: the tools over one open model, the
 * model as resources, and a prompt that starts a build.
 */
import { kernelQuery } from '@commonplace-technologies/kernel';
import { version } from '../../package.json';
import { McpServer, type Prompt, type Resource } from './protocol';
import { buildTools, type Session } from './tools';

/** The name this server gives itself when an MCP client connects. */
export const SERVER_NAME = 'commonplace-kernel';
/** The release this server ships in: the kernel's own version. */
export const SERVER_VERSION: string = version;

/** What every agent is told first: the conventions the tools share. */
export const INSTRUCTIONS = [
    'You are building a 3D model with a geometry kernel for architecture whose surfaces are made the way paper is: flat',
    'faces, ruled faces, and sheets that bend from flat stock without stretching.',
    'Coordinates are [x, y, z] with Z up, in the model units (meters unless set_units says otherwise).',
    'A model holds named bodies; most tools take `body` (default "main"). Booleans combine two bodies, so build a cutter',
    'in its own body and subtract it.',
    'Ids of faces, edges and vertices are opaque strings. Every edit returns the ids it created; an id stays valid until an',
    'edit splits or erases its entity. Find ids with list_faces (filter by `facing`) and list_edges.',
    'A typical move: make_box, then list_faces facing [0,0,1] to get the top, draw_rectangle or draw_circle on it, then',
    'offset mode push the new face (negative distance cuts in).',
    'Each edit commits a valid model or is refused with a code and a reason and changes nothing; read the reason and',
    'try another way. Use view often to see what you built. Nothing is written to disk until save; export_model writes',
    'STEP, STL or OBJ, and export_paper_pattern lays a body flat for cutting.',
].join(' ');

const BUILD_PROMPT = (description: string): string => [
    `Build this model: ${description}`,
    '',
    'Work in steps. First call model_summary. Plan the parts and their sizes in the model units. Build the main mass with',
    'make_box, make_cylinder, or a profile (draw_line closed) pushed with offset, revolved, lofted or swept. Cut openings by',
    'subtracting cutter bodies with combine, or by drawing on a face and pushing it in. After every two or three edits, call',
    'view to check the shape. When it is right, call measure, then save.',
].join('\n');

/** Assemble the MCP server for a session: its tools, the model as resources, and, when the model may change, a prompt that starts a build. */
export function createServer(session: Session): McpServer {
    const resources: Resource[] = [
        {
            uri: 'model://summary',
            name: 'summary',
            title: 'Model summary',
            description: 'The bodies, their counts, volumes and bounds.',
            mimeType: 'application/json',
            read: async () => JSON.stringify({
                units: session.model.units,
                bodies: session.model.list().map((b) => ({ name: b.name, ...kernelQuery(b.mesh)!.counts() })),
            }, null, 2),
        },
        {
            uri: 'model://file',
            name: 'file',
            title: 'Model file',
            description: 'The whole model as it would be saved (JSON).',
            mimeType: 'application/json',
            read: async () => JSON.stringify(session.model.toFile()),
        },
    ];
    const prompts: Prompt[] = session.editable
        ? [{
            name: 'build',
            title: 'Build a model',
            description: 'Build a model from a description, checking it by eye as it goes.',
            arguments: [{ name: 'description', description: 'What to build, with sizes.', required: true }],
            get: (args) => BUILD_PROMPT(args.description ?? 'a small pavilion'),
        }]
        : [];
    return new McpServer({
        name: SERVER_NAME,
        title: 'Commonplace kernel',
        version: SERVER_VERSION,
        instructions: INSTRUCTIONS,
        tools: buildTools(session),
        resources,
        prompts,
    });
}
