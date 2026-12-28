/**
 * The script editor: Monaco, loaded after the first run so it never
 * delays the first picture, checking the script as JavaScript against the
 * kernel's own declarations (`generated/kernel-types.json`,
 * `globals.d.ts.txt`), so completion and hover show the API's JSDoc. Until
 * it loads, and if it fails to, the plain textarea is the editor.
 *
 * Code is colored by role, in the palette the API reference uses
 * (`--syn-*` in `testbed.css`): keywords, strings, numbers, types, calls and
 * comments. A call is read from context, a name followed by `(`, so a verb
 * the script calls reads apart from the values it passes.
 *
 * The house face is proportional, and Monaco assumes a monospace face
 * unless told otherwise: lines are wrapped and the cursor placed by
 * measuring the text as drawn.
 */
import type * as Monaco from 'monaco-editor';
import globals from './globals.d.ts.txt?raw';
import { GLOBALS_PATH, SCRIPT_COMPILER_OPTIONS, TYPES_ROOT } from './script-options';


/** Each code role and the token kinds it colors; anything else is ink. */
const CODE_ROLES: Record<string, readonly string[]> = {
    '--syn-keyword': ['keyword'],
    '--syn-string': ['string', 'string.escape', 'regexp'],
    '--syn-number': ['number', 'number.float', 'number.hex', 'number.octal', 'number.binary'],
    '--syn-type': ['type', 'type.identifier'],
    '--syn-call': ['identifier.call'],
    '--syn-comment': ['comment', 'comment.doc'],
};

/** The browser's reading of a color token as `rrggbb`, or `rrggbbaa` when translucent, so `color-mix` and `var()` resolve. */
function hex(name: string): string {
    const probe = document.createElement('span');
    probe.hidden = true;
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const text = getComputedStyle(probe).color;
    probe.remove();
    const n = (text.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
    const rgb = text.startsWith('color(') ? n.slice(0, 3).map((v) => v * 255) : n.slice(0, 3);
    const alpha = n[3] ?? 1;
    const channels = alpha < 1 ? [...rgb, alpha * 255] : rgb;
    return channels.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

/**
 * Monaco's JavaScript grammar with one more rule ahead of its identifiers:
 * a lower-case name followed by `(` is a call (`identifier.call`), unless it
 * is a keyword (`if (`, `while (`).
 */
function withCalls(language: { keywords: string[]; tokenizer: Record<string, unknown[]> }): unknown {
    const common = language.tokenizer.common;
    return {
        ...language,
        tokenizer: {
            ...language.tokenizer,
            common: [[/#?[a-z_$][\w$]*(?=\s*\()/, { cases: { '@keywords': 'keyword', '@default': 'identifier.call' } }], ...common],
        },
    };
}
export interface ScriptEditor {
    get value(): string;
    set value(text: string);
    /** Mark the line a run threw from, or clear the mark. */
    markError(line: number | undefined, message?: string): void;
    /** Replace the text as one edit the person can undo (Ctrl+Z or Cmd+Z). */
    replace(text: string): void;
    /** Mark the lines a conversion from 0.1 left for the person, each with what to write in 0.2. */
    markNotes(notes: readonly { line: number; message: string }[]): void;
    /** Called after the text changes, by typing, pasting or `value`. */
    onChange(listener: () => void): void;
    focus(): void;
}

/** The textarea as an editor: Tab indents, Ctrl/Cmd+Enter runs. */
export function textareaEditor(textarea: HTMLTextAreaElement, run: () => void): ScriptEditor {
    textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(); }
        if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); textarea.setRangeText('    ', textarea.selectionStart, textarea.selectionEnd, 'end'); }
    });
    return {
        get value() { return textarea.value; },
        set value(text: string) { textarea.value = text; textarea.dispatchEvent(new Event('input')); },
        markError() {},
        replace(text) {
            textarea.select();
            // insertText keeps the browser's undo; where it is refused, the text is set.
            if (!document.execCommand('insertText', false, text)) { textarea.value = text; textarea.dispatchEvent(new Event('input')); }
        },
        markNotes() {},
        onChange: (listener) => textarea.addEventListener('input', listener),
        focus: () => textarea.focus(),
    };
}

/** Monaco in place of `textarea`, with its text; `null` if it could not load. */
export async function monacoEditor(textarea: HTMLTextAreaElement, run: () => void): Promise<ScriptEditor | null> {
    try {
        const [main, { default: EditorWorker }, { default: TsWorker }, types, javascript] = await Promise.all([
            // The full editor (its contributions: find, hover, completion …); the type is the package's.
            import('monaco-editor/editor/editor.main.js') as Promise<unknown>,
            import('monaco-editor/editor/editor.worker.js?worker'),
            import('monaco-editor/language/typescript/ts.worker.js?worker'),
            import('virtual:testbed-kernel-types'),
            import('monaco-editor/languages/definitions/javascript/javascript.js'),
        ]);
        const monaco = main as typeof Monaco;
        (globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
            getWorker: (_: string, label: string) => (label === 'typescript' || label === 'javascript' ? new TsWorker() : new EditorWorker()),
        };
        const js = monaco.typescript.javascriptDefaults;
        js.setCompilerOptions({ ...SCRIPT_COMPILER_OPTIONS, lib: [...SCRIPT_COMPILER_OPTIONS.lib] });
        js.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
        js.setEagerModelSync(true);
        const { files } = types.default as { files: Record<string, string> };
        for (const [path, text] of Object.entries(files)) js.addExtraLib(text, `${TYPES_ROOT}${path}`);
        js.addExtraLib(globals, GLOBALS_PATH);

        const dark = window.matchMedia('(prefers-color-scheme: dark)');
        const theme = (): void => {
            const ink = hex('--text-color');
            monaco.editor.defineTheme('testbed', {
                base: dark.matches ? 'vs-dark' : 'vs',
                inherit: false,
                // Ink by default; each code role in its house color.
                rules: [
                    { token: '', foreground: ink },
                    ...Object.entries(CODE_ROLES).flatMap(([name, kinds]) => kinds.map((token) => ({ token, foreground: hex(name).slice(0, 6) }))),
                ],
                colors: {
                    'editor.background': `#${hex('--bg-color')}`, 'editor.foreground': `#${ink}`,
                    'editorLineNumber.foreground': `#${hex('--text-light')}`, 'editorLineNumber.activeForeground': `#${ink}`,
                    'editorCursor.foreground': `#${ink}`,
                    'editor.selectionBackground': `#${hex('--selection')}`,
                    'editor.inactiveSelectionBackground': `#${hex('--selection').slice(0, 6)}80`,
                    'editor.lineHighlightBackground': '#00000000',
                    'editor.lineHighlightBorder': `#${hex('--border-color')}`,
                    'editorIndentGuide.background1': `#${hex('--border-color')}`,
                    'editorIndentGuide.activeBackground1': `#${hex('--border-strong')}`,
                    'editorWidget.background': `#${hex('--bg-color')}`, 'editorWidget.border': `#${hex('--border-strong')}`,
                    'editorHoverWidget.background': `#${hex('--bg-color')}`, 'editorHoverWidget.border': `#${hex('--border-strong')}`,
                    'editorSuggestWidget.background': `#${hex('--bg-color')}`, 'editorSuggestWidget.border': `#${hex('--border-strong')}`,
                    'editorSuggestWidget.selectedBackground': `#${hex('--active-bg')}`,
                    'editorError.foreground': `#${hex('--danger')}`,
                    'scrollbarSlider.background': `#${hex('--border-color')}`,
                    'scrollbarSlider.hoverBackground': `#${hex('--border-strong')}`,
                    'scrollbarSlider.activeBackground': `#${hex('--text-light')}`,
                    'editorOverviewRuler.border': '#00000000',
                    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`editorBracketHighlight.foreground${n}`, `#${ink}`])),
                },
            });
            monaco.editor.setTheme('testbed');
        };
        theme();
        dark.addEventListener('change', theme);

        const host = document.createElement('div');
        host.className = 'editor';
        textarea.replaceWith(host);
        const model = monaco.editor.createModel(textarea.value, 'javascript', monaco.Uri.parse('file:///script.js'));
        // The model's creation loads Monaco's own JavaScript grammar, a little later and on its own
        // schedule; ours, with calls, replaces it once it has, checked by tokenizing a call.
        const grammar = withCalls(javascript.language) as Monaco.languages.IMonarchLanguage;
        const hasCalls = (): boolean => monaco.editor.tokenize('f()', 'javascript')[0]?.[0]?.type.startsWith('identifier.call') ?? false;
        // Watched for a few seconds, since the built-in grammar can arrive after ours and replace it.
        void (async () => {
            for (let tick = 0; tick < 50; tick++) {
                if (!hasCalls()) monaco.languages.setMonarchTokensProvider('javascript', grammar);
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        })();
        const editor = monaco.editor.create(host, {
            model,
            automaticLayout: true,
            minimap: { enabled: false },
            fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
            // The house face is proportional: measure lines as drawn, and wrap them to the pane.
            disableMonospaceOptimizations: true,
            wordWrap: 'on',
            wrappingStrategy: 'advanced',
            wrappingIndent: 'indent',
            scrollbar: { horizontal: 'hidden', verticalScrollbarSize: 10, useShadows: false },
            overviewRulerLanes: 0,
            hideCursorInOverviewRuler: true,
            guides: { indentation: true },
            bracketPairColorization: { enabled: false },
            fontSize: 14,
            lineHeight: 20,
            tabSize: 4,
            scrollBeyondLastLine: false,
            renderLineHighlight: 'line',
            padding: { top: 8, bottom: 8 },
            ariaLabel: 'Script. Ctrl+M or Cmd+M toggles whether Tab moves focus.',
            fixedOverflowWidgets: true,
        });
        // The house face loads after the editor measured its fallback.
        void document.fonts.ready.then(() => monaco.editor.remeasureFonts());
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, run);
        return {
            get value() { return model.getValue(); },
            set value(text: string) {
                model.setValue(text);
                monaco.editor.setModelMarkers(model, 'run', []);
                monaco.editor.setModelMarkers(model, 'from-0.1', []);
            },
            replace(text) {
                editor.pushUndoStop();
                editor.executeEdits('from-0.1', [{ range: model.getFullModelRange(), text }]);
                editor.pushUndoStop();
            },
            markNotes(notes) {
                monaco.editor.setModelMarkers(model, 'from-0.1', notes.map(({ line, message }) => ({
                    severity: monaco.MarkerSeverity.Warning, message: `In 0.2: ${message}`, source: 'kernel 0.1 to 0.2',
                    startLineNumber: line, endLineNumber: line, startColumn: model.getLineFirstNonWhitespaceColumn(line) || 1, endColumn: model.getLineMaxColumn(line),
                })));
            },
            onChange: (listener) => { model.onDidChangeContent(() => listener()); },
            markError(line, message) {
                monaco.editor.setModelMarkers(model, 'run', line === undefined ? [] : [{
                    severity: monaco.MarkerSeverity.Error, message: message ?? 'The script threw here.',
                    startLineNumber: line, endLineNumber: line, startColumn: 1, endColumn: model.getLineMaxColumn(Math.min(line, model.getLineCount())),
                }]);
                if (line !== undefined) editor.revealLineInCenterIfOutsideViewport(line);
            },
            focus: () => editor.focus(),
        };
    } catch (error) {
        console.warn('The script editor fell back to plain text:', error);
        return null;
    }
}
