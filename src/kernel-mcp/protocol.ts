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

export interface JsonRpcMessage {
    readonly jsonrpc: '2.0';
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: unknown;
    readonly result?: unknown;
    readonly error?: unknown;
}

export interface JsonRpcResponse {
    readonly jsonrpc: '2.0';
    readonly id: string | number | null;
    readonly result?: unknown;
    readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

export type ToolContent =
    | { readonly type: 'text'; readonly text: string }
    | { type: 'image'; readonly data: string; readonly mimeType: string };

export interface ToolResult {
    readonly content: readonly ToolContent[];
    readonly structuredContent?: Record<string, unknown>;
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

/** A zod error as sentences an agent can act on. */
export function describeIssues(error: z.ZodError): string {
    return error.issues
        .map((i) => `${i.path.length > 0 ? i.path.join('.') : 'input'}: ${i.message}`)
        .join('; ');
}

export class McpServer {
    private readonly tools: Map<string, ToolDefinition>;
    private readonly listedTools: unknown[];

    private readonly options: ServerOptions;

    constructor(options: ServerOptions) {
        this.options = options;
        this.tools = new Map(options.tools.map((t) => [t.name, t]));
        this.listedTools = options.tools.map((t) => ({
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
                        tools: { listChanged: false },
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
            case 'tools/list':
                return { tools: this.listedTools };
            case 'tools/call':
                return this.callTool(params);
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
        if (!parsed.success) return errorResult(`Invalid input for ${tool.name}: ${describeIssues(parsed.error)}`, { code: 'invalid-input' });
        try {
            return await tool.run(parsed.data);
        } catch (error) {
            return errorResult(`${tool.name} failed: ${error instanceof Error ? error.message : String(error)}`, { code: 'failed' });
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
