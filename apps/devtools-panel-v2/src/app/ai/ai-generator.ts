import { InjectionToken, inject } from '@angular/core';
import {
  generateValue,
  type AiCall,
  type GenerateValueOptions,
  type GenerateValueResult,
} from '@angular-openapi-gen/devtools-core';
import { AI_SETTINGS } from './ai-settings';
import { providerCall } from './providers';

export interface AiGenerator {
  generate(options: GenerateValueOptions): Promise<GenerateValueResult>;
}

/** How a request reaches a model; tests replace it. */
export const AI_CALL = new InjectionToken<() => AiCall>('AI_CALL', {
  providedIn: 'root',
  factory: () => {
    const store = inject(AI_SETTINGS);
    return () => providerCall(store.settings());
  },
});

/** Generates a value for a response schema with the provider chosen in the AI settings. */
export const AI_GENERATOR = new InjectionToken<AiGenerator>('AI_GENERATOR', {
  providedIn: 'root',
  factory: () => {
    const call = inject(AI_CALL);
    return { generate: (options) => generateValue(options, call()) };
  },
});
