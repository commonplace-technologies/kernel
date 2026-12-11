/**
 * Kernel chat: a conversation with Claude that builds a model with the
 * kernel's MCP tools, beside a view of the model. The person brings their
 * own Anthropic API key; it is kept in this browser and sent only to
 * api.anthropic.com. The kernel runs in a worker on this page
 * (`kernel.worker.ts`); the view is the testbed's (`../testbed/view.ts`).
 */
import './chat.css';
import Anthropic from '@anthropic-ai/sdk';
import type { MeshDrawing } from '../testbed/protocol';
import { View, type ViewName } from '../testbed/view';
import { Agent, MODELS, type Attachment, type McpTool, type ToolResult } from './agent';
import type { OutputFile, PageMessage, WorkerMessage } from './protocol';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ---- The key: this browser only ---------------------------------------------

const KEY = 'commonplace-kernel-chat.anthropic-key';
const MODEL_CHOICE = 'commonplace-kernel-chat.model';

function storedKey(): string | null {
    return localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY);
}

function storeKey(key: string, remember: boolean): void {
    forgetKey();
    (remember ? localStorage : sessionStorage).setItem(KEY, key);
}

function forgetKey(): void {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
}

const keyPanel = $<HTMLFormElement>('key-panel');
const keyInput = $<HTMLInputElement>('key');
const rememberBox = $<HTMLInputElement>('remember');
const forgetButton = $<HTMLButtonElement>('forget');
const keyCancel = $<HTMLButtonElement>('key-cancel');

function showKeyPanel(show: boolean): void {
    keyPanel.hidden = !show;
    const has = storedKey() !== null;
    forgetButton.hidden = !has;
    keyCancel.hidden = !has;
    keyInput.value = '';
    if (show) keyInput.focus();
}

keyPanel.addEventListener('submit', (event) => {
    event.preventDefault();
    const key = keyInput.value.trim();
    if (!key) return;
    storeKey(key, rememberBox.checked);
    showKeyPanel(false);
    $<HTMLTextAreaElement>('prompt').focus();
});
forgetButton.addEventListener('click', () => { forgetKey(); showKeyPanel(true); });
keyCancel.addEventListener('click', () => showKeyPanel(false));
$('key-button').addEventListener('click', () => showKeyPanel(keyPanel.hidden));
showKeyPanel(storedKey() === null);

// ---- The model picker -------------------------------------------------------

const modelSelect = $<HTMLSelectElement>('model');
for (const m of MODELS) modelSelect.add(new Option(`${m.label} ($${m.input}/$${m.output} per M tokens)`, m.id));
modelSelect.value = localStorage.getItem(MODEL_CHOICE) ?? MODELS[0].id;
if (!MODELS.some((m) => m.id === modelSelect.value)) modelSelect.value = MODELS[0].id;
modelSelect.addEventListener('change', () => localStorage.setItem(MODEL_CHOICE, modelSelect.value));

// ---- The view ---------------------------------------------------------------

const status = $('status');
const viewHost = $('view');
const view = new View(viewHost, () => { /* picking is the testbed's; here the view only shows */ });
let shownOnce = false;

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
    button.addEventListener('click', () => {
        const name = button.dataset.view!;
        if (name === 'fit') view.fit(); else view.setView(name as ViewName);
    });
}
const projectionButton = $('projection');
projectionButton.addEventListener('click', () => {
    view.setParallel(!view.isParallel);
    projectionButton.setAttribute('aria-pressed', String(view.isParallel));
});
const softButton = $('soft');
softButton.addEventListener('click', () => {
    view.setSoftVisible(!view.showSoft);
    softButton.setAttribute('aria-pressed', String(view.showSoft));
});
viewHost.addEventListener('keydown', (event) => {
    const keys: Record<string, () => void> = {
        f: () => view.fit(), 1: () => view.setView('top'), 2: () => view.setView('front'), 3: () => view.setView('iso'),
        p: () => projectionButton.click(), s: () => softButton.click(),
        '+': () => view.zoom(0.85), '=': () => view.zoom(0.85), '-': () => view.zoom(1 / 0.85),
    };
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const step = arrows[event.key];
    if (step) { event.preventDefault(); view.nudge(step[0], step[1], event.shiftKey); return; }
    const action = keys[event.key.toLowerCase()];
    if (action && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); action(); }
});

function showScene(meshes: MeshDrawing[], summary: string): void {
    view.setMeshes(meshes);
    if (meshes.length > 0 && !shownOnce) { view.fit(); shownOnce = true; }
    if (meshes.length === 0) shownOnce = false;
    status.textContent = summary;
}

// ---- The kernel worker ------------------------------------------------------

const worker = new Worker(new URL('./kernel.worker.ts', import.meta.url), { type: 'module', name: 'kernel-chat' });
const send = (message: PageMessage): void => worker.postMessage(message);
const pending = new Map<number, (response: unknown) => void>();
let nextId = 1;
let onFile: (file: OutputFile) => void = () => { /* set while a reply runs */ };

worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
    const m = event.data;
    if (m.type === 'rpc') { pending.get(m.id)?.(m.response); pending.delete(m.id); }
    else if (m.type === 'scene') showScene(m.meshes, m.summary);
    else if (m.type === 'file') onFile(m.file);
    else if (m.type === 'opened') {
        if (m.error) addError(`That file could not be opened: ${m.error}`);
        else addNote('Opened the model. Claude sees it from its next message.');
    }
};

/** One MCP request to the worker's server. */
async function rpc(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = nextId++;
    const response = await new Promise<unknown>((resolve) => {
        pending.set(id, resolve);
        send({ type: 'rpc', id, message: { jsonrpc: '2.0', id, method, params } });
    }) as { result?: Record<string, unknown>; error?: { message: string } };
    if (response.error) throw new Error(response.error.message);
    return response.result ?? {};
}

const callTool = async (name: string, input: unknown): Promise<ToolResult> => {
    try {
        return await rpc('tools/call', { name, arguments: input }) as unknown as ToolResult;
    } catch (e) {
        return { content: [{ type: 'text', text: `${name} failed: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
    }
};

const agentReady: Promise<Agent> = (async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'kernel-chat', version: '1' } });
    const { tools } = await rpc('tools/list') as { tools: McpTool[] };
    status.textContent = `Kernel ready: ${tools.length} tools`;
    return new Agent(tools, String(init.instructions ?? ''), callTool);
})();
agentReady.catch((e: unknown) => { status.textContent = 'The kernel did not load'; addError(String(e)); });

// ---- The transcript ---------------------------------------------------------

const transcript = $('transcript');
const atBottom = (): boolean => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
function follow(stick: boolean): void {
    if (stick) transcript.scrollTop = transcript.scrollHeight;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** Claude's text as paragraphs, lists, `code` and **bold**: built as nodes, never as HTML. */
function renderText(host: HTMLElement, text: string): void {
    host.replaceChildren();
    const inline = (parent: HTMLElement, line: string) => {
        for (const part of line.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
            if (part.startsWith('`') && part.endsWith('`') && part.length > 2) parent.append(el('code', undefined, part.slice(1, -1)));
            else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) parent.append(el('strong', undefined, part.slice(2, -2)));
            else if (part) parent.append(part);
        }
    };
    for (const block of text.split(/\n{2,}/)) {
        const lines = block.split('\n').filter((l) => l.trim() !== '');
        if (lines.length === 0) continue;
        const bullet = /^\s*[-*]\s+/;
        const numbered = /^\s*\d+[.)]\s+/;
        if (lines.every((l) => bullet.test(l)) || lines.every((l) => numbered.test(l))) {
            const list = el(bullet.test(lines[0]) ? 'ul' : 'ol');
            for (const l of lines) { const item = el('li'); inline(item, l.replace(bullet, '').replace(numbered, '')); list.append(item); }
            host.append(list);
        } else {
            const p = el('p');
            lines.forEach((l, i) => { if (i > 0) p.append(el('br')); inline(p, l.replace(/^#+\s+/, '')); });
            host.append(p);
        }
    }
}

function turn(who: 'You' | 'Claude', className: string): HTMLElement {
    transcript.querySelector('.welcome')?.remove();
    const node = el('div', `turn ${className}`);
    node.append(el('div', 'turn-who', who));
    transcript.append(node);
    return node;
}

function addError(text: string): void {
    const stick = atBottom();
    transcript.append(el('p', 'error-line', text));
    follow(stick);
}

function addNote(text: string): void {
    const stick = atBottom();
    transcript.append(el('p', 'note', text));
    follow(stick);
}

/** A tool's input as one short line: its values without the JSON quotes. */
function brief(input: unknown): string {
    const text = JSON.stringify(input) ?? '';
    return text.length > 90 ? `${text.slice(0, 87)}…` : text;
}

// ---- Attachments: sketches, photos, renderings, drawing sets ----------------

/** The long edge an image is sent at: larger ones are scaled down here, as the API would, to save the upload. */
const IMAGE_EDGE = 1568;
const MAX_ATTACHMENTS = 20;
const MAX_PDF_BYTES = 32 * 1024 * 1024;

interface Attached extends Attachment {
    /** What the tray and the sent turn show: an object URL of the image, or null for a PDF. */
    preview: string | null;
}

const tray = $<HTMLUListElement>('tray');
const attached: Attached[] = [];

function base64(bytes: Uint8Array): string {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
}

async function readAttachment(file: File): Promise<Attached> {
    if (file.type === 'application/pdf') {
        if (file.size > MAX_PDF_BYTES) throw new Error(`${file.name} is larger than 32 MB.`);
        return { name: file.name, mediaType: 'application/pdf', data: base64(new Uint8Array(await file.arrayBuffer())), preview: null };
    }
    if (!file.type.startsWith('image/')) throw new Error(`${file.name || 'That file'} is not an image or a PDF.`);
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    // Line work stays PNG (sharp lines); photos go as JPEG (smaller).
    const mediaType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The image could not be read.'))), mediaType, 0.9));
    return { name: file.name || 'pasted image', mediaType, data: base64(new Uint8Array(await blob.arrayBuffer())), preview: URL.createObjectURL(blob) };
}

function thumb(item: Attached): HTMLLIElement {
    const li = el('li');
    if (item.preview) {
        const img = el('img');
        img.src = item.preview;
        img.alt = item.name;
        img.title = item.name;
        li.append(img);
    } else li.append(el('span', 'doc', `PDF: ${item.name}`));
    return li;
}

function drawTray(): void {
    tray.replaceChildren(...attached.map((item, i) => {
        const li = thumb(item);
        const remove = el('button', undefined, '×');
        remove.type = 'button';
        remove.title = `Remove ${item.name}`;
        remove.setAttribute('aria-label', `Remove ${item.name}`);
        remove.addEventListener('click', () => { attached.splice(i, 1); drawTray(); });
        li.append(remove);
        return li;
    }));
    tray.hidden = attached.length === 0;
}

async function attach(files: Iterable<File>): Promise<void> {
    for (const file of files) {
        if (attached.length >= MAX_ATTACHMENTS) { addError(`At most ${MAX_ATTACHMENTS} attachments a message.`); break; }
        try { attached.push(await readAttachment(file)); } catch (e) { addError(e instanceof Error ? e.message : String(e)); }
    }
    drawTray();
}

const attachInput = $<HTMLInputElement>('attach-file');
$('attach').addEventListener('click', () => attachInput.click());
attachInput.addEventListener('change', () => { void attach([...(attachInput.files ?? [])]); attachInput.value = ''; });
const chatPane = document.querySelector<HTMLElement>('.chat-pane')!;
chatPane.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    chatPane.classList.add('dropping');
});
chatPane.addEventListener('dragleave', (event) => { if (!chatPane.contains(event.relatedTarget as Node)) chatPane.classList.remove('dropping'); });
chatPane.addEventListener('drop', (event) => {
    chatPane.classList.remove('dropping');
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    void attach([...event.dataTransfer.files]);
});
document.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    void attach(files);
});

// ---- Sending ----------------------------------------------------------------

const form = $<HTMLFormElement>('composer');
const prompt = $<HTMLTextAreaElement>('prompt');
const sendButton = $<HTMLButtonElement>('send');
const stopButton = $<HTMLButtonElement>('stop');
const spent = $('spent');
let running: AbortController | null = null;

async function submit(text: string): Promise<void> {
    const key = storedKey();
    if (!key) { showKeyPanel(true); return; }
    const agent = await agentReady;
    const choice = MODELS.find((m) => m.id === modelSelect.value) ?? MODELS[0];
    const files = attached.splice(0);
    drawTray();
    const user = turn('You', 'turn-user');
    if (text) user.append(el('div', 'turn-body', text));
    if (files.length > 0) {
        const list = el('ul', 'sent-files');
        list.append(...files.map(thumb));
        user.append(list);
    }
    follow(true);

    running = new AbortController();
    sendButton.hidden = true;
    stopButton.hidden = false;
    prompt.value = '';

    let body: HTMLElement | null = null;
    let reply = '';
    let note: HTMLElement | null = null;
    let lastTool: HTMLElement | null = null;
    let current: HTMLElement | null = null;
    const tools = new Map<string, HTMLDetailsElement>();
    const claude = (): HTMLElement => (current ??= turn('Claude', 'turn-claude'));
    onFile = (file) => {
        const stick = atBottom();
        // Under the tool call that made it.
        let files = lastTool?.nextElementSibling?.classList.contains('files') ? lastTool.nextElementSibling as HTMLElement : null;
        if (!files) {
            files = el('div', 'files');
            if (lastTool) lastTool.after(files); else claude().append(files);
        }
        const link = el('a', undefined, file.name);
        link.href = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.mimeType }));
        link.download = file.name;
        files.append(link);
        follow(stick);
    };
    try {
        const notice = await agent.send(text, files, key, choice, {
            reply: () => { body = null; reply = ''; note = null; },
            text: (delta) => {
                const stick = atBottom();
                body ??= claude().appendChild(el('div', 'turn-body'));
                reply += delta;
                renderText(body, reply);
                follow(stick);
            },
            note: (delta) => {
                const stick = atBottom();
                note ??= claude().appendChild(el('p', 'note'));
                note.textContent += delta;
                follow(stick);
            },
            tool: (id, name, input) => {
                const stick = atBottom();
                const details = el('details', 'tool');
                const summary = el('summary');
                summary.append(el('span', 'tool-name', name), ' ', el('span', 'tool-state', '…'));
                details.append(summary, el('pre', undefined, JSON.stringify(input, null, 2)));
                summary.title = brief(input);
                claude().append(details);
                tools.set(id, details);
                lastTool = details;
                body = null; reply = ''; note = null;
                follow(stick);
            },
            toolDone: (id, result) => {
                const details = tools.get(id);
                if (!details) return;
                const stick = atBottom();
                const refused = result.isError === true;
                details.dataset.state = refused ? 'refused' : 'done';
                const words = result.content.find((c) => c.type === 'text')?.text ?? '';
                details.querySelector('.tool-state')!.textContent = refused ? `refused: ${words.split('\n')[0].slice(0, 120)}` : 'done';
                for (const c of result.content) {
                    if (c.type === 'text') details.append(el('pre', undefined, c.text));
                    else {
                        const img = el('img', 'shot');
                        img.src = `data:${c.mimeType};base64,${c.data}`;
                        img.alt = 'What Claude saw';
                        // A picture Claude looked at stays visible under the line, small.
                        details.after(img);
                    }
                }
                follow(stick);
            },
            spent: (s) => {
                spent.textContent = `$${s.dollars.toFixed(2)}`;
                spent.title = `${s.input + s.cacheRead + s.cacheWrite} tokens in (${s.cacheRead} from the cache), ${s.output} out, at ${choice.label} list prices`;
            },
        }, running.signal);
        if (notice) addError(notice);
    } catch (e) {
        if (e instanceof Anthropic.APIUserAbortError || running?.signal.aborted) addNote('Stopped.');
        else if (e instanceof Anthropic.AuthenticationError) { addError('Anthropic did not accept this API key. Check it and enter it again.'); showKeyPanel(true); }
        else if (e instanceof Anthropic.PermissionDeniedError) addError(`This key may not use ${choice.label}: ${e.message}`);
        else if (e instanceof Anthropic.RateLimitError) addError('Rate limited by Anthropic. Wait a minute and send again.');
        else if (e instanceof Anthropic.APIConnectionError) addError('Could not reach api.anthropic.com. Check your connection (or an extension that blocks it) and send again.');
        else if (e instanceof Anthropic.APIError) addError(`Anthropic answered ${e.status ?? ''}: ${e.message}`);
        else addError(e instanceof Error ? e.message : String(e));
    } finally {
        running = null;
        sendButton.hidden = false;
        stopButton.hidden = true;
        onFile = (file) => { onFileOutside(file); };
        prompt.focus();
    }
}

/** A file that arrives outside a reply (none should): still offered. */
function onFileOutside(file: OutputFile): void {
    const host = transcript.appendChild(el('div', 'files'));
    const link = el('a', undefined, file.name);
    link.href = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.mimeType }));
    link.download = file.name;
    host.append(link);
}
onFile = onFileOutside;

form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = prompt.value.trim();
    if ((text || attached.length > 0) && !running) void submit(text);
});
prompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
});
stopButton.addEventListener('click', () => running?.abort());
for (const button of document.querySelectorAll<HTMLButtonElement>('.suggestion')) {
    button.addEventListener('click', () => { prompt.value = button.textContent ?? ''; form.requestSubmit(); });
}

$('new').addEventListener('click', async () => {
    if (running) return;
    (await agentReady).reset();
    send({ type: 'reset' });
    transcript.replaceChildren();
    addNote('New model and a new conversation.');
});
const openFile = $<HTMLInputElement>('open-file');
$('open').addEventListener('click', () => openFile.click());
openFile.addEventListener('change', async () => {
    const file = openFile.files?.[0];
    openFile.value = '';
    if (file) send({ type: 'open', text: await file.text() });
});
