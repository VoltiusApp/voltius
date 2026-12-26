import i18n, { type TFunction } from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";
import { localeSetting, timeFormatSetting } from "@/stores/localeStore";
import { englishBundle, loadLocaleBundle } from "./bundles";
import { translateWith } from "./translate";

// Formatted times are computed at render, so a format change re-renders like a language change.
const TIME_FORMAT_CHANGED = "timeFormatChanged";

// No async backend: i18n.changeLanguage() mutates i18n.language synchronously, which
// non-component callers (e.g. getSettingsNav()) rely on. Only a locale not loaded yet switches late.
i18n.use(initReactI18next).init({
  resources: { en: { translation: englishBundle } },
  lng: localeSetting.get(),
  load: "currentOnly",
  fallbackLng: { "pt-BR": ["pt", "en"], "pt-PT": ["pt", "en"], "zh-TW": ["en"], default: ["en"] },
  interpolation: { escapeValue: false },
  returnNull: false,
  react: { bindI18n: `languageChanged ${TIME_FORMAT_CHANGED}` },
});

const loaded = new Set<string>(["en"]);
const loading = new Map<string, Promise<void>>();

/** Adds a locale's strings to i18n; English ships in the main bundle, the rest load on demand. */
export function ensureLocale(locale: string): Promise<void> {
  if (loaded.has(locale)) return Promise.resolve();
  let pending = loading.get(locale);
  if (!pending) {
    pending = loadLocaleBundle(locale)
      .then((bundle) => {
        if (bundle) i18n.addResourceBundle(locale, "translation", bundle, true, false);
        loaded.add(locale);
      })
      .catch(() => {})
      .finally(() => loading.delete(locale));
    loading.set(locale, pending);
  }
  return pending;
}

/** Resolves once the persisted locale's strings are in, so the first render is already translated. */
export const i18nReady = ensureLocale(localeSetting.get());

function followLocaleSetting() {
  const locale = localeSetting.get();
  if (i18n.language !== locale) i18n.changeLanguage(locale);
  document.documentElement.lang = locale;
}

function followLocale(locale: string) {
  if (loaded.has(locale)) followLocaleSetting();
  else void ensureLocale(locale).then(followLocaleSetting);
}

localeSetting.subscribe(followLocale);
timeFormatSetting.subscribe(() => i18n.emit(TIME_FORMAT_CHANGED));

/** The language the UI strings are in; trails the locale setting while its strings load. */
export function useUiLanguage(): string {
  return (useTranslation().i18n ?? i18n).language;
}
document.documentElement.lang = localeSetting.get();

/** A label that translates on every read, plus its English text for search. */
export interface LazyLabel {
  (): string;
  en: () => string;
}

/** For UI definitions that live outside components (command lists,
 *  registries): resolve the label at render, never at module load, so it
 *  follows the app language. */
export function lazyLabel(text: (t: TFunction) => string): LazyLabel {
  return Object.assign(() => text(i18n.t), { en: () => text(i18n.getFixedT("en")) });
}

export function lazyT(key: string, options?: Record<string, unknown>): LazyLabel {
  return lazyLabel((t) => translateWith(t, key, options));
}

export default i18n;
