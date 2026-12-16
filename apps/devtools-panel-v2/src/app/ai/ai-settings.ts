import { InjectionToken, signal, type Signal } from '@angular/core';

export type AiProviderId = 'anthropic' | 'chrome' | 'ollama';

/** Where generated answers come from. Kept on this computer only (the extension's storage). */
export interface AiSettings {
  provider: AiProviderId;
  anthropicKey: string;
  anthropicModel: string;
  ollamaUrl: string;
  ollamaModel: string;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'anthropic',
  anthropicKey: '',
  anthropicModel: 'claude-opus-5-5',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.1',
};

export interface AiSettingsStore {
  readonly settings: Signal<AiSettings>;
  update(patch: Partial<AiSettings>): void;
}

export const AI_SETTINGS_KEY = 'oarm_v2_ai_settings';

type Storage = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

/** `chrome.storage.local` in the extension; the page's `localStorage` elsewhere (loopback, tests). */
function storage(): Storage {
  const local = (globalThis as { chrome?: { storage?: { local?: Storage } } })
    .chrome?.storage?.local;
  if (local) return local;
  return {
    get: async (key) => {
      const raw = localStorage.getItem(key);
      return raw ? { [key]: JSON.parse(raw) } : {};
    },
    set: async (items) => {
      for (const [key, value] of Object.entries(items))
        localStorage.setItem(key, JSON.stringify(value));
    },
  };
}

export const AI_SETTINGS = new InjectionToken<AiSettingsStore>('AI_SETTINGS', {
  providedIn: 'root',
  factory: () => {
    const settings = signal<AiSettings>({ ...DEFAULT_AI_SETTINGS });
    const store = storage();
    void store
      .get(AI_SETTINGS_KEY)
      .then((stored) => {
        const value = stored[AI_SETTINGS_KEY];
        if (value && typeof value === 'object' && !Array.isArray(value))
          settings.set({
            ...DEFAULT_AI_SETTINGS,
            ...(value as Partial<AiSettings>),
          });
      })
      .catch(() => undefined);
    return {
      settings: settings.asReadonly(),
      update(patch) {
        settings.update((current) => ({ ...current, ...patch }));
        void store
          .set({ [AI_SETTINGS_KEY]: settings() })
          .catch(() => undefined);
      },
    };
  },
});
