import { Result } from "effect";
import type { GuaranteeBreach, IsoDate } from "@open-trent-payments/payments-core";
import { useState } from "react";
import { answerNotice, type CalendarDay, type NoticeAnswer, type NoticeInput, suggestedNoticeDay } from "../domain/notice.ts";
import { dateText, dayOfMonth, poundsText, WEEKDAY_HEADINGS } from "../format.ts";
import { type Translate, useLocale } from "../i18n/index.tsx";
import { Field, Verdict } from "./ui.tsx";

export function NoticeCalculator({ today }: { readonly today: IsoDate }) {
  const { t } = useLocale();
  const [input, setInput] = useState<NoticeInput>({
    receivedOn: suggestedNoticeDay(today),
    debitOn: "",
    notifiedPounds: "48.75",
    debitPounds: "48.75",
  });
  const answer = answerNotice(input);
  const field = (name: keyof NoticeInput) => ({
    value: input[name],
    onChange: (event: { readonly currentTarget: { readonly value: string } }) => setInput({ ...input, [name]: event.currentTarget.value }),
  });
  return (
    <div className="grid items-start gap-10 lg:grid-cols-[1fr_1.35fr] lg:gap-16">
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label={t("notice.received")} type="date" {...field("receivedOn")} />
        <Field label={t("notice.debit")} hint={t("notice.debitHint")} type="date" {...field("debitOn")} />
        <Field label={t("notice.notified")} hint={t("notice.poundsHint")} inputMode="decimal" maxLength={10} {...field("notifiedPounds")} />
        <Field label={t("notice.amount")} inputMode="decimal" maxLength={10} {...field("debitPounds")} />
      </div>
      {Result.match(answer, {
        onFailure: (code) => <Verdict tone="wait" title={t(`error.${code}`)} />,
        onSuccess: (found) => <Answer answer={found} />,
      })}
    </div>
  );
}

function breachText(breach: GuaranteeBreach, t: Translate): string {
  const key = `notice.breach.${breach.rule}` as const;
  if (breach.rule === "notice-too-short") return t(key, { given: breach.givenWorkingDays, required: breach.requiredWorkingDays });
  if (breach.rule === "amount-differs-from-notice") {
    return t(key, { notified: poundsText(breach.notifiedPence), proposed: poundsText(breach.proposedPence) });
  }
  return t(key);
}

function Answer({ answer: { receivedOn, earliest, debitOn, check, calendar } }: { readonly answer: NoticeAnswer }) {
  const { locale, t } = useLocale();
  const steps: ReadonlyArray<readonly [string, IsoDate]> =
    check.status === "compliant"
      ? [
          [t("notice.input"), check.cycle.inputDay],
          [t("notice.processing"), check.cycle.processingDay],
          [t("notice.entry"), check.cycle.entryDay],
        ]
      : [[t("notice.earliest"), earliest]];
  return (
    <div className="space-y-8">
      <Verdict tone={check.status === "compliant" ? "good" : "bad"} title={t(check.status === "compliant" ? "notice.ok" : "notice.breach")}>
        {check.status === "breach" ? (
          <ul className="space-y-1">
            {check.breaches.map((breach) => (
              <li key={breach.rule}>{breachText(breach, t)}</li>
            ))}
          </ul>
        ) : null}
      </Verdict>
      <dl className="divide-y divide-line border-y border-line">
        {steps.map(([label, date]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-6 py-3">
            <dt className="text-ink-2">{label}</dt>
            <dd className="font-semibold">{dateText(date, locale)}</dd>
          </div>
        ))}
      </dl>
      {calendar.length > 0 ? (
        <Calendar days={calendar} receivedOn={receivedOn} debitOn={debitOn} />
      ) : null}
    </div>
  );
}

function Calendar({ days, receivedOn, debitOn }: { readonly days: ReadonlyArray<CalendarDay>; readonly receivedOn: IsoDate; readonly debitOn: IsoDate }) {
  const { locale, t } = useLocale();
  const meaning = ({ date, isWorkingDay, count }: CalendarDay) => {
    if (date === debitOn) return t("notice.day.debit");
    if (date === receivedOn) return t("notice.day.notice");
    if (!isWorkingDay) return t("notice.day.closed");
    return count === null ? "" : t("notice.day.count", { count });
  };
  return (
    <div>
      <div aria-hidden="true" className="mb-1.5 grid grid-cols-7 gap-1.5 text-sm text-ink-2">
        {WEEKDAY_HEADINGS[locale].map((name) => (
          <span key={name} className="px-2">
            {name}
          </span>
        ))}
      </div>
      <ol aria-label={t("notice.calendar")} className="grid grid-cols-7 gap-1.5">
        {days.map((day) => (
          <li
            key={day.date}
            className="day"
            data-closed={day.isWorkingDay ? undefined : ""}
            data-mark={day.date === debitOn ? "debit" : day.date === receivedOn ? "notice" : undefined}
          >
            <span className="sr-only">
              {dateText(day.date, locale)} {meaning(day)}
            </span>
            <span aria-hidden="true" className="font-semibold">
              {dayOfMonth(day.date)}
            </span>
            {day.date === debitOn || day.date === receivedOn ? (
              // A word is too long for a phone, where the outline and the colour still show the day.
              <span aria-hidden="true" className="hidden truncate text-xs sm:block">
                {meaning(day)}
              </span>
            ) : (
              <span aria-hidden="true" className="text-xs">
                {day.count === null ? "" : `+${day.count}`}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
