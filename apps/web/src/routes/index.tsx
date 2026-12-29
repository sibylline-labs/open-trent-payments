import { ukDate } from "@open-trent-payments/payments-core";
import { createFileRoute } from "@tanstack/react-router";
import { BankCheck } from "../components/BankCheck.tsx";
import { NoticeCalculator } from "../components/NoticeCalculator.tsx";
import { Recovery } from "../components/Recovery.tsx";
import { ScheduleLookup } from "../components/ScheduleLookup.tsx";
import { Heading } from "../components/ui.tsx";
import { UNPAID_PENCE } from "../domain/recovery.ts";
import { poundsText } from "../format.ts";
import { useLocale } from "../i18n/index.tsx";

export const Route = createFileRoute("/")({
  // Read once by the Worker and sent with the page, so both render the same day.
  loader: () => ({ today: ukDate(Date.now()) }),
  component: Pay,
});

function Pay() {
  const { t } = useLocale();
  const { today } = Route.useLoaderData();
  return (
    <>
      <section className="py-12 lg:py-20">
        <div className="wrap grid items-center gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-16">
          <div>
            <h1 className="font-display text-hero font-medium">{t("bank.title")}</h1>
            <p className="mt-6 max-w-xl text-lead text-ink-2">{t("bank.lead")}</p>
          </div>
          <BankCheck />
        </div>
      </section>
      <section className="border-t border-line py-16 lg:py-24">
        <div className="wrap space-y-10">
          <Heading title={t("notice.title")}>{t("notice.lead")}</Heading>
          <NoticeCalculator today={today} />
        </div>
      </section>
      <section className="border-t border-line py-16 lg:py-24">
        <div className="wrap space-y-10">
          <Heading title={t("recovery.title")}>{t("recovery.lead", { amount: poundsText(UNPAID_PENCE) })}</Heading>
          <Recovery today={today} />
        </div>
      </section>
      <section className="border-t border-line py-16 lg:py-24">
        <div className="wrap space-y-10">
          <Heading title={t("schedule.title")}>{t("schedule.lead")}</Heading>
          <ScheduleLookup />
        </div>
      </section>
    </>
  );
}
