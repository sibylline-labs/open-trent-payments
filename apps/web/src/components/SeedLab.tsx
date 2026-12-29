import { type FormEvent, useEffect, useRef, useState } from "react";
import { type LabProgress, MAX_SEEDS, PROOFS, runLab } from "../domain/lab.ts";
import { countText } from "../format.ts";
import { Term, useLocale } from "../i18n/index.tsx";
import { Choices, Field, Verdict } from "./ui.tsx";

const MAX_FIRST_SEED = 1_000_000;

interface Run extends LabProgress {
  readonly seeds: number;
  readonly isBroken: boolean;
  readonly isStopped: boolean;
}

function readCount(typed: string, max: number): number | null {
  const value = /^\d{1,7}$/.test(typed.trim()) ? Number(typed) : 0;
  return value >= 1 && value <= max ? value : null;
}

export function SeedLab() {
  const { t } = useLocale();
  const [proof, setProof] = useState(PROOFS[0]!);
  const [isBroken, setBroken] = useState(false);
  const [mutant, setMutant] = useState(proof.mutants[0]!.name);
  const [firstSeed, setFirstSeed] = useState("1");
  const [seeds, setSeeds] = useState("1000");
  const [run, setRun] = useState<Run | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const first = readCount(firstSeed, MAX_FIRST_SEED);
  const count = readCount(seeds, MAX_SEEDS);
  const isInvalid = first === null || count === null;
  const isRunning = run !== null && !run.isDone && !run.isStopped;

  function clear() {
    clearTimeout(timer.current);
    setRun(null);
  }

  function start(event: FormEvent) {
    event.preventDefault();
    if (first === null || count === null) return;
    clearTimeout(timer.current);
    const lab = runLab({ proof: proof.name, mutant: isBroken ? mutant : null, firstSeed: first, seeds: count });
    const advance = () => {
      const { value, done } = lab.next();
      if (done) return;
      setRun({ ...value, seeds: count, isBroken, isStopped: false });
      if (!value.isDone) timer.current = setTimeout(advance);
    };
    advance();
  }

  function stop() {
    clearTimeout(timer.current);
    setRun((current) => current && { ...current, isStopped: true });
  }

  return (
    <div className="grid items-start gap-10 lg:grid-cols-[1fr_1.1fr] lg:gap-14">
      <form onSubmit={start} className="space-y-7">
        <Choices
          legend={t("lab.proof")}
          options={PROOFS.map(({ name, holds }) => ({
            value: name,
            label: <Term>{holds}</Term>,
          }))}
          value={proof.name}
          onPick={(name) => {
            clear();
            const next = PROOFS.find((candidate) => candidate.name === name)!;
            setProof(next);
            setMutant(next.mutants[0]!.name);
          }}
        />
        <div className="space-y-4">
          <label className="choice">
            <input
              type="checkbox"
              role="switch"
              checked={isBroken}
              onChange={(event) => {
                clear();
                setBroken(event.currentTarget.checked);
              }}
            />
            <span className="font-semibold">{t("lab.break")}</span>
          </label>
          {isBroken ? (
            <Choices
              legend={t("lab.mistake")}
              options={proof.mutants.map(({ name, breaks }) => ({
                value: name,
                label: <Term>{breaks}</Term>,
              }))}
              value={mutant}
              onPick={(name) => {
                clear();
                setMutant(name);
              }}
            />
          ) : null}
        </div>
        <div className="grid grid-cols-2 items-end gap-4">
          <Field label={t("lab.firstSeed")} inputMode="numeric" maxLength={7} value={firstSeed} aria-invalid={first === null || undefined} onChange={(event) => setFirstSeed(event.currentTarget.value)} />
          <Field label={t("lab.seeds")} inputMode="numeric" maxLength={4} value={seeds} aria-invalid={count === null || undefined} onChange={(event) => setSeeds(event.currentTarget.value)} />
        </div>
        {isInvalid ? (
          <p role="alert" className="font-medium text-danger">
            {t("lab.invalid", { max: MAX_SEEDS })}
          </p>
        ) : null}
        {isRunning ? (
          <button type="button" onClick={stop} className="quiet min-h-12 px-8">
            {t("lab.stop")}
          </button>
        ) : (
          <button type="submit" className="action px-8">
            {t("lab.run")}
          </button>
        )}
      </form>
      <Outcome run={run} isRunning={isRunning} />
    </div>
  );
}

function Outcome({ run, isRunning }: { readonly run: Run | null; readonly isRunning: boolean }) {
  const { t } = useLocale();
  if (run === null) return <p className="rounded-2xl bg-raised p-6 text-ink-2">{t("lab.idle")}</p>;
  const { seedsRun, seeds, durationMs, failure, isBroken, isStopped } = run;
  const time = <p className="font-mono text-sm">{t("lab.time", { ms: Math.round(durationMs) })}</p>;
  const settled = () => {
    if (failure) return <Verdict tone="bad" title={t("lab.failed", { seed: failure.seed })}>{time}</Verdict>;
    if (isStopped) return <Verdict tone="wait" title={t("lab.stopped", { count: countText(seedsRun) })}>{time}</Verdict>;
    return (
      <Verdict tone={isBroken ? "wait" : "good"} title={t(isBroken ? "lab.passedBroken" : "lab.passed", { count: countText(seedsRun) })}>
        {time}
      </Verdict>
    );
  };
  return (
    <div className="space-y-6 rounded-2xl bg-raised p-5 sm:p-6">
      <progress className="sr-only" value={seedsRun} max={seeds} aria-label={t("lab.seeds")} />
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className={`h-full ${failure ? "bg-danger" : "bg-accent"}`}
          style={{ width: failure ? "100%" : `${Math.floor((seedsRun * 100) / seeds)}%` }}
        />
      </div>
      {/* Announced when a run settles, not at every chunk. */}
      {isRunning ? (
        <p className="text-xl font-semibold">{t("lab.running", { done: seedsRun, total: seeds })}</p>
      ) : (
        settled()
      )}
      {failure ? (
        <Counterexample failure={failure} />
      ) : null}
    </div>
  );
}

function Counterexample({ failure }: { readonly failure: NonNullable<LabProgress["failure"]> }) {
  const { t } = useLocale();
  const start = failure.trace[0]?.atMs ?? 0;
  return (
    <div className="space-y-6 border-t border-line pt-6">
      <div>
        <p lang="en-GB" className="text-lg font-semibold">
          {failure.detail}
        </p>
        <p className="mt-1 font-mono text-sm text-ink-2">{failure.invariantViolated}</p>
      </div>
      <div>
        <h2 className="font-semibold">{t("lab.steps")}</h2>
        <ol className="mt-2 space-y-1 font-mono text-sm">
          {failure.minimalSteps.map(({ step, actor, op, fault }) => (
            <li key={step}>
              {t("lab.step", { step, actor })}: {op}
              {fault ? `, ${fault}` : ""}
            </li>
          ))}
        </ol>
      </div>
      <details>
        <summary className="py-2.5 font-semibold">{t("lab.trace")}</summary>
        <ol className="mt-1 max-h-64 overflow-y-auto font-mono text-sm" tabIndex={0} aria-label={t("lab.trace")}>
          {failure.trace.map((event, index) => (
            <li key={index} className="grid grid-cols-[5.5rem_5.5rem_1fr] gap-2 border-b border-line py-1">
              <span>+{event.atMs - start} ms</span>
              <span>{event.kind}</span>
              <span>
                {event.op} {event.step}
              </span>
            </li>
          ))}
        </ol>
      </details>
      <p className="text-ink-2">{t("lab.repeat", { seed: failure.seed })}</p>
    </div>
  );
}
