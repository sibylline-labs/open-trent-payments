import { createFileRoute } from "@tanstack/react-router";
import { WireInspector } from "../components/WireInspector.tsx";
import { PageTitle } from "../components/ui.tsx";
import { useLocale } from "../i18n/index.tsx";

export const Route = createFileRoute("/wire")({ component: Wire });

function Wire() {
  const { t } = useLocale();
  return (
    <section className="reg-night py-12 lg:py-20">
      <div className="wrap">
        <PageTitle title={t("wire.title")}>{t("wire.lead")}</PageTitle>
        <WireInspector />
      </div>
    </section>
  );
}
