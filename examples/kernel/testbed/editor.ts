/**
 * The script editor: Monaco, loaded after the first run so it never
 * delays the first picture, checking the script as JavaScript against the
 * kernel's own declarations (`generated/kernel-types.json`,
 * `globals.d.ts.txt`), so completion and hover show the API's JSDoc. Until
 * it loads, and if it fails to, the plain textarea is the editor.
 */
import type * as Monaco from 'monaco-editor';
import globals from './globals.d.ts.txt?raw';
import { GLOBALS_PATH, SCRIPT_COMPILER_OPTIONS, TYPES_ROOT } from './script-options';


/** The JavaScript token kinds Monaco colors; the theme draws them all in ink. */
const CODE_TOKENS = ['', 'keyword', 'string', 'string.escape', 'number', 'regexp', 'type', 'type.identifier', 'identifier', 'delimiter', 'delimiter.bracket', 'delimiter.parenthesis', 'delimiter.square', 'operator', 'variable', 'constant', 'predefined'];
export interface ScriptEditor {
    get value(): string;
    set value(text: string);
    /** Mark the line a run threw from, or clear the mark. */
    markError(line: number | undefined, message?: string): void;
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
        set value(text: string) { textarea.value = text; },
        markError() {},
        focus: () => textarea.focus(),
    };
}

/** Monaco in place of `textarea`, with its text; `null` if it could not load. */
export async function monacoEditor(textarea: HTMLTextAreaElement, run: () => void): Promise<ScriptEditor | null> {
    try {
        const [main, { default: EditorWorker }, { default: TsWorker }, types] = await Promise.all([
            // The full editor (its contributions: find, hover, completion …); the type is the package's.
            import('monaco-editor/editor/editor.main.js') as Promise<unknown>,
            import('monaco-editor/editor/editor.worker.js?worker'),
            import('monaco-editor/language/typescript/ts.worker.js?worker'),
            import('virtual:testbed-kernel-types'),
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
        const ink = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        const theme = (): void => {
            monaco.editor.defineTheme('testbed', {
                base: dark.matches ? 'vs-dark' : 'vs',
                inherit: true,
                // Code in ink, as the house style draws it: comments muted, every other token the text color.
                rules: [
                    ...CODE_TOKENS.map((token) => ({ token, foreground: ink('--pg-ink').replace('#', '') })),
                    { token: 'comment', foreground: ink('--pg-muted').replace('#', '') },
                ],
                colors: {
                    'editor.background': ink('--pg-ground'), 'editor.foreground': ink('--pg-ink'),
                    'editorLineNumber.foreground': ink('--pg-muted'), 'editorLineNumber.activeForeground': ink('--pg-ink'),
                    'editor.selectionBackground': ink('--selection'),
                    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`editorBracketHighlight.foreground${n}`, ink('--pg-ink')])),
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
        const editor = monaco.editor.create(host, {
            model,
            automaticLayout: true,
            minimap: { enabled: false },
            fontFamily: ink('--pg-mono'),
            bracketPairColorization: { enabled: false },
            fontSize: 13,
            lineHeight: 20,
            tabSize: 4,
            scrollBeyondLastLine: false,
            renderLineHighlight: 'line',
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
            },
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
