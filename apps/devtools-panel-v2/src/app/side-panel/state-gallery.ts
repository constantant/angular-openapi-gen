import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import {
  edgeCases,
  responseSchemaFor,
  type Pack,
  type Preview,
} from '@angular-openapi-gen/devtools-core';
import type { MockAnswer } from '@constantant/openapi-resource-mocks/runtime';
import { ValueEditor } from '../editor/value-editor';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

/** One state an endpoint can be shown in. */
export interface GalleryState {
  id: string;
  title: string;
  action: MockAnswer;
}

/** An endpoint of a pack and every state it can be shown in. */
export interface GalleryEndpoint {
  key: string;
  label: string;
  states: GalleryState[];
}

/** `"List pets: empty list"` → `["List pets", "empty list"]`. */
function splitTitle(title: string): [string, string] {
  const at = title.lastIndexOf(': ');
  return at > 0 ? [title.slice(0, at), title.slice(at + 2)] : [title, title];
}

const capitalize = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The endpoints of a pack and their states: the pack's own situations for the endpoint (one rule each), loading,
 * and the edge cases of its example data (from the response schema the pack carries, else from the data itself).
 */
export function galleryEndpoints(pack: Pack): GalleryEndpoint[] {
  const known = galleries.get(pack);
  if (known) return known;
  const endpoints = new Map<
    string,
    GalleryEndpoint & { example?: { value: unknown; status?: number } }
  >();
  for (const situation of pack.situations) {
    if (situation.rules.length !== 1) continue;
    const [rule] = situation.rules;
    if (
      !rule.key ||
      rule.match.path ||
      rule.match.query ||
      rule.match.headers ||
      rule.match.body ||
      rule.enabled === false
    )
      continue;
    const [label, state] = splitTitle(situation.title);
    let endpoint = endpoints.get(rule.key);
    if (!endpoint) {
      endpoint = { key: rule.key, label, states: [] };
      endpoints.set(rule.key, endpoint);
    }
    endpoint.states.push({
      id: situation.id,
      title: capitalize(state),
      action: rule.action,
    });
    const action = rule.action as {
      value?: unknown;
      status?: number;
      delay?: number;
    };
    if (!endpoint.example && 'value' in action && !action.delay) {
      endpoint.example = {
        value: action.value,
        ...(action.status ? { status: action.status } : {}),
      };
    }
  }
  // The edge cases are worked out when an endpoint's states are first read: a pack made from a big spec has a
  // thousand endpoints, and the gallery shows one.
  const list = [...endpoints.values()].map(
    ({ example, key, label, states: own }) => {
      let states: GalleryState[] | undefined;
      return {
        key,
        label,
        get states(): GalleryState[] {
          if (states) return states;
          const schema = responseSchemaFor([pack], key);
          const variants = example
            ? edgeCases(example.value, schema?.schema, schema?.root)
            : [];
          states = [
            ...own,
            { id: 'loading', title: S.loadingState, action: { loading: true } },
            ...variants.map((variant) => ({
              id: `edge:${variant.id}`,
              title: variant.title,
              action: {
                value: variant.value,
                ...(example?.status ? { status: example.status } : {}),
              },
            })),
          ];
          return states;
        },
      };
    },
  );
  galleries.set(pack, list);
  return list;
}

/** Per pack: a pack that did not change is the same object across updates (see PackReceiver). */
const galleries = new WeakMap<Pack, GalleryEndpoint[]>();

/**
 * The state gallery: one endpoint of the pack, stepped through its states with Previous / Next, live on the page
 * (resources reload, no page reload), and edited in a form. What it shows wins over the situations until Stop.
 */
@Component({
  selector: 'app-state-gallery',
  imports: [ValueEditor],
  templateUrl: './state-gallery.html',
  styleUrl: './state-gallery.less',
})
export class StateGallery {
  protected readonly S = S;
  private readonly store = inject(SITE_STORE);
  readonly pack = input.required<Pack>();
  /** What the site shows now, if anything. */
  readonly preview = input<Preview | undefined>();

  protected readonly endpoints = computed(() => galleryEndpoints(this.pack()));
  /**
   * The endpoint picked: the one shown when that changes, else what the user picked. Updates of the pack (every
   * notice brings a new object) must not undo a pick, so the source is plain text and the previous pick is kept.
   */
  protected readonly key = linkedSignal<string, string | undefined>({
    source: () => {
      const preview = this.preview();
      return `${this.pack().id}\n${preview?.packId === this.pack().id ? preview.key : ''}`;
    },
    computation: (source, previous) => {
      if (previous && previous.source === source) return previous.value;
      const [packId, shown] = source.split('\n');
      if (shown) return shown;
      if (previous && previous.source.split('\n')[0] === packId)
        return previous.value;
      return this.endpoints()[0]?.key;
    },
  });
  protected readonly endpoint = computed(() =>
    this.endpoints().find((e) => e.key === this.key()),
  );
  /** The state shown, if this endpoint is the one shown. */
  protected readonly index = computed(() => {
    const preview = this.preview();
    const endpoint = this.endpoint();
    if (
      !preview ||
      !endpoint ||
      preview.packId !== this.pack().id ||
      preview.key !== endpoint.key
    )
      return -1;
    return endpoint.states.findIndex(
      (state) => this.titleOf(endpoint, state) === preview.title,
    );
  });
  protected readonly showing = computed(() => {
    const preview = this.preview();
    return preview?.packId === this.pack().id && preview.key === this.key()
      ? preview
      : undefined;
  });

  protected readonly editing = signal(false);
  protected readonly edited = linkedSignal<unknown>(() => {
    const action = this.showing()?.action ?? this.endpoint()?.states[0]?.action;
    return action && 'value' in action
      ? action.value
      : action && 'error' in action
        ? action.error
        : null;
  });
  protected readonly editError = signal('');
  protected readonly schema = computed(() => {
    const key = this.key();
    const action = this.showing()?.action as { status?: number } | undefined;
    return key
      ? responseSchemaFor([this.pack()], key, action?.status)
      : undefined;
  });

  private titleOf(endpoint: GalleryEndpoint, state: GalleryState): string {
    return `${endpoint.label}: ${state.title}`;
  }

  protected pickEndpoint(key: string): void {
    this.key.set(key);
    this.editing.set(false);
  }

  protected show(index: number): void {
    const endpoint = this.endpoint();
    if (!endpoint || endpoint.states.length === 0) return;
    const count = endpoint.states.length;
    const state = endpoint.states[((index % count) + count) % count];
    this.store.setPreview({
      packId: this.pack().id,
      key: endpoint.key,
      title: this.titleOf(endpoint, state),
      action: state.action,
    });
  }

  protected step(by: number): void {
    const index = this.index();
    this.show(index < 0 ? (by > 0 ? 0 : -1) : index + by);
  }

  protected stop(): void {
    this.store.setPreview(null);
    this.editing.set(false);
  }

  /** Shows the value as edited in the form, as a success or, for a failure being shown, with its status. */
  protected showEdited(): void {
    const endpoint = this.endpoint();
    if (!endpoint || this.editError()) return;
    const current = this.showing()?.action as
      { error?: unknown; status?: number } | undefined;
    const failing = !!current && 'error' in current;
    const action: MockAnswer = failing
      ? { error: this.edited(), status: current?.status ?? 500 }
      : {
          value: this.edited(),
          ...(current?.status ? { status: current.status } : {}),
        };
    this.store.setPreview({
      packId: this.pack().id,
      key: endpoint.key,
      title: `${endpoint.label}: ${S.editedState}`,
      action,
    });
  }
}
