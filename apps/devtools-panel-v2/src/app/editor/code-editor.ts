import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { CodeMark, JsonEditorHandle } from './codemirror';

/**
 * A JSON text box: CodeMirror (highlighting, folding, bracket matching, problems marked in place) once it has
 * loaded, a plain text area until then or if it cannot load. Both carry `testId` and the same text.
 */
@Component({
  selector: 'app-code-editor',
  template: `
    @if (!ready()) {
      <textarea
        [id]="inputId()"
        [attr.data-testid]="testId()"
        [attr.aria-label]="label()"
        [rows]="rows()"
        spellcheck="false"
        [value]="text()"
        (input)="typed.emit($any($event.target).value)"
      ></textarea>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    textarea {
      width: 100%;
      box-sizing: border-box;
      resize: vertical;
      font:
        12px/1.4 ui-monospace,
        monospace;
    }
  `,
})
export class CodeEditor {
  readonly text = input('');
  /** Why the text is not JSON; `''` when it is. Marked where the text stops being JSON. */
  readonly parseError = input('');
  /** Problems against the spec, placed in the current text. */
  readonly marks = input<CodeMark[]>([]);
  readonly testId = input('code');
  readonly inputId = input('code-text');
  readonly label = input('');
  readonly rows = input(10);
  readonly typed = output<string>();

  protected readonly ready = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private handle: JsonEditorHandle | undefined;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.handle?.destroy();
    });
    afterNextRender(() => void this.load());
    effect(() => {
      const text = this.text();
      if (this.ready()) this.handle?.setText(text);
    });
    effect(() => {
      const parseError = this.parseError();
      const marks = this.marks();
      if (this.ready()) this.handle?.setMarks(parseError, marks);
    });
  }

  private async load(): Promise<void> {
    let createJsonEditor: typeof import('./codemirror').createJsonEditor;
    try {
      ({ createJsonEditor } = await import('./codemirror'));
    } catch {
      return; // the text area stays
    }
    if (this.destroyed) return;
    const fallback = this.host.nativeElement.querySelector('textarea');
    const hadFocus = fallback !== null && fallback === document.activeElement;
    this.handle = createJsonEditor(this.host.nativeElement, {
      // What was typed in the text area before CodeMirror arrived is kept.
      doc: fallback?.value ?? this.text(),
      label: this.label(),
      attributes: { 'data-testid': this.testId(), id: this.inputId() },
      minHeight: this.rows() * 17,
      onChange: (text) => this.typed.emit(text),
    });
    this.ready.set(true);
    if (hadFocus) this.handle.focus();
  }
}
