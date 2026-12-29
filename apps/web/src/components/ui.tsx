import { type ComponentProps, type ReactNode, useId } from "react";

interface FieldProps extends ComponentProps<"input"> {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly error?: string | undefined;
}

export function Field({ label, hint, error, ...input }: FieldProps) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block font-medium">
        {label}
      </label>
      <input id={id} className="control" aria-invalid={error ? true : undefined} aria-describedby={note ? `${id}-note` : undefined} {...input} />
      {note ? (
        <p id={`${id}-note`} className={`mt-1.5 text-sm ${error ? "font-medium text-danger" : "text-ink-2"}`}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

interface Option<V extends string> {
  readonly value: V;
  readonly label: ReactNode;
}

interface SelectFieldProps<V extends string> {
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>;
  readonly value: V;
  readonly onPick: (value: V) => void;
}

export function SelectField<V extends string>({ label, options, value, onPick }: SelectFieldProps<V>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block font-medium">
        {label}
      </label>
      <select id={id} className="control" value={value} onChange={(event) => onPick(event.currentTarget.value as V)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

interface ChoicesProps<V extends string> {
  readonly legend: string;
  readonly options: ReadonlyArray<Option<V>>;
  readonly value: V;
  readonly onPick: (value: V) => void;
  readonly className?: string;
}

/** One choice from a few, as native radio buttons. */
export function Choices<V extends string>({ legend, options, value, onPick, className = "grid gap-2" }: ChoicesProps<V>) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 font-medium">{legend}</legend>
      <div className={className}>
        {options.map((option) => (
          <label key={option.value} className="choice">
            <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onPick(option.value)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export type Tone = "good" | "bad" | "wait";
const MARKS: Readonly<Record<Tone, string>> = { good: "M6 12.5l4 4 8-9", bad: "M7 7l10 10M17 7L7 17", wait: "M12 6.5v6l4 2.5" };
const TONES: Readonly<Record<Tone, string>> = { good: "text-accent", bad: "text-danger", wait: "text-ink" };

/** The answer to a check: a mark, a headline and the reason, so that colour is never the only sign. */
export function Verdict({ tone, title, children }: { readonly tone: Tone; readonly title: string; readonly children?: ReactNode }) {
  return (
    <div role="status" className="flex gap-4">
      <svg aria-hidden="true" viewBox="0 0 24 24" className={`mt-0.5 size-8 shrink-0 ${TONES[tone]}`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10.5" strokeWidth="1.5" />
        <path d={MARKS[tone]} />
      </svg>
      <div className="min-w-0">
        <p className={`text-xl font-semibold ${TONES[tone]}`}>{title}</p>
        <div className="mt-1 space-y-2 text-ink-2">{children}</div>
      </div>
    </div>
  );
}

export function Heading({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="max-w-3xl">
      <h2 className="font-display text-title font-medium">{title}</h2>
      <p className="mt-4 text-lead text-ink-2">{children}</p>
    </div>
  );
}

/** The top of a page whose whole subject is one tool. */
export function PageTitle({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="mb-12 max-w-4xl">
      <h1 className="font-display text-hero font-medium">{title}</h1>
      <p className="mt-6 max-w-2xl text-lead text-ink-2">{children}</p>
    </div>
  );
}
