/**
 * A Model Context Protocol server, transport-free: `handle` takes one
 * JSON-RPC 2.0 message and returns the response, or `null` for a
 * notification. The stdio entry (`main.ts`) and the tests only carry
 * the messages.
 *
 * It serves tools, resources and prompts, the parts of the protocol an
 * agent uses to build a model. Tool input is checked against each tool's
 * schema before the tool runs; a bad input, a refusal or a failure is a
 * tool result with `isError`, which the protocol treats as something the
 * agent can read and correct.
 */
import { z } from 'zod';

/** Protocol revisions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** One incoming JSON-RPC 2.0 message: a request, a notification, or a response sent to this server. */
export interface JsonRpcMessage {
    /** The protocol version. Always `'2.0'`. */
    readonly jsonrpc: '2.0';
    /** The request's id. Absent on a notification. */
    readonly id?: string | number | null;
    /** The method called, such as `tools/call`. */
    readonly method?: string;
    /** The method's arguments. */
    readonly params?: unknown;
    /** The result, when the message is a response. */
    readonly result?: unknown;
    /** The error, when the message is a response that failed. */
    readonly error?: unknown;
}

/** The server's answer to one request. */
export interface JsonRpcResponse {
    /** The protocol version. Always `'2.0'`. */
    readonly jsonrpc: '2.0';
    /** The id of the request this answers, or `null` when the request could not be read. */
    readonly id: string | number | null;
    /** The result, when the request succeeded. */
    readonly result?: unknown;
    /** Why the request failed, when it did. A tool that refuses still succeeds here and says so in its `ToolResult`. */
    readonly error?: {
        /** The JSON-RPC error code. */
        readonly code: number;
        /** One sentence saying what went wrong. */
        readonly message: string;
        /** More about the error, when there is more to say. */
        readonly data?: unknown;
    };
}

/** One piece of a tool's answer: text, or an image. */
export type ToolContent =
    | {
        /** Text. */
        readonly type: 'text';
        /** The text. */
        readonly text: string;
    }
    | {
        /** An image. */
        type: 'image';
        /** The image, base64-encoded. */
        readonly data: string;
        /** The image's media type, such as `image/png`. */
        readonly mimeType: string;
    };

/** What a tool answers: content for the agent to read, and whether the call failed. */
export interface ToolResult {
    /** The answer, as text and images. */
    readonly content: readonly ToolContent[];
    /** The same answer as data, for an agent that reads it as JSON. */
    readonly structuredContent?: Record<string, unknown>;
    /** True when the tool refused or failed. The content then says why, so the agent can correct the call. */
    readonly isError?: boolean;
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
    name: string;
    title: string;
    description: string;
    input: S;
    /** Reads only: the model is the same after it. */
    readOnly?: boolean;
    /** Removes something the agent made (a body, a step of history). */
    destructive?: boolean;
    run: (input: z.infer<S>) => Promise<ToolResult>;
}

export function defineTool<S extends z.ZodType>(tool: ToolDefinition<S>): ToolDefinition {
    return tool as unknown as ToolDefinition;
}

export interface Resource {
    uri: string;
    name: string;
    title?: string;
    description?: string;
    mimeType: string;
    read: () => Promise<string>;
}

export interface Prompt {
    name: string;
    title?: string;
    description: string;
    arguments?: { name: string; description: string; required?: boolean }[];
    get: (args: Record<string, string>) => string;
}

export interface ServerOptions {
    name: string;
    title: string;
    version: string;
    instructions: string;
    tools: readonly ToolDefinition[];
    resources?: readonly Resource[];
    prompts?: readonly Prompt[];
    /**
     * The ids that name things now, by kind. Given, every id field of a
     * listed tool carries them as an `enum`, so a client that decodes
     * against the schema can only name a thing that exists; the server
     * then says the tool list changed after every edit. Off when left out.
     */
    ids?: () => IdsNow;
}

/** The ids that name things now, by kind (see `ServerOptions.ids`). */
export interface IdsNow {
    /** The ids of every face. */
    readonly faces: readonly string[];
    /** The ids of every edge, each edge once. */
    readonly edges: readonly string[];
    /** The ids of every vertex. */
    readonly vertices: readonly string[];
}

/** A message the server sends unasked: a JSON-RPC notification, with no id and no answer. */
export interface JsonRpcNotification {
    /** Always `'2.0'`. */
    readonly jsonrpc: '2.0';
    /** What the server is telling the client, such as `notifications/tools/list_changed`. */
    readonly method: string;
}

/** Which ids a field takes, read off its name: faces, edges, vertices, or any entity. */
function idKindOf(field: string): keyof IdsNow | 'entities' | null {
    if (/(^|[a-z])(f|F)aceIds?$/.test(field)) return 'faces';
    if (/(^|[a-z])(e|E)dgeIds?$/.test(field)) return 'edges';
    if (/(^|[a-z])(v|V)ertexIds?$/.test(field)) return 'vertices';
    if (/^entityIds?$/.test(field)) return 'entities';
    return null;
}

/** `schema` with an `enum` of the ids now on every id field, at any depth. */
function withIdEnums(schema: unknown, ids: IdsNow): unknown {
    if (Array.isArray(schema)) return schema.map((s) => withIdEnums(s, ids));
    if (!schema || typeof schema !== 'object') return schema;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema as Record<string, unknown>)) out[key] = withIdEnums(value, ids);
    const properties = out.properties as Record<string, Record<string, unknown>> | undefined;
    if (properties) {
        for (const [field, property] of Object.entries(properties)) {
            const kind = idKindOf(field);
            if (!kind) continue;
            const names = kind === 'entities' ? [...ids.faces, ...ids.edges, ...ids.vertices] : ids[kind];
            if (names.length === 0) continue;
            if (property.type === 'string') properties[field] = { ...property, enum: [...names] };
            else if (property.type === 'array' && (property.items as { type?: string } | undefined)?.type === 'string') {
                properties[field] = { ...property, items: { ...(property.items as object), enum: [...names] } };
            }
        }
    }
    return out;
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const RESOURCE_NOT_FOUND = -32002;

/** A tool's JSON Schema, as the protocol lists it: an object schema without the draft marker. */
function inputSchemaOf(schema: z.ZodType): Record<string, unknown> {
    const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    delete json.$schema;
    return json;
}

/**
 * A tool's input that refuses fields it does not know, so a misspelled
 * field (`dryrun` for `dryRun`) is an invalid operand rather than a field
 * dropped without a word. Only the top level: a nested shape is the
 * tool's own.
 */
function strictInput(schema: z.ZodType): z.ZodType {
    return schema instanceof z.ZodObject ? schema.strict() : schema;
}

/** A zod error as sentences an agent can act on. */
function describeIssues(error: z.ZodError): string {
    return error.issues
        .map((i) => `${i.path.length > 0 ? i.path.join('.') : 'input'}: ${i.message}`)
        .join('; ');
}

/** A Model Context Protocol server with no transport of its own: `handle` takes one JSON-RPC message and returns the response. */
export class McpServer {
    private readonly tools: Map<string, ToolDefinition>;
    private readonly listedTools: unknown[];

    private readonly options: ServerOptions;
    private readonly notifications: JsonRpcNotification[] = [];

    constructor(options: ServerOptions) {
        this.options = options;
        this.tools = new Map(options.tools.map((t) => [t.name, { ...t, input: strictInput(t.input) }]));
        this.listedTools = [...this.tools.values()].map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: inputSchemaOf(t.input),
            annotations: {
                title: t.title,
                readOnlyHint: t.readOnly ?? false,
                destructiveHint: t.destructive ?? false,
                idempotentHint: t.readOnly ?? false,
                openWorldHint: false,
            },
        }));
    }

    /** Answer one message: a response, or `null` for a notification or a response sent to us. */
    async handle(message: unknown): Promise<JsonRpcResponse | null> {
        if (!message || typeof message !== 'object' || (message as JsonRpcMessage).jsonrpc !== '2.0') {
            return { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Not a JSON-RPC 2.0 message.' } };
        }
        const m = message as JsonRpcMessage;
        if (m.method === undefined) return null; // a response to a request we never send
        const isNotification = m.id === undefined;
        const id = m.id ?? null;
        try {
            const result = await this.dispatch(m.method, (m.params ?? {}) as Record<string, unknown>);
            return isNotification ? null : { jsonrpc: '2.0', id, result };
        } catch (error) {
            if (isNotification) return null;
            if (error instanceof RpcError) return { jsonrpc: '2.0', id, error: { code: error.code, message: error.message } };
            return { jsonrpc: '2.0', id, error: { code: INTERNAL_ERROR, message: error instanceof Error ? error.message : String(error) } };
        }
    }

    /**
     * The notifications the server has to send since this was last called
     * (with `ServerOptions.ids`, that the tool list changed): the
     * transport writes them after the response.
     */
    takeNotifications(): JsonRpcNotification[] {
        return this.notifications.splice(0);
    }

    /** Parse one line of the stdio transport and answer it. */
    async handleLine(line: string): Promise<JsonRpcResponse | null> {
        let message: unknown;
        try {
            message = JSON.parse(line);
        } catch {
            return { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'The line is not JSON.' } };
        }
        return this.handle(message);
    }

    private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
        const { resources = [], prompts = [] } = this.options;
        switch (method) {
            case 'initialize': {
                const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
                const protocolVersion = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
                return {
                    protocolVersion,
                    capabilities: {
                        tools: { listChanged: this.options.ids !== undefined },
                        ...(resources.length > 0 ? { resources: { subscribe: false, listChanged: false } } : {}),
                        ...(prompts.length > 0 ? { prompts: { listChanged: false } } : {}),
                    },
                    serverInfo: { name: this.options.name, title: this.options.title, version: this.options.version },
                    instructions: this.options.instructions,
                };
            }
            case 'ping':
                return {};
            case 'notifications/initialized':
            case 'notifications/cancelled':
                return {};
            case 'tools/list': {
                const ids = this.options.ids?.();
                return { tools: ids ? this.listedTools.map((t) => withIdEnums(t, ids)) : this.listedTools };
            }
            case 'tools/call': {
                const result = await this.callTool(params);
                const tool = this.tools.get(String(params.name));
                if (this.options.ids && !result.isError && tool && !tool.readOnly) {
                    this.notifications.push({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
                }
                return result;
            }
            case 'resources/list':
                return {
                    resources: resources.map((r) => ({ uri: r.uri, name: r.name, title: r.title, description: r.description, mimeType: r.mimeType })),
                };
            case 'resources/templates/list':
                return { resourceTemplates: [] };
            case 'resources/read': {
                const resource = resources.find((r) => r.uri === params.uri);
                if (!resource) throw new RpcError(RESOURCE_NOT_FOUND, `No resource ${String(params.uri)}.`);
                return { contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: await resource.read() }] };
            }
            case 'prompts/list':
                return { prompts: prompts.map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments ?? [] })) };
            case 'prompts/get': {
                const prompt = prompts.find((p) => p.name === params.name);
                if (!prompt) throw new RpcError(INVALID_PARAMS, `No prompt ${String(params.name)}.`);
                const args = (params.arguments ?? {}) as Record<string, string>;
                return {
                    description: prompt.description,
                    messages: [{ role: 'user', content: { type: 'text', text: prompt.get(args) } }],
                };
            }
            default:
                throw new RpcError(METHOD_NOT_FOUND, `No method ${method}.`);
        }
    }

    private async callTool(params: Record<string, unknown>): Promise<ToolResult> {
        const tool = typeof params.name === 'string' ? this.tools.get(params.name) : undefined;
        if (!tool) throw new RpcError(INVALID_PARAMS, `No tool ${String(params.name)}.`);
        const parsed = tool.input.safeParse(params.arguments ?? {});
        if (!parsed.success) {
            const message = `Invalid operands for ${tool.name}: ${describeIssues(parsed.error)}`;
            return errorResult(message, { code: 'invalid-operands', message, kind: 'operands' });
        }
        try {
            return await tool.run(parsed.data);
        } catch (error) {
            const message = `${tool.name} failed inside the kernel.`;
            return errorResult(`${message} (${error instanceof Error ? error.message : String(error)})`, {
                code: 'threw', message, kind: 'internal', cause: error instanceof Error ? error.message : String(error),
            });
        }
    }
}

class RpcError extends Error {
    readonly code: number;

    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

/** A tool result an agent reads as a failure it can correct. */
export function errorResult(text: string, structured?: Record<string, unknown>): ToolResult {
    return { content: [{ type: 'text', text }], ...(structured ? { structuredContent: structured } : {}), isError: true };
}

/** A tool result: a sentence for the agent, and the same facts as data. */
export function okResult(text: string, structured?: Record<string, unknown>): ToolResult {
    const content: ToolContent[] = [{ type: 'text', text: structured ? `${text}\n${JSON.stringify(structured)}` : text }];
    return { content, ...(structured ? { structuredContent: structured } : {}) };
}
