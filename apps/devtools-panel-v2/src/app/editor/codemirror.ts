/**
 * The CodeMirror side of the JSON editor. Loaded on first use (its own chunk), so panels that never show JSON
 * text do not pay for it.
 */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import {
  bracketMatching,
  ensureSyntaxTree,
  foldGutter,
  foldKeymap,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  lintGutter,
  lintKeymap,
  setDiagnostics,
  type Diagnostic,
} from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';

/** A problem to mark in the text, by place. */
export interface CodeMark {
  from: number;
  to: number;
  message: string;
}

export interface JsonEditorOptions {
  doc: string;
  /** Accessible name of the text box. */
  label: string;
  /** Put on the text box, so tests and labels find it. */
  attributes: Record<string, string>;
  minHeight: number;
  onChange: (text: string) => void;
}

export interface JsonEditorHandle {
  /** Replaces the text unless it already is that (keeps the cursor while typing). */
  setText(text: string): void;
  /** Marks the parse error (placed where the text stops being JSON) and the problems against the spec. */
  setMarks(parseError: string, marks: CodeMark[]): void;
  focus(): void;
  destroy(): void;
}

const theme = EditorView.theme({
  '&': {
    border: '1px solid var(--line)',
    borderRadius: '6px',
    background: 'var(--bg)',
    color: 'var(--fg)',
    fontSize: '12px',
    maxHeight: '360px',
  },
  '&.cm-focused': { outline: '2px solid var(--focus)', outlineOffset: '-1px' },
  '.cm-scroller': {
    fontFamily: 'ui-monospace, monospace',
    lineHeight: '1.4',
    overflow: 'auto',
  },
  '.cm-content': { padding: '6px 0', caretColor: 'var(--fg)' },
  '.cm-line': { padding: '0 6px' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)' },
  '.cm-gutters': {
    background: 'var(--surface)',
    color: 'var(--muted)',
    border: 'none',
    borderRadius: '6px 0 0 6px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { background: 'var(--selected)' },
  '.cm-matchingBracket': {
    outline: '1px solid var(--muted)',
    background: 'transparent',
  },
  '.cm-tooltip': {
    background: 'var(--bg)',
    color: 'var(--fg)',
    border: '1px solid var(--line)',
  },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--error-fg)' },
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--error-fg)',
    textUnderlineOffset: '3px',
  },
  '.tok-propertyName': { color: 'var(--code-key)' },
  '.tok-string': { color: 'var(--code-string)' },
  '.tok-number': { color: 'var(--code-number)' },
  '.tok-bool, .tok-null, .tok-keyword': { color: 'var(--code-literal)' },
  '.tok-punctuation, .tok-separator': { color: 'var(--muted)' },
});

export function createJsonEditor(
  parent: HTMLElement,
  options: JsonEditorOptions,
): JsonEditorHandle {
  let quiet = false;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc,
      extensions: [
        history(),
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...lintKeymap,
        ]),
        json(),
        syntaxHighlighting(classHighlighter),
        bracketMatching(),
        foldGutter(),
        lintGutter(),
        EditorView.lineWrapping,
        theme,
        EditorView.contentAttributes.of({
          'aria-label': options.label,
          spellcheck: 'false',
          ...options.attributes,
        }),
        EditorView.theme({
          '.cm-content, .cm-gutter': { minHeight: `${options.minHeight}px` },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !quiet)
            options.onChange(update.state.doc.toString());
        }),
      ],
    }),
  });

  return {
    setText(text) {
      const current = view.state.doc.toString();
      if (current === text) return;
      quiet = true;
      try {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: text },
        });
      } finally {
        quiet = false;
      }
    },
    setMarks(parseError, marks) {
      const length = view.state.doc.length;
      const diagnostics: Diagnostic[] = [];
      if (parseError) {
        const at = Math.min(firstErrorAt(view.state) ?? length, length);
        diagnostics.push({
          from: at,
          to: Math.min(at + 1, length),
          severity: 'error',
          message: parseError,
        });
      } else {
        for (const mark of marks) {
          if (mark.from > length) continue;
          diagnostics.push({
            from: mark.from,
            to: Math.min(mark.to, length),
            severity: 'error',
            message: mark.message,
          });
        }
      }
      view.dispatch(setDiagnostics(view.state, diagnostics));
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}

/** Where the JSON grammar first fails, as CodeMirror parsed it. */
function firstErrorAt(state: EditorState): number | undefined {
  const tree = ensureSyntaxTree(state, state.doc.length, 200);
  let at: number | undefined;
  tree?.iterate({
    enter(node) {
      if (at !== undefined) return false;
      if (node.type.isError) {
        at = node.from;
        return false;
      }
      return undefined;
    },
  });
  return at;
}
