import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { hostingCost, TENDER_PENCE, TENDER_VOLUMES } from "../domain/cost.ts";
import { poundsText, roundedPoundsText } from "../format.ts";
import { type Locale, useLocale } from "../i18n/index.tsx";

export const REPOSITORY = "https://github.com/sibylline-labs/open-trent-payments";
export const NOTICE = `${REPOSITORY}/blob/main/NOTICE.md`;

const LANGUAGES: ReadonlyArray<{ readonly locale: Locale; readonly name: string }> = [
  { locale: "en-GB", name: "English" },
  { locale: "cy-GB", name: "Cymraeg" },
];

function Languages() {
  const { locale, t } = useLocale();
  const { pathname } = useLocation();
  return (
    <nav aria-label={t("nav.language")} className="-mx-2 flex gap-1">
      {LANGUAGES.map((language) => (
        <Link
          key={language.locale}
          to={pathname}
          search={(search: object) => ({ ...search, lang: language.locale })}
          resetScroll={false}
          lang={language.locale}
          hrefLang={language.locale}
          aria-current={language.locale === locale ? "true" : undefined}
          className="inline-flex min-h-11 items-center px-2 underline-offset-4 hover:underline aria-[current]:font-semibold aria-[current]:underline"
        >
          {language.name}
        </Link>
      ))}
    </nav>
  );
}

const PAGES = [
  { to: "/", label: "nav.pay" },
  { to: "/wire", label: "nav.wire" },
  { to: "/lab", label: "nav.lab" },
  { to: "/architecture", label: "nav.architecture" },
  { to: "/cost", label: "nav.cost" },
] as const;

function Header() {
  const { t } = useLocale();
  return (
    <header className="border-b border-line">
      <div className="wrap flex flex-wrap items-center justify-between gap-x-8 gap-y-1 py-3">
        <Link to="/" className="flex min-h-11 items-center gap-3">
          <img src="/icon.svg" alt="" width="36" height="36" />
          <span className="font-display text-xl font-semibold">{t("site.name")}</span>
        </Link>
        <nav aria-label={t("nav.label")} className="order-last flex w-full flex-wrap gap-x-5 lg:order-none lg:w-auto">
          {PAGES.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: true, includeSearch: false }}
              activeProps={{ className: "font-semibold underline decoration-2" }}
              className="inline-flex min-h-11 items-center underline-offset-8 hover:underline"
            >
              {t(label)}
            </Link>
          ))}
        </nav>
        <Languages />
      </div>
    </header>
  );
}

const HOSTING = hostingCost(TENDER_VOLUMES);

function CostBanner() {
  const { t } = useLocale();
  return (
    <aside aria-label={t("banner.label")} className="reg-teal">
      <div className="wrap flex flex-wrap items-center gap-x-6 gap-y-1 py-2.5">
        <p className="flex flex-wrap gap-x-5 font-mono font-medium">
          <span className="text-accent">{t("banner.host", { price: roundedPoundsText(HOSTING.monthPence) })}</span>
          <span>{t("banner.tender", { price: poundsText(TENDER_PENCE) })}</span>
        </p>
        <Link to="/cost" className="inline-flex min-h-6 items-center underline underline-offset-4">
          {t("banner.link")}
        </Link>
      </div>
    </aside>
  );
}

function Footer() {
  const { t } = useLocale();
  const links = [
    { href: REPOSITORY, label: t("footer.source") },
    { href: NOTICE, label: t("footer.notice") },
    { href: "https://docs.sibylline.group/hera/", label: t("footer.hera") },
    { href: "https://docs.sibylline.group/pragma/", label: t("footer.pragma") },
  ];
  return (
    <footer className="border-t border-line py-12">
      <div className="wrap grid gap-8 md:grid-cols-[2fr_1fr]">
        <div className="max-w-2xl space-y-3 text-ink-2">
          <p>{t("footer.independent")}</p>
          <p>{t("footer.synthetic")}</p>
        </div>
        <ul>
          {links.map(({ href, label }) => (
            <li key={href}>
              <a href={href} className="inline-flex min-h-9 items-center underline underline-offset-4">
                {label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}

export function Layout({ children }: { readonly children: ReactNode }) {
  const { t } = useLocale();
  return (
    <>
      <a
        href="#main"
        className="sr-only z-10 rounded-full bg-lime px-5 py-3 font-semibold text-[#0a0a0a] focus:not-sr-only focus:fixed focus:left-4 focus:top-3"
      >
        {t("nav.skip")}
      </a>
      <CostBanner />
      <Header />
      <main id="main" tabIndex={-1} className="outline-none">
        {children}
      </main>
      <Footer />
    </>
  );
}
