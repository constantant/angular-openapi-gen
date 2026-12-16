import { Component, inject } from '@angular/core';
import { DevtoolsPanel } from './devtools/devtools-panel';
import { PANEL_CONTEXT } from './panel-context';
import { SidePanel } from './side-panel/side-panel';
import { Welcome } from './welcome/welcome';

/** The v2 panels: the side panel (`surface=side`), the DevTools panel (`surface=devtools`) or the first-run page (`surface=welcome`). */
@Component({
  selector: 'app-root',
  imports: [SidePanel, DevtoolsPanel, Welcome],
  template: `
    @if (surface === 'devtools') {
      <app-devtools-panel />
    } @else if (surface === 'welcome') {
      <app-welcome />
    } @else {
      <app-side-panel />
    }
  `,
})
export class App {
  protected readonly surface = inject(PANEL_CONTEXT).surface;
}
