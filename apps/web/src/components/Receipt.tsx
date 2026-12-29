import { useState } from "react";
import { CUSTOMERS, hostingCost, TENDER_PENCE, TENDER_REFERENCE, TENDER_VOLUMES, type Volumes } from "../domain/cost.ts";
import { countText, poundsText } from "../format.ts";
import { useLocale } from "../i18n/index.tsx";
import { NOTICE } from "./Layout.tsx";
import { PageTitle } from "./ui.tsx";

const link = "inline-flex min-h-11 items-center underline underline-offset-4";

export function Receipt() {
  const { t } = useLocale();
  const [volumes, setVolumes] = useState<Volumes>(TENDER_VOLUMES);
  const cost = hostingCost(volumes);
  const slider = (label: string, name: keyof Volumes, min: number, max: number) => (
    <label className="block">
      <span className="flex justify-between gap-4 font-medium">
        {label}
        <output className="font-mono font-semibold">{volumes[name]}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        value={volumes[name]}
        onChange={(event) => setVolumes({ ...volumes, [name]: Number(event.currentTarget.value) })}
        className="mt-2 h-8 w-full accent-lime"
      />
    </label>
  );
  return (
    <div className="grid items-start gap-12 lg:grid-cols-[1.1fr_1fr] lg:gap-20">
      <div>
        <PageTitle title={t("cost.title")}>
          {t("cost.lead", { tender: poundsText(TENDER_PENCE), customers: countText(CUSTOMERS) })}
        </PageTitle>
        <div className="max-w-md space-y-6">
          {slider(t("cost.collections"), "collectionsPerCustomerPerYear", 1, 52)}
          {slider(t("cost.visits"), "visitsPerCustomerPerYear", 0, 52)}
        </div>
        <h2 className="mt-12 text-xl font-semibold">{t("cost.fair")}</h2>
        <p className="mt-2 max-w-prose text-ink-2">{t("cost.fair.body")}</p>
        <a href={NOTICE} className={`${link} mt-3`}>
          {t("cost.notice")}
        </a>
      </div>
      <div className="reg-paper torn mx-auto w-full max-w-lg px-6 pt-8 font-mono sm:px-8">
        <p className="text-center font-semibold">{t("site.name")}</p>
        <p className="mb-6 text-center text-sm text-ink-2">{t("cost.shop")}</p>
        <dl className="space-y-3">
          <Line label={t("cost.plan")} value={poundsText(cost.planPence)} />
          {cost.lines.map(({ id, used, pence }) => (
            <Line
              key={id}
              label={t(`cost.meter.${id}`)}
              note={t("cost.used", { used: countText(used) })}
              value={pence === 0 ? t("cost.included") : poundsText(pence)}
            />
          ))}
          <Line label={t("cost.month")} value={poundsText(cost.monthPence)} isTotal />
          <Line label={t("cost.contract")} value={poundsText(cost.contractPence)} isTotal />
          <Line label={`${t("cost.tender")} ${TENDER_REFERENCE}`} value={poundsText(TENDER_PENCE)} isTotal />
        </dl>
        <p className="mt-6 text-sm text-ink-2">{t("cost.method")}</p>
        <a href="https://developers.cloudflare.com/workers/platform/pricing/" className={`${link} text-sm`}>
          {t("cost.prices")}
        </a>
      </div>
    </div>
  );
}

interface LineProps {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
  readonly isTotal?: boolean;
}

function Line({ label, value, note, isTotal = false }: LineProps) {
  return (
    <div className={`flex items-baseline justify-between gap-4 ${isTotal ? "border-t border-dashed border-field pt-3 text-lg font-bold" : ""}`}>
      <dt>
        {label}
        {note ? (
          <span className="block text-sm text-ink-2">{note}</span>
        ) : null}
      </dt>
      <dd className="shrink-0 text-right">{value}</dd>
    </div>
  );
}
