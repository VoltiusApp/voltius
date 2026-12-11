// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import i18n, { ensureLocale } from "./index";
import { translateSingleOrCount } from "./translate";
import { useLocaleStore } from "@/stores/localeStore";
import { usePolicyStore } from "@/stores/policyStore";

const loadedPolicy = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/invoke", () => ({
  invoke: async (cmd: string) =>
    cmd === "policy_load" ? { doc: { policy: loadedPolicy.value, defaults: {} }, issues: [] } : undefined,
}));

describe("i18n instance", () => {
  afterEach(async () => {
    loadedPolicy.value = {};
    await usePolicyStore.getState().load();
    useLocaleStore.getState().setLocale("en");
  });

  it("returns the English string by default", () => {
    expect(i18n.t("settings.appearance.interface")).toBe("Interface");
  });

  it("falls back to English for a missing French key", async () => {
    await i18n.changeLanguage("fr");
    expect(i18n.t("settings.appearance.interface")).toBe("Interface");
    await i18n.changeLanguage("en");
  });

  it("loads a non-English locale only when asked for", async () => {
    expect(i18n.hasResourceBundle("ru", "translation")).toBe(false);
    await ensureLocale("ru");
    expect(i18n.hasResourceBundle("ru", "translation")).toBe(true);
    await ensureLocale("fr");
    expect(i18n.getFixedT("fr")("settings.terminal.heading")).toBe("Comportement du terminal");
  });

  it("follows the locale setting once that locale's strings are in", async () => {
    useLocaleStore.getState().setLocale("cs");
    expect(i18n.language).toBe("en");
    await ensureLocale("cs");
    await Promise.resolve();
    expect(i18n.language).toBe("cs");
    useLocaleStore.getState().setLocale("en");
    expect(i18n.language).toBe("en");
  });

  it("returns the key itself for an unknown key", () => {
    expect(i18n.t("nonexistent.key.here")).toBe("nonexistent.key.here");
  });

  it("locale range moves i18n to an allowed language", async () => {
    useLocaleStore.getState().setLocale("cs");
    await ensureLocale("cs");
    await Promise.resolve();
    expect(i18n.language).toBe("cs");
    loadedPolicy.value = { "appSettings.locale": { $range: { allowed: ["fr", "pt"] } } };
    await ensureLocale("fr");
    await usePolicyStore.getState().load();
    await Promise.resolve();
    expect(i18n.language).toBe("fr");
  });

  it("zh-TW falls back to English instead of Simplified Chinese when zh is already loaded", async () => {
    await ensureLocale("zh");
    await ensureLocale("zh-TW");
    i18n.addResource("en", "translation", "__testFallbackKey", "English fallback");
    i18n.addResource("zh", "translation", "__testFallbackKey", "简体回退");
    await i18n.changeLanguage("zh-TW");
    expect(i18n.t("__testFallbackKey")).toBe("English fallback");
    await i18n.changeLanguage("en");
  });

  it("zh-TW shows item and member names for single-item operations", async () => {
    await ensureLocale("zh-TW");
    const t = i18n.getFixedT("zh-TW");
    expect(translateSingleOrCount(t, "fileTransfer.side.download", 1, "notes.txt")).toBe("下載「notes.txt」");
    expect(translateSingleOrCount(t, "fileTransfer.side.download", 3, "notes.txt")).toBe("下載 3 個項目");
    expect(translateSingleOrCount(t, "fileTransfer.page.transferLeftToRight", 1, "a.log")).toBe("傳輸「a.log」→");
    expect(translateSingleOrCount(t, "terminal.sftp.downloadTitle", 1, "b.tar")).toBe("下載「b.tar」");
    expect(t("members.offboarding.removeTitle", { count: 1, names: "Alice" })).toBe("要從此團隊移除 Alice 嗎？");
  });
});
