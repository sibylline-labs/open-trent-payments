import { createFileRoute } from "@tanstack/react-router";
import { SeedLab } from "../components/SeedLab.tsx";
import { PageTitle } from "../components/ui.tsx";
import { useLocale } from "../i18n/index.tsx";

export const Route = createFileRoute("/lab")({ component: Lab });

function Lab() {
  const { t } = useLocale();
  return (
    <section className="reg-teal py-12 lg:py-20">
      <div className="wrap">
        <PageTitle title={t("lab.title")}>{t("lab.lead")}</PageTitle>
        <SeedLab />
      </div>
    </section>
  );
}
