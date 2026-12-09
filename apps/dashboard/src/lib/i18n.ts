import { useSyncExternalStore } from 'react';
import { KM } from './km';

/**
 * Dashboard language (English / Khmer). Texts are written in English and looked up in `KM`;
 * a missing entry shows the English text. Changing the language re-mounts the app (see main.tsx),
 * so plain `t()` calls anywhere pick it up.
 */
export type Lang = 'en' | 'km';

const STORAGE_KEY = 'oneping.lang';
let lang: Lang = localStorage.getItem(STORAGE_KEY) === 'km' ? 'km' : 'en';
const listeners = new Set<() => void>();
document.documentElement.lang = lang;

export function getLang(): Lang {
  return lang;
}

export function setLang(next: Lang): void {
  lang = next;
  localStorage.setItem(STORAGE_KEY, next);
  document.documentElement.lang = next;
  for (const l of listeners) l();
}

export function useLang(): Lang {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => lang,
  );
}

const warned = new Set<string>();

/** The text in the current language; `{name}` placeholders are filled from `vars`. */
export function t(en: string, vars?: Record<string, string | number>): string {
  let s = en;
  if (lang === 'km') {
    const km = KM[en];
    if (km !== undefined) s = km;
    else if (import.meta.env.DEV && !warned.has(en)) {
      warned.add(en);
      console.warn(`[i18n] no Khmer for: ${en}`);
    }
  }
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}
