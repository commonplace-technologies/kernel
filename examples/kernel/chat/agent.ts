/**
 * The conversation: Claude, called from this page with the person's own
 * API key, driving the kernel's MCP tools in the kernel worker. The loop
 * is the plain tool-use loop: send the conversation and the tools, run
 * each tool the reply asks for, send the results back, until Claude
 * answers without a tool call.
 *
 * The key goes from this page to api.anthropic.com and nowhere else: the
 * SDK's browser mode sends the request straight from the browser (the
 * `anthropic-dangerous-direct-browser-access` header), with no server of
 * ours between.
 */
import Anthropic from '@anthropic-ai/sdk';

/** A model the person can choose, with its list prices in US dollars per million tokens. */
export interface ModelChoice {
    id: string;
    label: string;
    input: number;
    output: number;
    /** Refusals re-run on another model on the server; progress notes between tool calls. */
    fallbacks: boolean;
}

export const MODELS: readonly ModelChoice[] = [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', input: 4, output: 20, fallbacks: true },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', input: 2, output: 10, fallbacks: true },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', input: 0.1, output: 0.5, fallbacks: false },
];

/** What a tool answered, as the MCP server returns it. */
export interface ToolResult {
    content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
    isError?: boolean;
}

/** An MCP tool as `tools/list` lists it. */
export interface McpTool {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

/** What the page shows as the conversation goes. */
export interface AgentEvents {
    /** A new reply from Claude begins. */
    reply(): void;
    /** More of the reply's text. */
    text(delta: string): void;
    /** A progress note Claude wrote between tool calls. */
    note(delta: string): void;
    tool(id: string, name: string, input: unknown): void;
    toolDone(id: string, result: ToolResult): void;
    /** Tokens and dollars spent so far in this conversation. */
    spent(totals: Spend): void;
}

export interface Spend {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    dollars: number;
}

const BROWSER_NOTE = [
    'You are working in a web page. The person sees the model in a 3D view beside this chat; it redraws after every edit,',
    'so you need not describe the shape at length. There is one model; save and the exports offer the file to the person',
    'as a download in the chat. Keep replies short and plain: say what you built, with its main sizes, and what to try next.',
    'The person may attach a hand sketch, a photo or rendering, or technical drawings (plans, sections, elevations, as images',
    'or a PDF set). Read the form and the sizes from them: use written dimensions and scale bars first, then known sizes',
    '(a door about 2.1 m high, a step about 0.18 m); say which sizes you assumed. Read a set of drawings together, matching',
    'plan to elevation. Build the main masses first, check with view against the drawing, then add openings and detail.',
].join(' ');

/** An image or PDF the person attached, as base64. */
export interface Attachment {
    name: string;
    mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'application/pdf';
    data: string;
}

export class Agent {
    private messages: Anthropic.Beta.BetaMessageParam[] = [];
    private readonly spend: Spend = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, dollars: 0 };

    private readonly tools: readonly McpTool[];
    private readonly instructions: string;
    private readonly callTool: (name: string, input: unknown) => Promise<ToolResult>;

    constructor(tools: readonly McpTool[], instructions: string, callTool: (name: string, input: unknown) => Promise<ToolResult>) {
        this.tools = tools;
        this.instructions = instructions;
        this.callTool = callTool;
    }

    /** Forget the conversation (the model is the worker's: reset it there). */
    reset(): void {
        this.messages = [];
    }

    /**
     * Send one message and run the tool loop until Claude answers. Throws
     * the SDK's errors (a refused key, a rate limit); a stop through
     * `signal` drops the reply in progress and keeps the rest.
     */
    async send(text: string, attachments: readonly Attachment[], apiKey: string, choice: ModelChoice, events: AgentEvents, signal: AbortSignal): Promise<string | null> {
        const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
        const content: Anthropic.Beta.BetaContentBlockParam[] = attachments.map((a) => (a.mediaType === 'application/pdf'
            ? { type: 'document' as const, title: a.name, source: { type: 'base64' as const, media_type: a.mediaType, data: a.data } }
            : { type: 'image' as const, source: { type: 'base64' as const, media_type: a.mediaType, data: a.data } }));
        content.push({ type: 'text', text: text || 'Model what this shows.' });
        this.messages.push({ role: 'user', content });
        const tools: Anthropic.Beta.BetaToolUnion[] = this.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
        }));
        for (;;) {
            events.reply();
            const stream = client.beta.messages.stream({
                model: choice.id,
                max_tokens: 64000,
                system: `${this.instructions}\n\n${BROWSER_NOTE}`,
                tools,
                messages: this.messages,
                // The tools and the conversation so far are read from the cache on the next turn.
                cache_control: { type: 'ephemeral' },
                output_config: { effort: 'medium' },
                ...(choice.fallbacks
                    ? {
                        thinking: { type: 'adaptive', display: 'updates' },
                        fallbacks: 'default',
                        betas: ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'],
                    }
                    : { thinking: { type: 'adaptive' } }),
            }, { signal });
            for await (const event of stream) {
                if (event.type !== 'content_block_delta') continue;
                if (event.delta.type === 'text_delta') events.text(event.delta.text);
                else if (event.delta.type === 'thinking_delta') events.note(event.delta.thinking);
            }
            const message = await stream.finalMessage();
            this.count(message.usage, choice, events);
            const uses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
            if (message.stop_reason === 'max_tokens' && uses.length > 0) {
                // A tool call cut off mid-input is never run; the turn is dropped.
                return 'The reply ran past its length limit in the middle of a tool call, so that call was not run. Ask again in smaller steps.';
            }
            this.messages.push({ role: 'assistant', content: message.content as Anthropic.Beta.BetaContentBlockParam[] });
            if (message.stop_reason === 'refusal') return 'Claude declined to continue this request.';
            if (message.stop_reason !== 'tool_use' || uses.length === 0) return null;
            // Every call gets its result, in one message, even when stopped part way.
            const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
            for (const use of uses) {
                events.tool(use.id, use.name, use.input);
                const result = signal.aborted
                    ? { content: [{ type: 'text' as const, text: 'Not run: the person stopped the conversation.' }], isError: true }
                    : await this.callTool(use.name, use.input);
                events.toolDone(use.id, result);
                results.push({
                    type: 'tool_result',
                    tool_use_id: use.id,
                    is_error: result.isError ?? false,
                    content: result.content.map((c) => (c.type === 'text'
                        ? { type: 'text' as const, text: c.text }
                        : { type: 'image' as const, source: { type: 'base64' as const, media_type: c.mimeType as 'image/png', data: c.data } })),
                });
            }
            this.messages.push({ role: 'user', content: results });
            if (signal.aborted) return null;
        }
    }

    private count(usage: Anthropic.Beta.BetaUsage, choice: ModelChoice, events: AgentEvents): void {
        const s = this.spend;
        const input = usage.input_tokens ?? 0;
        const read = usage.cache_read_input_tokens ?? 0;
        const write = usage.cache_creation_input_tokens ?? 0;
        const output = usage.output_tokens ?? 0;
        s.input += input; s.cacheRead += read; s.cacheWrite += write; s.output += output;
        // Cache reads cost a tenth of input; five-minute cache writes a quarter more.
        s.dollars += (input * choice.input + read * choice.input * 0.1 + write * choice.input * 1.25 + output * choice.output) / 1e6;
        events.spent({ ...s });
    }
}
