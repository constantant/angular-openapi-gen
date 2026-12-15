import { Component, inject } from '@angular/core';
import { DevtoolsPanel } from './devtools/devtools-panel';
import { PANEL_CONTEXT } from './panel-context';
import { SidePanel } from './side-panel/side-panel';

/** The v2 panels: the side panel (`surface=side`) or the DevTools panel (`surface=devtools`). */
@Component({
  selector: 'app-root',
  imports: [SidePanel, DevtoolsPanel],
  template: `
    @if (surface === 'devtools') {
      <app-devtools-panel />
    } @else {
      <app-side-panel />
    }
  `,
})
export class App {
  protected readonly surface = inject(PANEL_CONTEXT).surface;
}
