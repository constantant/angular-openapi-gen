import { Component, computed, inject, signal } from '@angular/core';
import { PANEL_CONTEXT } from '../panel-context';
import { RUNTIME_STORE } from '../runtime-store';
import { SITE_STORE } from '../site-store';
import { SidePanel } from '../side-panel/side-panel';
import { S } from '../strings';
import { RulesView } from './rules-view';
import { TrafficView } from './traffic-view';

type Tab = 'traffic' | 'rules' | 'situations';

/**
 * The developers' panel in DevTools: every request of the page (Traffic), what each endpoint answers (Rules), and
 * the side panel's situations, around one connection to the page's runtime. Also opens as
 * `app.html?surface=devtools&tabId=N` (or `&loopback=NAME`, without the extension).
 */
@Component({
  selector: 'app-devtools-panel',
  imports: [TrafficView, RulesView, SidePanel],
  templateUrl: './devtools-panel.html',
  styleUrl: './devtools-panel.less',
})
export class DevtoolsPanel {
  protected readonly S = S;
  protected readonly context = inject(PANEL_CONTEXT);
  protected readonly site = inject(SITE_STORE);
  protected readonly runtime = inject(RUNTIME_STORE);

  protected readonly tab = signal<Tab>('traffic');
  protected readonly selectedRule = signal<string | undefined>(undefined);

  protected readonly situationsOn = computed(
    () => this.site.packs()?.setup.active.length ?? 0,
  );
  /** The client follows a runtime, and (through the extension) the tab's page is still there. */
  protected readonly connected = computed(
    () =>
      this.runtime.status() === 'connected' &&
      (this.site.phase() === 'loopback' || this.site.pageConnected()),
  );
  protected readonly error = computed(
    () => this.runtime.error() || this.site.error(),
  );

  /** After "Mock this", "Break" or "Fail": show the rule. */
  protected showRule(key: string): void {
    this.selectedRule.set(key);
    this.tab.set('rules');
  }
}
