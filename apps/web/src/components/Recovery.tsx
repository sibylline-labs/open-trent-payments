import { Result } from "effect";
import {
  ARUDD_REASONS,
  type AruddReasonCode,
  type IsoDate,
  parsePounds,
  recoveryRoutes,
  type RecoveryRoute,
  type VrpRefusal,
} from "@open-trent-payments/payments-core";
import { useState } from "react";
import { attemptRecovery, BANK_ANSWERS, type BankAnswer, consentOn, type RecoveryResult, UNPAID_PENCE } from "../domain/recovery.ts";
import { poundsText } from "../format.ts";
import { type Translate, useLocale } from "../i18n/index.tsx";
import { WELSH_TERMS } from "../i18n/terms.ts";
import { Choices, Field, SelectField, Verdict } from "./ui.tsx";

const REASONS = Object.keys(ARUDD_REASONS) as ReadonlyArray<AruddReasonCode>;
const ANSWERS = Object.keys(BANK_ANSWERS) as ReadonlyArray<BankAnswer>;

export function Recovery({ today }: { readonly today: IsoDate }) {
  const { locale, t } = useLocale();
  const [reason, setReason] = useState<AruddReasonCode>("0");
  const [chosen, setChosen] = useState<RecoveryRoute>("vrp");
  const [spent, setSpent] = useState("0.00");
  const [answer, setAnswer] = useState<BankAnswer>("settles");
  const [result, setResult] = useState<RecoveryResult | null>(null);

  const routes = recoveryRoutes(reason);
  const route = routes.includes(chosen) ? chosen : "pay-by-bank";
  const spentPence = parsePounds(spent.trim());
  const terms = consentOn(today);
  /** A result belongs to the choices it was made with. */
  const pick =
    <A,>(set: (value: A) => void) =>
    (value: A) => {
      set(value);
      setResult(null);
    };

  return (
    <div className="grid items-start gap-10 lg:grid-cols-[1.35fr_1fr] lg:gap-16">
      <div className="space-y-6">
        <SelectField
          label={t("recovery.reason")}
          value={reason}
          options={REASONS.map((code) => {
            const { description } = ARUDD_REASONS[code];
            return { value: code, label: `${code}: ${(locale === "cy-GB" && WELSH_TERMS[description]) || description}` };
          })}
          onPick={pick(setReason)}
        />
        {routes.length > 0 ? (
          <>
            <Choices
              legend={t("recovery.route")}
              value={route}
              options={routes.map((value) => ({ value, label: t(`recovery.route.${value}`) }))}
              onPick={pick(setChosen)}
              className="grid gap-2 sm:grid-cols-2"
            />
            {routes.length === 1 ? (
              <p className="text-ink-2">{t("recovery.payerOnly")}</p>
            ) : null}
            {route === "vrp" ? (
              <Field
                label={t("recovery.spent")}
                hint={t("recovery.consent", { payment: poundsText(terms.maxPaymentPence), month: poundsText(terms.periodicLimits[0]!.limitPence) })}
                error={Result.isFailure(spentPence) ? t(`error.${spentPence.failure.code}`) : undefined}
                inputMode="decimal"
                maxLength={10}
                value={spent}
                onChange={(event) => pick(setSpent)(event.currentTarget.value)}
              />
            ) : null}
            <Choices
              legend={t("recovery.answer")}
              value={answer}
              options={ANSWERS.map((value) => ({ value, label: t(`recovery.answer.${value}`) }))}
              onPick={pick(setAnswer)}
              className="grid gap-2 sm:grid-cols-3"
            />
            <button
              type="button"
              className="action"
              onClick={() => {
                if (Result.isSuccess(spentPence)) setResult(attemptRecovery({ today, reason, route, spentPence: spentPence.success, answer }));
              }}
            >
              {t("recovery.pay", { amount: poundsText(UNPAID_PENCE) })}
            </button>
          </>
        ) : null}
      </div>
      <div className="rounded-2xl bg-raised p-5 sm:p-6">
        {routes.length === 0 ? (
          <Verdict tone="wait" title={t("recovery.none")}>{t("recovery.none.body")}</Verdict>
        ) : (
          <Outcome result={result} />
        )}
        <p className="mt-6 border-t border-line pt-4 text-sm text-ink-2">{t("recovery.demo")}</p>
      </div>
    </div>
  );
}

function refusalText(refusal: VrpRefusal, t: Translate): string {
  if (refusal.rule === "over-payment-limit") return t("recovery.refusal.over-payment-limit", { limit: poundsText(refusal.limitPence) });
  if (refusal.rule === "over-period-limit") {
    return t("recovery.refusal.over-period-limit", { spent: poundsText(refusal.spentPence), limit: poundsText(refusal.limitPence) });
  }
  return t("recovery.refusal.other");
}

const TONE = { settled: "good", rejected: "bad", pending: "wait" } as const;

function Outcome({ result }: { readonly result: RecoveryResult | null }) {
  const { t } = useLocale();
  if (result === null) return <p className="text-ink-2">{t("recovery.idle")}</p>;
  if (result.status === "not-offered") return <Verdict tone="wait" title={t("recovery.none")}>{t("recovery.none.body")}</Verdict>;
  if (result.status === "refused") {
    return (
      <Verdict tone="bad" title={t("recovery.refused")}>
        <ul className="space-y-1">
          {result.refusals.map((refusal) => (
            <li key={refusal.rule}>{refusalText(refusal, t)}</li>
          ))}
        </ul>
      </Verdict>
    );
  }
  return <Verdict tone={TONE[result.status]} title={t(`recovery.${result.status}`)}>{t(`recovery.${result.status}.body`)}</Verdict>;
}
