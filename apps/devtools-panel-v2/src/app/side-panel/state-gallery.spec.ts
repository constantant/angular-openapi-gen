import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { Pack, PacksState } from '@angular-openapi-gen/devtools-core';
import { SidePanel } from './side-panel';
import { galleryEndpoints } from './state-gallery';
import {
  fakeShell,
  last,
  packsState,
  site,
  type FakeShell,
} from '../../testing/fakes';

const PETS: Pack = {
  pack: 1,
  id: 'pets',
  name: 'Pets',
  environments: { prod: { base: 'https://api.pets.test' } },
  situations: [
    {
      id: 'list:example',
      title: 'List pets: example data',
      rules: [
        {
          key: 'LIST',
          match: { method: 'GET', url: '{base}/pets' },
          action: { value: [{ name: 'Rex', status: 'available' }] },
          operation: { operationId: 'list' },
        },
      ],
    },
    {
      id: 'list:empty',
      title: 'List pets: empty list',
      rules: [
        {
          key: 'LIST',
          match: { method: 'GET', url: '{base}/pets' },
          action: { value: [] },
          operation: { operationId: 'list' },
        },
      ],
    },
    {
      id: 'list:400',
      title: 'List pets: fails with 400',
      rules: [
        {
          key: 'LIST',
          match: { method: 'GET', url: '{base}/pets' },
          action: { error: { message: 'bad' }, status: 400 },
          operation: { operationId: 'list' },
        },
      ],
    },
    {
      id: 'list:slow',
      title: 'List pets: slow (3 s)',
      rules: [
        {
          key: 'LIST',
          match: { method: 'GET', url: '{base}/pets' },
          action: { value: [], delay: 3000 },
          operation: { operationId: 'list' },
        },
      ],
    },
    {
      id: 'add:example',
      title: 'Add pet: example data',
      rules: [
        {
          key: 'ADD',
          match: { method: 'POST', url: '{base}/pets' },
          action: { value: { name: 'Rex' }, status: 201 },
        },
      ],
    },
    {
      id: 'api:down',
      title: 'Server unreachable',
      rules: [
        {
          match: { method: '*', url: '{base}/**' },
          action: { networkError: true },
        },
      ],
    },
  ],
  operations: {
    list: {
      responses: {
        '200': {
          type: 'array',
          items: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              status: { type: 'string', enum: ['available', 'sold'] },
            },
          },
        },
      },
    },
  },
};

describe('state gallery', () => {
  it('lists each endpoint with its situations, loading and the edge cases of its example', () => {
    const endpoints = galleryEndpoints(PETS);
    expect(endpoints.map((e) => [e.key, e.label])).toEqual([
      ['LIST', 'List pets'],
      ['ADD', 'Add pet'],
    ]);
    const list = endpoints[0].states;
    expect(list.slice(0, 5).map((s) => s.title)).toEqual([
      'Example data',
      'Empty list',
      'Fails with 400',
      'Slow (3 s)',
      'Loading',
    ]);
    expect(list.map((s) => s.id)).toContain('edge:text-long');
    expect(list.map((s) => s.id)).toContain('edge:optional-missing');
    // The example says "available": "sold" is the other value of the enum (from the pack's schema).
    expect(
      list.find((s) => s.id === 'edge:enum:*.status=sold')?.action,
    ).toEqual({ value: [{ name: 'Rex', status: 'sold' }] });
    // Without a schema, edge cases come from the data; the documented status stays.
    expect(
      endpoints[1].states.find((s) => s.id === 'edge:text-emoji')?.action,
    ).toMatchObject({ status: 201 });
  });

  describe('in the side panel', () => {
    const ORIGIN = 'https://pets.test';
    let shell: FakeShell;
    let fixture: ComponentFixture<SidePanel>;
    let el: HTMLElement;
    const render = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };
    const $ = <T extends Element = HTMLElement>(selector: string) =>
      el.querySelector<T>(selector);
    const testId = (id: string) => $(`[data-testid="${id}"]`);
    const click = async (id: string) => {
      testId(id)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await render();
    };
    const state = (setup: Partial<PacksState['setup']> = {}) =>
      shell.notify({
        type: 'packs',
        packs: packsState(ORIGIN, {
          packs: [PETS],
          bases: { pets: { base: 'https://api.pets.test' } },
          setup: { active: [], ...setup },
        }),
      });

    beforeEach(async () => {
      shell = fakeShell(`${ORIGIN}/`);
      localStorage.clear();
      TestBed.configureTestingModule({
        imports: [SidePanel],
        providers: shell.providers,
      });
      fixture = TestBed.createComponent(SidePanel);
      el = fixture.nativeElement;
      await render();
      shell.notify({ type: 'site', site: site(ORIGIN, true) });
      shell.notify({ type: 'page-attached' });
      state();
      await render();
    });

    it('steps through the states of an endpoint, and stops', async () => {
      expect(testId('gallery-state')?.textContent?.trim()).toMatch(
        /^\d+ states: press › to start$/,
      );
      await click('gallery-next');
      expect(last(shell.requests)).toEqual({
        type: 'set-preview',
        origin: ORIGIN,
        preview: {
          packId: 'pets',
          key: 'LIST',
          title: 'List pets: Example data',
          action: { value: [{ name: 'Rex', status: 'available' }] },
        },
      });
      // The service worker confirms: the panel shows where it is, and Next goes on from there.
      state({
        preview: (last(shell.requests) as unknown as { preview: never })
          .preview,
      });
      await render();
      expect(testId('gallery-state')?.textContent?.trim()).toMatch(
        /^1 of \d+: Example data$/,
      );
      expect(testId('mocked')?.textContent).toBe('Mocked: 1 situation');
      await click('gallery-next');
      expect(last(shell.requests)).toMatchObject({
        preview: { title: 'List pets: Empty list', action: { value: [] } },
      });
      await click('gallery-prev');
      expect(last(shell.requests)).toMatchObject({
        preview: { title: expect.stringMatching(/^List pets: /) },
      });
      await click('gallery-stop');
      expect(last(shell.requests)).toEqual({
        type: 'set-preview',
        origin: ORIGIN,
        preview: null,
      });
    });

    it('edits what an endpoint shows in a form, from the pack’s schema', async () => {
      state({
        preview: {
          packId: 'pets',
          key: 'LIST',
          title: 'List pets: Example data',
          action: { value: [{ name: 'Rex', status: 'available' }] },
        },
      });
      await render();
      await click('gallery-edit');
      const name = $<HTMLInputElement>('[data-input="[0].name"]');
      if (!name) throw new Error('no name input');
      expect(name?.value).toBe('Rex');
      name.value = 'A much longer name';
      name.dispatchEvent(new Event('input'));
      await render();
      await click('gallery-show-edited');
      expect(last(shell.requests)).toMatchObject({
        type: 'set-preview',
        preview: {
          key: 'LIST',
          title: 'List pets: edited',
          action: {
            value: [{ name: 'A much longer name', status: 'available' }],
          },
        },
      });
    });

    it('turns chaos on, starts a new run, and off; All off is there while it is on', async () => {
      const level = testId('chaos-level') as HTMLSelectElement;
      level.value = 'light';
      level.dispatchEvent(new Event('change'));
      await render();
      const sent = last(shell.requests) as unknown as {
        type: string;
        chaos: { level: string; seed: number };
      };
      expect(sent).toMatchObject({
        type: 'set-chaos',
        origin: ORIGIN,
        chaos: { level: 'light' },
      });
      expect(Number.isInteger(sent.chaos.seed)).toBe(true);
      state({ chaos: { level: 'light', seed: 123 } });
      await render();
      expect(testId('chaos-seed')?.textContent).toBe('Run 123');
      expect((testId('all-off') as HTMLButtonElement).disabled).toBe(false);
      await click('chaos-new-run');
      expect(last(shell.requests)).toMatchObject({
        type: 'set-chaos',
        chaos: { level: 'light' },
      });
      level.value = 'off';
      level.dispatchEvent(new Event('change'));
      await render();
      expect(last(shell.requests)).toEqual({
        type: 'set-chaos',
        origin: ORIGIN,
        chaos: null,
      });
    });
  });
});
