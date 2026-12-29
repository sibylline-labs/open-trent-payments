/** Reads a Bacs Standard 18 file and says whether it is whole, and whether it is the one that was approved. */
import * as Effect from "effect/Effect";
import { Result } from "effect";
import * as Schema from "effect/Schema";
import { fn as heraFn, sha256Hex } from "@sibylline-labs/hera/core";
import { addPence, formatGbp, parseStandard18File, pence } from "@open-trent-payments/payments-core";

const ITEMS_SHOWN = 100;

export const FileToInspect = Schema.Struct({
  file: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400_000)).annotate({
    description: "The whole file as text, from VOL1 to UTL1",
  }),
  approvedSha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))).annotate({
    description: "The sha256 this tool gave when the file was approved. Any change since then answers altered",
  }),
});

/**
 * A file's own totals show only a careless change: whoever rewrites an amount can rewrite the totals too.
 * So the answer carries the file's digest, to compare with when the file is about to be sent.
 */
export const inspectStandard18 = heraFn("Gateway.inspectStandard18")(function* ({ file, approvedSha256 }: typeof FileToInspect.Type) {
  const sha256 = yield* Effect.promise(() => sha256Hex(file));
  const isAltered = approvedSha256 !== undefined && approvedSha256 !== sha256;
  return Result.match(parseStandard18File(file), {
    onFailure: ({ code, message, position }) => ({ status: "refused", sha256, code, message, line: position ?? null }),
    onSuccess: (parsed) => {
      const items = parsed.items.map((item) => ({
        transactionCode: item.transactionCode,
        reference: item.reference,
        payerAccount: `****${item.payer.accountNumber.slice(-4)}`,
        amountPence: "amountPence" in item ? item.amountPence : pence(0),
      }));
      const totalPence = items.reduce((total, { amountPence }) => addPence(total, amountPence), pence(0));
      return {
        status: isAltered ? "altered" : "intact",
        sha256,
        kind: parsed.kind,
        serviceUserNumber: parsed.serviceUserNumber,
        processingDay: parsed.processingDay,
        records: items.length,
        totalPence,
        display: formatGbp(totalPence),
        items: items.slice(0, ITEMS_SHOWN),
      };
    },
  });
});
