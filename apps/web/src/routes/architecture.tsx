import { createFileRoute } from "@tanstack/react-router";
import { EstateGraph } from "../components/EstateGraph.tsx";
import { PageTitle } from "../components/ui.tsx";
import { ESTATE_FILES } from "../domain/estate-files.ts";
import { useLocale } from "../i18n/index.tsx";

export const Route = createFileRoute("/architecture")({ component: Architecture });

function Architecture() {
  const { t } = useLocale();
  return (
    <section className="reg-teal py-12 lg:py-20">
      <div className="wrap">
        <PageTitle title={t("graph.title")}>{t("graph.lead")}</PageTitle>
        <EstateGraph files={ESTATE_FILES} />
      </div>
    </section>
  );
}
