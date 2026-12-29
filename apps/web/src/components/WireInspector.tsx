import { Result } from "effect";
import {
  type BacsErrorCode,
  formatGbp,
  fromBacsDate,
  pence,
} from "@open-trent-payments/payments-core";
import { useId, useState } from "react";
import { changedLines, fieldsOf, linesOf, SAMPLES, tamper, type WireField, type WireSample, type WireSummary } from "../domain/wire.ts";
import { dateText, poundsText } from "../format.ts";
import { type Locale, type MessageKey, Term, type Translate, useLocale } from "../i18n/index.tsx";
import { SelectField, Verdict } from "./ui.tsx";

const MAX_TEXT = 20_000;

export function WireInspector() {
  const { locale, t } = useLocale();
  const [chosen, setId] = useState<WireSample["id"] | null>(null);
  // Severn Trent's file in English, Hafren Dyfrdwy's in Welsh, until the reader picks one.
  const id = chosen ?? (locale === "cy-GB" ? "collection-cy" : "collection");
  const sample = SAMPLES.find((candidate) => candidate.id === id)!;
  const [edit, setEdit] = useState<{ readonly id: WireSample["id"]; readonly text: string } | null>(null);
  const text = edit?.id === id ? edit.text : sample.text;
  const setText = (next: string) => setEdit({ id, text: next });
  const [line, setLine] = useState(4);
  const read = sample.read(text);
  const isChanged = text !== sample.text;
  const badLine = Result.isFailure(read) && sample.isFixedWidth ? read.failure.position : undefined;

  const show = (next: string) => {
    setText(next);
    const [first] = changedLines(sample.text, next);
    if (first !== undefined) setLine(first);
  };

  return (
    <div className="space-y-12">
      <div className="grid items-start gap-10 lg:grid-cols-[1fr_1.35fr] lg:gap-14">
        <div className="space-y-6">
          <SelectField
            label={t("wire.sample")}
            value={id}
            options={SAMPLES.map((option) => ({ value: option.id, label: t(`wire.sample.${option.id}`) }))}
            onPick={(next) => {
              setId(next);
              setEdit(null);
              setLine(4);
            }}
          />
          <fieldset>
            <legend className="mb-1.5 font-medium">{t("wire.tamper")}</legend>
            <div className="flex flex-wrap gap-2">
              {sample.tampers.map((change) => (
                <button key={change.id} type="button" className="quiet" onClick={() => show(tamper(sample.text, change))}>
                  {t(`wire.tamper.${change.id}`)}
                </button>
              ))}
              {isChanged ? (
                <button type="button" className="action min-h-11" onClick={() => setEdit(null)}>
                  {t("wire.reset")}
                </button>
              ) : null}
            </div>
          </fieldset>
        </div>
        <div className="rounded-2xl bg-raised p-5 sm:p-6">
          <Answer read={read} isChanged={isChanged} isFixedWidth={sample.isFixedWidth} />
        </div>
      </div>
      {sample.isFixedWidth ? (
        <Lines text={text} changed={changedLines(sample.text, text)} badLine={badLine} chosen={line} onChoose={setLine} />
      ) : null}
      <Editor text={text} isOpen={!sample.isFixedWidth} onEdit={setText} />
      {Result.isSuccess(read) ? (
        <Items summary={read.success} />
      ) : null}
    </div>
  );
}

function Answer({ read, isChanged, isFixedWidth }: { readonly read: ReturnType<WireSample["read"]>; readonly isChanged: boolean; readonly isFixedWidth: boolean }) {
  const { t } = useLocale();
  if (Result.isSuccess(read)) {
    return (
      <Verdict tone={isChanged ? "wait" : "good"} title={t(isChanged ? "wire.accepted.changed" : "wire.accepted")}>
        {isChanged ? t("wire.accepted.changed.body") : null}
      </Verdict>
    );
  }
  const { code, position } = read.failure;
  return (
    <Verdict tone="bad" title={t("wire.refused")}>
      <p>
        {position === undefined ? "" : `${t(isFixedWidth ? "wire.refused.line" : "wire.refused.item", { line: position })}: `}
        {t(`error.${code as BacsErrorCode}`)}
      </p>
      <p className="font-mono text-sm">{code}</p>
    </Verdict>
  );
}

interface LinesProps {
  readonly text: string;
  readonly changed: ReadonlySet<number>;
  readonly badLine: number | undefined;
  readonly chosen: number;
  readonly onChoose: (line: number) => void;
}

function Lines({ text, changed, badLine, chosen, onChoose }: LinesProps) {
  const { t } = useLocale();
  const lines = linesOf(text);
  const current = Math.min(chosen, lines.length - 1);
  return (
    <div className="space-y-8">
      <div>
        <h2 className="mb-2 text-xl font-semibold">{t("wire.lines")}</h2>
        <ol className="overflow-x-auto rounded-2xl bg-sunken p-2 font-mono text-sm" tabIndex={0} aria-label={t("wire.lines")}>
          {lines.map((line, index) => (
            <li key={index} className="min-w-max">
              <button
                type="button"
                aria-pressed={index === current}
                onClick={() => onChoose(index)}
                className={`flex min-h-7 w-full items-center gap-4 whitespace-pre rounded-md px-3 text-left hover:bg-raised aria-pressed:bg-accent aria-pressed:text-[#0a0a0a] ${
                  index + 1 === badLine ? "text-danger" : ""
                }`}
              >
                <span className="w-6 shrink-0 text-right opacity-80">{index + 1}</span>
                <span className={changed.has(index) ? "underline decoration-2 underline-offset-4" : ""}>{line}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <Fields key={current} line={lines[current] ?? ""} number={current + 1} />
    </div>
  );
}

function Fields({ line, number }: { readonly line: string; readonly number: number }) {
  const { locale, t } = useLocale();
  const fields = fieldsOf(line);
  // The amount is what people look for first on a record.
  const [chosen, setChosen] = useState(() => Math.max(fields.findIndex(({ name }) => name === "amount" || name === "debitTotal"), 0));
  const field = fields[Math.min(chosen, fields.length - 1)];
  if (field === undefined) return null;
  const raw = line.slice(field.from - 1, field.to);
  const meaning = meaningOf(field, raw, locale, t);
  return (
    <div>
      <h2 className="text-xl font-semibold">{t("wire.fields", { line: number })}</h2>
      <p className="mb-3 text-ink-2">{t("wire.length", { count: line.length })}</p>
      <div className="flex flex-wrap gap-y-2 font-mono">
        {fields.map((option, index) => (
          <button
            key={option.from}
            type="button"
            aria-pressed={index === chosen}
            aria-label={t(`field.${option.name}`)}
            onClick={() => setChosen(index)}
            className="min-h-11 min-w-6 max-w-full break-all border-l border-field bg-raised px-1.5 text-left text-lg hover:bg-sunken aria-pressed:bg-accent aria-pressed:text-[#0a0a0a]"
          >
            {line.slice(option.from - 1, option.to).replaceAll(" ", "·")}
          </button>
        ))}
      </div>
      <dl className="mt-5 grid gap-x-10 gap-y-1 sm:grid-cols-[auto_1fr]" aria-live="polite">
        <dt className="text-xl font-semibold">{t(`field.${field.name}`)}</dt>
        <dd className="self-end font-mono text-lg">{raw.trim() === "" ? t("wire.blank") : raw.trim()}</dd>
        <dt className="text-ink-2">
          {field.from === field.to ? t("wire.position.one", { from: field.from }) : t("wire.position", { from: field.from, to: field.to })}
        </dt>
        <dd className="text-ink-2">{meaning}</dd>
      </dl>
    </div>
  );
}

const CODES: ReadonlySet<string> = new Set(["01", "17", "18", "19", "99", "0N", "0C", "0S"]);

/** What a field's characters say, for the fields that are written in code. */
function meaningOf({ name }: WireField, raw: string, locale: Locale, t: Translate): string {
  if (name === "code") return CODES.has(raw) ? t(`code.${raw}` as MessageKey) : "";
  if ((name === "amount" || name === "debitTotal" || name === "creditTotal") && /^\d+$/.test(raw)) return formatGbp(pence(Number(raw)));
  if (name === "created" || name === "expires" || name === "processing") {
    return Result.match(fromBacsDate(raw), { onFailure: () => "", onSuccess: (date) => dateText(date, locale) });
  }
  return "";
}

function Editor({ text, isOpen, onEdit }: { readonly text: string; readonly isOpen: boolean; readonly onEdit: (text: string) => void }) {
  const { t } = useLocale();
  const id = useId();
  return (
    <details open={isOpen}>
      <summary className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">{t("wire.edit")}</summary>
      <label htmlFor={id} className="mb-1.5 mt-3 block font-medium">
        {t("wire.text")}
      </label>
      <textarea
        id={id}
        className="control h-80 whitespace-pre font-mono text-sm"
        wrap="off"
        spellCheck={false}
        maxLength={MAX_TEXT}
        value={text}
        onChange={(event) => onEdit(event.currentTarget.value)}
      />
    </details>
  );
}

function Items({ summary: { items, totalPence } }: { readonly summary: WireSummary }) {
  const { t } = useLocale();
  const hasMeaning = items.some(({ meaning }) => meaning !== null);
  const hasAmount = items.some(({ amountPence }) => amountPence !== null);
  const head = "py-2 pr-6 font-medium";
  return (
    <div>
      <h2 className="text-xl font-semibold">{t("wire.items")}</h2>
      <div className="mt-3 overflow-x-auto" tabIndex={0} role="region" aria-label={t("wire.items")}>
        <table className="w-full text-left">
          <thead className="border-b border-field text-sm text-ink-2">
            <tr>
              <th scope="col" className={head}>{t("wire.item.reference")}</th>
              <th scope="col" className={head}>{t("wire.item.code")}</th>
              <th scope="col" className={head}>{t("wire.item.meaning")}</th>
              {hasMeaning ? (
                <th scope="col" className={head}>{t("wire.item.effect")}</th>
              ) : null}
              {hasAmount ? (
                <th scope="col" className="py-2 text-right font-medium">{t("wire.item.amount")}</th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {items.map(({ reference, code, meaning, effect, amountPence }) => (
              <tr key={reference} className="border-b border-line align-top">
                <td className="py-3 pr-6 font-mono">{reference}</td>
                <td className="py-3 pr-6 font-mono">{code}</td>
                <td className="py-3 pr-6">
                  {meaning === null ? (
                    t(`code.${code}` as MessageKey)
                  ) : (
                    <Term>{meaning}</Term>
                  )}
                </td>
                {effect === null ? null : (
                  <td className="py-3 pr-6">{t(`effect.${effect}`)}</td>
                )}
                {amountPence === null ? null : (
                  <td className="py-3 text-right font-semibold">{poundsText(amountPence)}</td>
                )}
              </tr>
            ))}
          </tbody>
          {totalPence === null ? null : (
            <tfoot>
              <tr>
                <th scope="row" colSpan={hasMeaning ? 4 : 3} className="py-3 pr-6">
                  {t("wire.item.total")}
                </th>
                <td className="py-3 text-right text-lg font-bold">{poundsText(totalPence)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
