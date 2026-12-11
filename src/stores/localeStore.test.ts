import { describe, it, expect, beforeEach } from "vitest";
import { useLocaleStore, SUPPORTED_LOCALES, systemLocale, localeSetting } from "./localeStore";
import { usePolicyStore } from "./policyStore";
import { useAppSettingsTimestampStore } from "./appSettingsTimestampStore";
import { useSyncPrefsStore } from "./syncPrefsStore";

describe("localeStore", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "en" });
  });

  it("starts a fresh install in the first supported system language", () => {
    expect(systemLocale(["ko-KR", "cs-CZ", "fr-FR"])).toBe("cs");
    expect(systemLocale(["zh-CN"])).toBe("zh");
    expect(systemLocale(["zh-TW"])).toBe("zh-TW");
    expect(systemLocale(["zh-Hant-TW"])).toBe("zh-TW");
    expect(systemLocale(["zh-Hant"])).toBe("zh-TW");
    expect(systemLocale(["zh-HK"])).toBe("zh-TW");
    expect(systemLocale(["zh-MO"])).toBe("zh-TW");
    expect(systemLocale(["TR"])).toBe("tr");
    expect(systemLocale(["pt-BR"])).toBe("pt-BR");
    expect(systemLocale(["pt-PT"])).toBe("pt-PT");
    expect(systemLocale(["ja-JP"])).toBe("ja");
  });

  it("falls back to English when no system language is supported", () => {
    expect(systemLocale(["it-IT", "ko"])).toBe("en");
    expect(systemLocale(["de-AT"])).toBe("de");
    expect(systemLocale([])).toBe("en");
  });

  it("setLocale updates the locale", () => {
    useLocaleStore.getState().setLocale("fr");
    expect(useLocaleStore.getState().locale).toBe("fr");
  });

  it("setLocale leaves the sync timestamp alone while the language stays on the device", () => {
    useSyncPrefsStore.setState({ syncSettingDomains: {}, settingSyncOverrides: {} });
    useAppSettingsTimestampStore.setState({ updatedAt: new Date(0).toISOString() });
    useLocaleStore.getState().setLocale("fr");
    expect(useAppSettingsTimestampStore.getState().updatedAt).toBe(new Date(0).toISOString());
  });

  it("setLocale bumps the sync timestamp once the language is synced", () => {
    useSyncPrefsStore.setState({ syncSettingDomains: {}, settingSyncOverrides: { "appSettings.locale": true } });
    useAppSettingsTimestampStore.setState({ updatedAt: new Date(0).toISOString() });
    useLocaleStore.getState().setLocale("fr");
    expect(useAppSettingsTimestampStore.getState().updatedAt).not.toBe(new Date(0).toISOString());
  });

  it("exposes every shipped locale, English first", () => {
    const values = SUPPORTED_LOCALES.map((l) => l.value);
    expect(values).toEqual(["en", "de", "fr", "ru", "zh", "zh-TW", "tr", "cs", "pt", "pt-BR", "pt-PT", "ja"]);
  });

  it("every supported locale is settable and carries a native label", () => {
    for (const { value, label } of SUPPORTED_LOCALES) {
      useLocaleStore.getState().setLocale(value);
      expect(useLocaleStore.getState().locale).toBe(value);
      expect(label.trim()).not.toBe("");
    }
  });

  it("setter is a no-op under a lock", () => {
    const empty = { policy: {}, defaults: {} };
    usePolicyStore.setState({ machine: { policy: { "appSettings.locale": "fr" }, defaults: {} }, server: empty });
    useLocaleStore.getState().setLocale("cs");
    expect(useLocaleStore.getState().locale).toBe("en");
    expect(localeSetting.get()).toBe("fr");
    usePolicyStore.setState({ machine: empty, server: empty });
  });
});
