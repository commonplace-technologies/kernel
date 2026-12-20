/**
 * The kernel's MCP server, assembled: the tools over one open scene, the
 * scene as resources, and a prompt that starts a build.
 */
import { kernelQuery } from '@commonplace-technologies/kernel';
import { version } from '../../package.json';
import { McpServer, type IdsNow, type Prompt, type Resource } from './protocol';
import { buildTools, sceneOf, type Session } from './tools';

/** The name this server gives itself when an MCP client connects. */
export const SERVER_NAME = 'commonplace-kernel';
/** The release this server ships in: the kernel's own version. */
export const SERVER_VERSION: string = version;

/** What every agent is told first: the conventions the tools share. */
export const INSTRUCTIONS = [
    'You are building a 3D scene with a geometry kernel for architecture whose surfaces are made the way paper is: flat',
    'faces, ruled faces, and sheets that bend from flat stock without stretching.',
    'Coordinates are [x, y, z] with Z up, in the scene units (meters unless set_units says otherwise).',
    'The scene holds named models; most tools take `model` (default "main"). unite, subtract and intersect take two models:',
    '`model` becomes the result and `other` stays, so build a cutter in its own model, subtract it, then delete_model it.',
    'Every edit takes dryRun: true to ask whether it would run without making it.',
    'Ids of faces, edges and vertices are opaque strings. Every edit returns the ids it created; an id stays valid until an',
    'edit splits or erases its entity. Find ids with list_faces (filter by `facing`) and list_edges.',
    'A typical move: make_box, then list_faces facing [0,0,1] to get the top, draw_rectangle or draw_circle on it, then',
    'offset mode push the new face (negative distance cuts in).',
    'Each edit commits a valid model or is refused with a code and a reason and changes nothing; read the reason and',
    'try another way. Use view often to see what you built. Nothing is written to disk until save; export_scene writes',
    'STEP, STL or OBJ, and export_paper_pattern lays a model flat for cutting.',
].join(' ');

const BUILD_PROMPT = (description: string): string => [
    `Build this: ${description}`,
    '',
    'Work in steps. First call scene_summary. Plan the parts and their sizes in the scene units. Build the main mass with',
    'make_box, make_cylinder, or a profile (draw_line closed) pushed with offset, revolved, lofted or swept. Cut openings by',
    'subtracting cutter models, or by drawing on a face and pushing it in. After every two or three edits, call',
    'view to check the shape. When it is right, call measure, then save.',
].join('\n');

/** How a server is set up beyond its session. */
export interface ServerSetup {
    /**
     * List the ids that name things now as an `enum` on every id field, and
     * say the tool list changed after every edit, so a client that decodes
     * against the schema can only name a face, edge or vertex that exists.
     * Off by default: the lists grow with the scene.
     */
    readonly idEnums?: boolean;
}

/** Assemble the MCP server for a session: its tools, the scene as resources, and, when the scene may change, a prompt that starts a build. */
export function createServer(session: Session, setup: ServerSetup = {}): McpServer {
    const scene = sceneOf(session);
    const resources: Resource[] = [
        {
            uri: 'scene://summary',
            name: 'summary',
            title: 'Scene summary',
            description: 'The models and their counts.',
            mimeType: 'application/json',
            read: async () => JSON.stringify({
                units: scene.units,
                models: scene.list().map((b) => ({ name: b.name, ...kernelQuery(b.model)!.counts() })),
            }, null, 2),
        },
        {
            uri: 'scene://file',
            name: 'file',
            title: 'Scene file',
            description: 'The whole scene as it would be saved (JSON).',
            mimeType: 'application/json',
            read: async () => JSON.stringify(scene.toFile()),
        },
    ];
    const prompts: Prompt[] = session.editable
        ? [{
            name: 'build',
            title: 'Build',
            description: 'Build a scene from a description, checking it by eye as it goes.',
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
        ...(setup.idEnums ? { ids: () => idsNow(scene) } : {}),
    });
}

/** Every face, edge and vertex id in the scene, for {@link ServerSetup.idEnums}. */
function idsNow(scene: ReturnType<typeof sceneOf>): IdsNow {
    const faces: string[] = [];
    const edges: string[] = [];
    const vertices: string[] = [];
    for (const b of scene.list()) {
        const q = kernelQuery(b.model)!;
        faces.push(...q.faceIds());
        edges.push(...q.edgeIds());
        vertices.push(...q.vertexIds());
    }
    return { faces, edges, vertices };
}
