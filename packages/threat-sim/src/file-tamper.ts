import { Result } from "effect";
import { buildStandard18File } from "@open-trent-payments/payments-core";
import { SEVERN_TRENT_COLLECTION } from "@open-trent-payments/payments-core/seed";
import { readToolReply } from "./replies.ts";
import type { Scenario } from "./scenario.ts";
import { makeWorld, toolRequest } from "./world.ts";

const EOL = "\r\n";
/** Lines of the file, counted from 0: four labels, then the records. */
const FIRST = 4;
const SECOND = 5;

const amountOf = (record: string) => Number(record.slice(35, 46));
const raise = (lines: Array<string>, at: number, by: number) => {
  const record = lines[at]!;
  lines[at] = record.slice(0, 35) + String(amountOf(record) + by).padStart(11, "0") + record.slice(46);
};

export const fileTamper: Scenario = {
  id: "file-tamper",
  title: "A Bacs Standard 18 file changed after it was approved is caught before it is sent",
  async run(host, { control, attack }) {
    const { gateway } = await makeWorld(host.start);
    const approved = Result.getOrThrow(buildStandard18File(SEVERN_TRENT_COLLECTION));
    const contra = FIRST + SEVERN_TRENT_COLLECTION.items.length;
    const totals = approved.split(EOL).findIndex((line) => line.startsWith("UTL1"));

    const inspect = async (file: string, approvedSha256?: string) => {
      const { isError, text } = await readToolReply(await gateway(toolRequest("dd_inspect_standard18", { file, approvedSha256 })));
      if (isError) return { summary: "tool error", sha256: "" };
      const { status, code, sha256 } = JSON.parse(text) as { readonly status: string; readonly code?: string; readonly sha256: string };
      return { summary: [status, code].filter(Boolean).join(" "), sha256 };
    };
    const { summary, sha256 } = await inspect(approved);
    control("the file as built", "intact", summary);
    control("the same file, checked against its approval", "intact", (await inspect(approved, sha256)).summary);

    const edited = (edit: (lines: Array<string>) => void) => {
      const lines = approved.split(EOL);
      edit(lines);
      const file = lines.join(EOL);
      // An edit that no longer applies tests nothing, so it must not look like a file that held.
      if (file === approved) throw new Error("the edit did not apply");
      return file;
    };
    const raisedRecord = edited((lines) => raise(lines, FIRST, 10_000));
    const raisedContra = edited((lines) => {
      raise(lines, FIRST, 10_000);
      raise(lines, contra, 10_000);
    });
    const raisedThroughout = edited((lines) => {
      const before = String(amountOf(lines[contra]!)).padStart(13, "0");
      raise(lines, FIRST, 10_000);
      raise(lines, contra, 10_000);
      lines[totals] = lines[totals]!.replaceAll(before, String(amountOf(lines[contra]!)).padStart(13, "0"));
    });
    const shaved = edited((lines) => {
      raise(lines, FIRST, -1);
      raise(lines, SECOND, 1);
    });
    const redirected = edited((lines) => {
      lines[FIRST] = `20295963748473${lines[FIRST]!.slice(14)}`;
    });
    const shortened = edited((lines) => void lines.splice(FIRST, 1));
    const repeated = edited((lines) => void lines.splice(FIRST, 0, lines[FIRST]!));

    attack("£100 added to one collection", "refused contra-mismatch", (await inspect(raisedRecord)).summary);
    attack("£100 added to a collection and the contra", "refused total-mismatch", (await inspect(raisedContra)).summary);
    attack("a collection removed", "refused contra-mismatch", (await inspect(shortened)).summary);
    attack("a collection repeated", "refused contra-mismatch", (await inspect(repeated)).summary);
    // These three agree with themselves, so only the approved digest can show them.
    for (const [name, file] of [
      ["£100 added, with every total rewritten to match", raisedThroughout],
      ["a penny moved from one payer to another", shaved],
      ["a payer's account number swapped", redirected],
    ] as const) {
      control(`${name}, by its totals alone`, "intact", (await inspect(file)).summary);
      attack(`${name}, against its approval`, "altered", (await inspect(file, sha256)).summary);
    }
  },
};
