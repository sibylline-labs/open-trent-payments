import { createContext, type ReactNode, useContext } from "react";
import { cy } from "./cy.ts";
import { en, type MessageKey } from "./en.ts";
import { WELSH_TERMS } from "./terms.ts";

export type { MessageKey } from "./en.ts";

export const LOCALES = ["en-GB", "cy-GB"] as const;
export type Locale = (typeof LOCALES)[number];

const MESSAGES: Readonly<Record<Locale, Readonly<Record<MessageKey, string>>>> = { "en-GB": en, "cy-GB": cy };

export type Translate = (key: MessageKey, values?: Readonly<Record<string, string | number>>) => string;

export const translator =
  (locale: Locale): Translate =>
  (key, values = {}) =>
    MESSAGES[locale][key].replace(/\{(\w+)\}/g, (gap, name: string) => String(values[name] ?? gap));

const LocaleContext = createContext<Locale>("en-GB");

export function LocaleProvider({ locale, children }: { readonly locale: Locale; readonly children: ReactNode }) {
  return <LocaleContext value={locale}>{children}</LocaleContext>;
}

export function useLocale(): { readonly locale: Locale; readonly t: Translate } {
  const locale = useContext(LocaleContext);
  return { locale, t: translator(locale) };
}

/** A sentence a package supplies in English. One with no Welsh is marked as English for screen readers. */
export function Term({ children }: { readonly children: string }) {
  const { locale } = useLocale();
  const welsh = WELSH_TERMS[children];
  return locale === "cy-GB" && welsh !== undefined ? welsh : <span lang="en-GB">{children}</span>;
}
