import { InjectionToken } from '@angular/core';

/** Saves a file to the user's downloads; a token so tests can see what is saved. */
export type SaveFile = (name: string, content: string, type: string) => void;

export const SAVE_FILE = new InjectionToken<SaveFile>('SAVE_FILE', {
  providedIn: 'root',
  factory: () => (name, content, type) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
});

/** `Pets page: empty!` → `pets-page-empty`. */
export function fileName(title: string, fallback = 'report'): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || fallback
  );
}
