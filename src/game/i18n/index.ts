// Translation of everything a player can read.
//
// English is the source language and its text is the lookup key:
//   t('Play arcade')
//   t('Wave {wave}', { wave: 3 })
//   tn('{count} kill', '{count} kills', kills)        // plural by count
//   tx('weapon action', 'Fire')                       // same English, different meaning
//
// The language is fixed for the lifetime of the page (changing it in the
// settings reloads), so module-level tables may call these directly.
// Call them only with string literals: `pnpm run i18n:check` reads the calls
// to make sure every locale has every text.
import { es } from './locales/es';
import { fr } from './locales/fr';
import { zh } from './locales/zh';

export type Locale = 'en' | 'es' | 'fr' | 'zh';
export type PluralForms = { one?: string; other: string };
export type Dictionary = Record<string, string | PluralForms>;
export type TextParams = Record<string, string | number>;

/** Language choices for the settings menu; `auto` follows the browser. */
export const LANGUAGE_CHOICES = ['auto', 'en', 'es', 'fr', 'zh'] as const;
/** Each language is named in itself, so the list reads the same in any language. */
export const LANGUAGE_NAMES: Record<Locale, string> = {
  en: 'English',
  es: 'Español',
  fr: 'Français',
  zh: '简体中文',
};

const DICTIONARIES: Record<Exclude<Locale, 'en'>, Dictionary> = { es, fr, zh };
const PREFERENCES_STORAGE_KEY = 'ligne-morte.preferences.1';

const isLocale = (value: unknown): value is Locale =>
  value === 'en' || value === 'es' || value === 'fr' || value === 'zh';

/**
 * The supported language that best matches the browser.
 *
 * Browsers on a non-English system often still list English first (an English
 * browser build, or a default list nobody edited), and English is what the game
 * falls back to anyway. So a translated language found anywhere in the browser's
 * language list, or as the browser's own display language, wins over English.
 */
export function detectBrowserLocale(): Locale {
  if (typeof navigator == 'undefined') return 'en';
  const tags: unknown[] = [...(navigator.languages ?? []), navigator.language];
  try {
    tags.push(new Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {}
  for (const tag of tags) {
    const language = String(tag || '').toLowerCase().split(/[-_]/)[0];
    if (language !== 'en' && isLocale(language)) return language;
  }
  return 'en';
}

function resolveLocale(): Locale {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) as string)?.language;
    if (isLocale(saved)) return saved;
  } catch {}
  // A web worker has no saved preferences; the page names the worker after its language.
  const workerName = (globalThis as { name?: unknown }).name;
  if (typeof document == 'undefined' && isLocale(workerName)) return workerName;
  return detectBrowserLocale();
}

/** The language of this page load. */
export const locale: Locale = resolveLocale();

const dictionary: Dictionary | null = locale === 'en' ? null : DICTIONARIES[locale];
const pluralRules = new Intl.PluralRules(locale === 'zh' ? 'zh-Hans' : locale);
const numberFormat = new Intl.NumberFormat(locale === 'zh' ? 'zh-Hans' : locale);

if (typeof document != 'undefined') document.documentElement.lang = locale === 'zh' ? 'zh-Hans' : locale;

function fill(text: string, params?: TextParams): string {
  return params ? text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match)) : text;
}

function lookup(key: string, fallback: string, count?: number): string {
  const entry = dictionary?.[key];
  if (entry === undefined) return fallback;
  if (typeof entry == 'string') return entry;
  return (count !== undefined && pluralRules.select(count) === 'one' ? entry.one : undefined) ?? entry.other;
}

/** Translates `text`, replacing `{name}` placeholders from `params`. */
export function t(text: string, params?: TextParams): string {
  return fill(lookup(text, text), params);
}

/** Translates a text that has a different meaning in `context` than elsewhere. */
export function tx(context: string, text: string, params?: TextParams): string {
  return fill(lookup(context + '::' + text, text), params);
}

/** Translates a counted text; `{count}` is always available as a placeholder. */
export function tn(singular: string, plural: string, count: number, params?: TextParams): string {
  const english = count === 1 ? singular : plural;
  return fill(lookup(singular, english, count), { count, ...params });
}

/** Formats a whole number with the language's digit grouping. */
export function formatNumber(value: number): string {
  return numberFormat.format(value);
}
