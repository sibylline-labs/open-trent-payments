import type { IsoDate } from "@open-trent-payments/payments-core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { DEMO_ACCOUNTS, getSchedule } from "../api.ts";
import type { Schedule } from "../contract.ts";
import { dateText, poundsText } from "../format.ts";
import { type Locale, useLocale } from "../i18n/index.tsx";
import { SelectField, Verdict } from "./ui.tsx";

type Account = (typeof DEMO_ACCOUNTS)[number];

/** Severn Trent in English, Hafren Dyfrdwy in Welsh. */
const FIRST_ACCOUNT: Readonly<Record<Locale, Account>> = { "en-GB": "A-1A2B3C4D", "cy-GB": "A-5E6F7A8B" };

export function ScheduleLookup() {
  const { locale, t } = useLocale();
  const [chosen, setAccount] = useState<Account | null>(null);
  const account = chosen ?? FIRST_ACCOUNT[locale];
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["schedule", account],
    queryFn: ({ signal }) => getSchedule(account, signal),
  });
  return (
    <div className="space-y-8">
      <div className="max-w-xs">
        <SelectField label={t("schedule.account")} value={account} options={DEMO_ACCOUNTS.map((id) => ({ value: id, label: id }))} onPick={setAccount} />
      </div>
      {isError ? (
        <Verdict tone="bad" title={t("schedule.error")}>
          <p>{t("schedule.error.body")}</p>
          <button type="button" className="quiet mt-2 text-ink" onClick={() => void refetch()}>
            {t("schedule.retry")}
          </button>
        </Verdict>
      ) : isPending ? (
        <p role="status" className="text-ink-2">
          {t("schedule.loading")}
        </p>
      ) : data === null ? (
        <Verdict tone="wait" title={t("schedule.missing")} />
      ) : (
        <Plan schedule={data} />
      )}
    </div>
  );
}

const STATE_TONE = { scheduled: "text-ink-2", collected: "text-accent", unpaid: "text-danger", refunded: "text-ink" } as const;

function Plan({ schedule: { serviceUserName, instruction, instalments, notices } }: { readonly schedule: Schedule }) {
  const { locale, t } = useLocale();
  const notice = notices.find((candidate) => candidate.locale === locale);
  return (
    <div className="grid items-start gap-10 lg:grid-cols-[1.2fr_1fr] lg:gap-16">
      <div>
        <h3 className="text-xl font-semibold">{serviceUserName}</h3>
        <p className="mt-1 text-ink-2">
          {t("schedule.reference")} <span className="font-mono text-ink">{instruction.reference}</span>. {t("schedule.instruction")}:{" "}
          <span className="font-semibold text-ink">{t(`schedule.instruction.${instruction.status}`)}</span>
        </p>
        <table className="mt-5 w-full text-left">
          <thead className="border-b border-field text-sm text-ink-2">
            <tr>
              <th scope="col" className="py-2 pr-4 font-medium">{t("schedule.due")}</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">{t("schedule.amount")}</th>
              <th scope="col" className="py-2 pl-6 font-medium">{t("schedule.state")}</th>
            </tr>
          </thead>
          <tbody>
            {instalments.map(({ dueOn, amountPence, status }) => (
              <tr key={dueOn} className="border-b border-line">
                <td className="py-3 pr-4">{dateText(dueOn as IsoDate, locale)}</td>
                <td className="py-3 pr-4 text-right font-semibold">{poundsText(amountPence)}</td>
                <td className={`py-3 pl-6 font-semibold ${STATE_TONE[status]}`}>{t(`schedule.state.${status}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {notice ? (
        <section aria-label={notice.title} className="rounded-2xl bg-bone p-6">
          <h3 className="font-display text-2xl font-medium">{notice.title}</h3>
          <div className="mt-4 space-y-3 text-ink-2">
            {notice.paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
