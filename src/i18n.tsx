import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "zh" | "en";

const STORAGE_KEY = "ai-forum-locale";

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  isEn: boolean;
  tr: (zh: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "zh",
  setLocale: () => {},
  isEn: false,
  tr: (zh) => zh,
});

function readInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh") return saved;
  } catch {
    // ignore storage errors
  }
  return "zh";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
    document.title =
      locale === "en"
        ? "AI Forum · Multi-Model Debate & Consensus"
        : "AI Forum · 多模型圆桌辩论与共识";
  }, [locale]);

  const tr = useCallback((zh: string, en: string) => (locale === "en" ? en : zh), [locale]);

  return (
    <I18nContext.Provider value={{ locale, setLocale, isEn: locale === "en", tr }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
