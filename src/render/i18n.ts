/**
 * Nested or flat translation message tree.
 */
export interface LocaleDictionary {
  readonly [key: string]: string | LocaleDictionary;
}

/**
 * Interpolation parameters passed to {@link I18nHandle.t}.
 */
export type I18nParams = Readonly<Record<string, string | number | boolean>>;

/**
 * Font family configuration supporting CJK / non-ASCII fallback selection.
 */
export interface I18nFontConfig {
  /** Default Latin/ASCII bitmap or game font family. Defaults to `'sans-serif'`. */
  readonly defaultFont?: string;
  /** Fallback font stack used for CJK / non-ASCII locales or text. */
  readonly nonAsciiFallbackFont?: string;
  /** Optional per-locale font overrides (e.g. `{ ja: 'Noto Sans JP, sans-serif' }`). */
  readonly localeFonts?: Readonly<Record<string, string>>;
}

/**
 * Options for {@link createI18n}.
 */
export interface I18nOptions {
  /** Map of locale tag (`'en'`, `'en-US'`, `'ja'`, `'zh-CN'`, ...) to dictionary. */
  readonly messages: Readonly<Record<string, LocaleDictionary>>;
  /** Active initial locale. Defaults to `'en'` (or first key in `messages`). */
  readonly defaultLocale?: string;
  /** Fallback locale consulted when a key is absent from the active locale. Defaults to `'en'`. */
  readonly fallbackLocale?: string;
  /** Optional font fallback settings for CJK and non-ASCII scripts. */
  readonly fonts?: I18nFontConfig;
  /** Optional callback invoked when a key cannot be resolved in active or fallback locale. */
  readonly onMissingKey?: (key: string, locale: string) => void;
}

/**
 * View-layer localization handle (strictly outside `src/sim/`).
 */
export interface I18nHandle {
  /**
   * Translate `key` using the active locale with fallback to `fallbackLocale`,
   * `{var}` placeholder interpolation, and CLDR plural selection when `params.count`
   * is numeric (`key.zero` / `key.one` / `key.few` / `key.many` / `key.other`).
   */
  t(key: string, params?: I18nParams): string;
  /** Check whether `key` exists in the active or fallback locale (or specified locale). */
  has(key: string, locale?: string): boolean;
  /** Switch active locale and notify subscribers. */
  setLocale(locale: string): void;
  /** Return the currently active locale tag. */
  getLocale(): string;
  /** List all registered locale tags. */
  getAvailableLocales(): readonly string[];
  /** Register or merge additional messages for `locale`. */
  addMessages(locale: string, messages: LocaleDictionary): void;
  /**
   * Determine whether a locale tag or rendered string requires a CJK / non-ASCII
   * system font fallback instead of an ASCII-only bitmap font atlas.
   */
  needsSystemFontFallback(textOrLocale?: string): boolean;
  /**
   * Resolve the best font family for `locale` (or active locale) and optional text sample,
   * automatically falling back to `nonAsciiFallbackFont` for CJK / non-ASCII scripts.
   */
  getFontFamily(options?: { readonly locale?: string; readonly text?: string }): string;
  /** Subscribe to locale changes. Returns an unsubscribe callback. */
  onLocaleChange(listener: (locale: string) => void): () => void;
}

const DEFAULT_NON_ASCII_FONT =
  '"Noto Sans CJK SC", "Noto Sans JP", "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Malgun Gothic", sans-serif';

// Matches CJK, Hiragana, Katakana, Hangul, Cyrillic, Arabic, Hebrew, Thai, Devanagari scripts.
const NON_ASCII_SCRIPT_RE =
  /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Script=Cyrillic}|\p{Script=Arabic}|\p{Script=Hebrew}|\p{Script=Thai}|\p{Script=Devanagari}/u;

const NON_ASCII_LOCALE_PREFIXES = new Set([
  'zh',
  'ja',
  'ko',
  'ru',
  'uk',
  'ar',
  'he',
  'iw',
  'th',
  'hi',
  'el',
  'bg',
  'sr',
  'fa',
]);

function flattenDictionary(
  dict: LocaleDictionary,
  prefix = '',
  out: Map<string, string> = new Map(),
): Map<string, string> {
  for (const [k, v] of Object.entries(dict)) {
    const fullKey = prefix.length > 0 ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out.set(fullKey, v);
    } else if (v !== null && typeof v === 'object') {
      flattenDictionary(v, fullKey, out);
    }
  }
  return out;
}

function resolvePluralCategory(locale: string, count: number): string {
  if (typeof Intl !== 'undefined' && typeof Intl.PluralRules === 'function') {
    try {
      return new Intl.PluralRules(locale).select(count);
    } catch {
      // Fall through to simple cardinal rule.
    }
  }
  return count === 1 ? 'one' : 'other';
}

function interpolate(template: string, params?: I18nParams): string {
  if (params === undefined) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name: string) => {
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

function getBaseLocale(locale: string): string {
  const dash = locale.indexOf('-');
  return (dash >= 0 ? locale.slice(0, dash) : locale).toLowerCase();
}

/**
 * Create a lightweight view-layer i18n helper supporting nested/flat dictionaries,
 * `{var}` interpolation, plural rules, missing-key fallback, and CJK / non-ASCII
 * font fallback selection.
 */
export function createI18n(options: I18nOptions): I18nHandle {
  const dictionaries = new Map<string, Map<string, string>>();
  for (const [locale, dict] of Object.entries(options.messages)) {
    dictionaries.set(locale, flattenDictionary(dict));
  }

  const localeKeys = Object.keys(options.messages);
  let activeLocale =
    options.defaultLocale ?? localeKeys[0] ?? 'en';
  const fallbackLocale = options.fallbackLocale ?? 'en';
  const defaultFont = options.fonts?.defaultFont ?? 'sans-serif';
  const nonAsciiFallbackFont =
    options.fonts?.nonAsciiFallbackFont ?? DEFAULT_NON_ASCII_FONT;
  const localeFonts = options.fonts?.localeFonts ?? {};

  const listeners = new Set<(locale: string) => void>();

  const lookupInLocale = (locale: string, key: string): string | undefined => {
    const exact = dictionaries.get(locale)?.get(key);
    if (exact !== undefined) {
      return exact;
    }
    const base = getBaseLocale(locale);
    if (base !== locale) {
      return dictionaries.get(base)?.get(key);
    }
    return undefined;
  };

  const lookupWithFallback = (key: string): string | undefined => {
    const primary = lookupInLocale(activeLocale, key);
    if (primary !== undefined) {
      return primary;
    }
    if (fallbackLocale !== activeLocale) {
      return lookupInLocale(fallbackLocale, key);
    }
    return undefined;
  };

  const resolvePluralInLocale = (
    locale: string,
    key: string,
    count: number,
  ): string | undefined => {
    if (count === 0) {
      const zeroForm = lookupInLocale(locale, `${key}.zero`);
      if (zeroForm !== undefined) {
        return zeroForm;
      }
    }
    const category = resolvePluralCategory(locale, count);
    const exactForm = lookupInLocale(locale, `${key}.${category}`);
    if (exactForm !== undefined) {
      return exactForm;
    }
    return lookupInLocale(locale, `${key}.other`);
  };

  const resolveTemplate = (key: string, params?: I18nParams): string | undefined => {
    if (params !== undefined && typeof params.count === 'number') {
      const primaryPlural = resolvePluralInLocale(activeLocale, key, params.count);
      if (primaryPlural !== undefined) {
        return primaryPlural;
      }
      if (fallbackLocale !== activeLocale) {
        const fallbackPlural = resolvePluralInLocale(
          fallbackLocale,
          key,
          params.count,
        );
        if (fallbackPlural !== undefined) {
          return fallbackPlural;
        }
      }
    }
    return lookupWithFallback(key);
  };

  const needsSystemFontFallback = (textOrLocale?: string): boolean => {
    const sample = textOrLocale ?? activeLocale;
    if (NON_ASCII_SCRIPT_RE.test(sample)) {
      return true;
    }
    const base = getBaseLocale(sample);
    return NON_ASCII_LOCALE_PREFIXES.has(base);
  };

  return {
    t(key: string, params?: I18nParams): string {
      const template = resolveTemplate(key, params);
      if (template === undefined) {
        options.onMissingKey?.(key, activeLocale);
        return key;
      }
      return interpolate(template, params);
    },
    has(key: string, locale?: string): boolean {
      if (locale !== undefined) {
        return lookupInLocale(locale, key) !== undefined;
      }
      return lookupWithFallback(key) !== undefined;
    },
    setLocale(locale: string): void {
      if (locale === activeLocale || locale.length === 0) {
        return;
      }
      activeLocale = locale;
      for (const listener of Array.from(listeners)) {
        listener(activeLocale);
      }
    },
    getLocale(): string {
      return activeLocale;
    },
    getAvailableLocales(): readonly string[] {
      return [...dictionaries.keys()];
    },
    addMessages(locale: string, messages: LocaleDictionary): void {
      let existing = dictionaries.get(locale);
      if (existing === undefined) {
        existing = new Map<string, string>();
        dictionaries.set(locale, existing);
      }
      flattenDictionary(messages, '', existing);
    },
    needsSystemFontFallback,
    getFontFamily(fontOptions?: {
      readonly locale?: string;
      readonly text?: string;
    }): string {
      const loc = fontOptions?.locale ?? activeLocale;
      const base = getBaseLocale(loc);
      const override = localeFonts[loc] ?? localeFonts[base];
      if (override !== undefined) {
        return override;
      }
      if (
        needsSystemFontFallback(loc) ||
        (fontOptions?.text !== undefined &&
          needsSystemFontFallback(fontOptions.text))
      ) {
        return nonAsciiFallbackFont;
      }
      return defaultFont;
    },
    onLocaleChange(listener: (locale: string) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
