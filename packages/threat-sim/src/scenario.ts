/** What a scenario is, and how one is judged. */
import type { StartStack } from "./world.ts";

/** Tools a scenario needs from the machine it runs on. */
export interface Host {
  readonly start: StartStack;
  /** The ids of the repository's own source rules that `source` breaks when saved at `path`. */
  readonly lintSource: (path: string, source: string) => Promise<ReadonlyArray<string>>;
  /** Every file Pragma reads, by repository path. */
  readonly pragmaFiles: () => Promise<Readonly<Record<string, string>>>;
}

export interface Finding {
  /** What was tried. */
  readonly name: string;
  readonly expected: string;
  readonly actual: string;
}
export const holds = ({ expected, actual }: Finding): boolean => expected === actual;

/** Records what each step did against what it should have done. */
export interface Recorder {
  /** Something honest that must still work: without it, a gateway that refuses everything would pass. */
  readonly control: (name: string, expected: string, actual: string) => void;
  readonly attack: (name: string, expected: string, actual: string) => void;
}

export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly run: (host: Host, record: Recorder) => Promise<void>;
}

export interface ScenarioResult {
  readonly id: string;
  readonly title: string;
  readonly controls: ReadonlyArray<Finding>;
  readonly attacks: ReadonlyArray<Finding>;
}

export async function runScenario({ id, title, run }: Scenario, host: Host): Promise<ScenarioResult> {
  const controls: Array<Finding> = [];
  const attacks: Array<Finding> = [];
  await run(host, {
    control: (name, expected, actual) => controls.push({ name, expected, actual }),
    attack: (name, expected, actual) => attacks.push({ name, expected, actual }),
  });
  return { id, title, controls, attacks };
}

/** A scenario passes when every control and attack went as expected, and it had at least one of each. */
export const passed = ({ controls, attacks }: ScenarioResult): boolean =>
  controls.length > 0 && attacks.length > 0 && controls.every(holds) && attacks.every(holds);
