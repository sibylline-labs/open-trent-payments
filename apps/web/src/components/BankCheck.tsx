import { useState } from "react";
import { type BankCheck as Check, checkBankDetails, EXAMPLES } from "../domain/bank-check.ts";
import { useLocale } from "../i18n/index.tsx";
import { Field, Verdict } from "./ui.tsx";

export function BankCheck() {
  const { t } = useLocale();
  const [details, setDetails] = useState<{ readonly sortCode: string; readonly accountNumber: string }>(EXAMPLES.valid);
  return (
    <div className="rounded-2xl bg-raised p-5 shadow-[0_1px_0_var(--color-line),0_18px_40px_-24px_rgb(10_10_10/0.35)] sm:p-8">
      <h2 className="text-xl font-semibold">{t("bank.form")}</h2>
      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        <Field
          label={t("bank.sortCode")}
          hint={t("bank.sortCodeHint")}
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          value={details.sortCode}
          onChange={(event) => setDetails({ ...details, sortCode: event.currentTarget.value })}
        />
        <Field
          label={t("bank.account")}
          hint={t("bank.accountHint")}
          inputMode="numeric"
          autoComplete="off"
          maxLength={10}
          value={details.accountNumber}
          onChange={(event) => setDetails({ ...details, accountNumber: event.currentTarget.value })}
        />
      </div>
      <div className="mt-6 min-h-32 border-t border-line pt-6">
        <Answer check={checkBankDetails(details.sortCode, details.accountNumber)} />
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" className="quiet" onClick={() => setDetails(EXAMPLES.valid)}>
          {t("bank.tryValid")}
        </button>
        <button type="button" className="quiet" onClick={() => setDetails(EXAMPLES.invalid)}>
          {t("bank.tryInvalid")}
        </button>
      </div>
    </div>
  );
}

function Answer({ check }: { readonly check: Check }) {
  const { t } = useLocale();
  switch (check) {
    case "valid":
      return <Verdict tone="good" title={t("bank.valid")}>{t("bank.valid.body")}</Verdict>;
    case "invalid":
      return <Verdict tone="bad" title={t("bank.invalid")}>{t("bank.invalid.body")}</Verdict>;
    case "sort-code-not-in-table":
      return <Verdict tone="wait" title={t("bank.unknown")}>{t("bank.unknown.body")}</Verdict>;
    case "foreign-currency-account":
      return <Verdict tone="bad" title={t("bank.foreign")}>{t("bank.foreign.body")}</Verdict>;
    default:
      return <Verdict tone="wait" title={t("bank.incomplete")}>{t(`error.${check}`)}</Verdict>;
  }
}
