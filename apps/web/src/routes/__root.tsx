import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Link, Outlet, retainSearchParams, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Layout } from "../components/Layout.tsx";
import { type Locale, LocaleProvider, LOCALES, translator, useLocale } from "../i18n/index.tsx";
import styles from "../styles/app.css?url";

interface SiteSearch {
  readonly lang?: Locale;
}

const isLocale = (value: unknown): value is Locale => LOCALES.some((locale) => locale === value);

export const Route = createRootRouteWithContext<{ readonly queryClient: QueryClient }>()({
  validateSearch: ({ lang }: Record<string, unknown>): SiteSearch => (isLocale(lang) ? { lang } : {}),
  search: { middlewares: [retainSearchParams(["lang"])] },
  head: ({ match }) => {
    const t = translator(match.search.lang ?? "en-GB");
    return {
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        { name: "theme-color", content: "#0d2e2b" },
        { title: t("site.name") },
        { name: "description", content: t("site.description") },
      ],
      links: [
        { rel: "stylesheet", href: styles },
        { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
      ],
    };
  },
  shellComponent: Document,
  component: Site,
  notFoundComponent: NotFound,
  errorComponent: Crashed,
});

function Document({ children }: { readonly children: ReactNode }) {
  const { lang = "en-GB" } = Route.useSearch();
  return (
    <html lang={lang}>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function Site() {
  const { lang = "en-GB" } = Route.useSearch();
  const { queryClient } = Route.useRouteContext();
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider locale={lang}>
        <Layout>
          <Outlet />
        </Layout>
      </LocaleProvider>
    </QueryClientProvider>
  );
}

function NotFound() {
  const { t } = useLocale();
  return (
    <div className="wrap py-24">
      <h1 className="font-display text-title font-medium">{t("notFound.title")}</h1>
      <p className="mt-4 text-lead text-ink-2">{t("notFound.body")}</p>
      <Link to="/" className="action mt-8">
        {t("notFound.home")}
      </Link>
    </div>
  );
}

/** Shown outside the layout, which may be what failed. */
function Crashed() {
  const { lang = "en-GB" } = Route.useSearch();
  const t = translator(lang);
  return (
    <main className="wrap py-24">
      <h1 className="font-display text-title font-medium">{t("crash.title")}</h1>
      <p className="mt-4 text-lead text-ink-2">{t("crash.body")}</p>
      <button type="button" onClick={() => window.location.reload()} className="action mt-8">
        {t("crash.reload")}
      </button>
    </main>
  );
}
