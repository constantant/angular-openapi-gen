import { Component } from '@angular/core';
import { SidePanel } from './side-panel/side-panel';

/** The v2 panels. Only the side panel so far; the DevTools panel joins it as a second surface. */
@Component({
  selector: 'app-root',
  imports: [SidePanel],
  template: `<app-side-panel />`,
})
export class App {}
