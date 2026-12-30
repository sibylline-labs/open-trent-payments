import { booksSnoop } from "./books-snoop.ts";
import { boundaryErosion } from "./boundary-erosion.ts";
import { capEscape } from "./cap-escape.ts";
import { duplicateDrain } from "./duplicate-drain.ts";
import { falseCredit } from "./false-credit.ts";
import { fileTamper } from "./file-tamper.ts";
import { floatSalami } from "./float-salami.ts";
import { forgedMandate } from "./forged-mandate.ts";
import type { Scenario } from "./scenario.ts";
import { tokenlessMandate } from "./tokenless-mandate.ts";

export * from "./replies.ts";
export * from "./scenario.ts";
export * from "./signer.ts";
export * from "./world.ts";

export const SCENARIOS: ReadonlyArray<Scenario> = [
  forgedMandate,
  tokenlessMandate,
  capEscape,
  booksSnoop,
  falseCredit,
  fileTamper,
  duplicateDrain,
  floatSalami,
  boundaryErosion,
];
