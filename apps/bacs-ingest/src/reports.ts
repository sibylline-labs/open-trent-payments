/** Turns what the `payments-core` report parsers read into advices. */
import {
  type BacsError,
  type BacsErrorCode,
  checkReportKind,
  parseAddacsReport,
  parseAruddReport,
  parseAuddisReport,
  parseDdicaReport,
} from "@open-trent-payments/payments-core";
import { Result } from "effect";
import type { ReportType } from "./contract.ts";

export interface RawBacsReport {
  readonly fileName: string;
  readonly reportType: ReportType;
  readonly xml: string;
}

/** An advice before verification: any field may still be missing or wrong. */
export interface Advice {
  readonly identity: ReadonlyArray<string | number | undefined>;
  readonly fields: Readonly<Record<string, unknown>>;
}

export type RefusalReason = BacsErrorCode | "invalid_advice";
export type ReadReport =
  | { readonly ok: true; readonly advices: ReadonlyArray<Advice> }
  | { readonly ok: false; readonly reason: RefusalReason };

type Read = Result.Result<ReadonlyArray<Advice>, BacsError>;

// Advices are built field by field: the parsers also return payer names and bank details, which stay here.
function readArudd(xml: string): Read {
  return Result.map(parseAruddReport(xml), ({ serviceUserNumber, processingDay, adviceNumber, returns }) =>
    returns.map((item) => {
      const fields = {
        sun: serviceUserNumber,
        effectiveOn: processingDay,
        reference: item.reference,
        reasonCode: item.reasonCode,
        transactionCode: item.transactionCode,
        collectedOn: item.originalProcessingDay,
        amountPence: item.amountPence,
      };
      const { effectiveOn, reference, transactionCode, collectedOn, reasonCode, amountPence } = fields;
      const identity = [adviceNumber, effectiveOn, reference, transactionCode, collectedOn, reasonCode, amountPence];
      return { identity, fields };
    }),
  );
}

function messagingAdvice(
  advice: Result.Result.Success<ReturnType<typeof parseAddacsReport>>[number] | AuddisParsed,
): Advice {
  const fields = {
    sun: advice.serviceUserNumber,
    effectiveOn: advice.effectiveDate,
    reference: advice.reference,
    reasonCode: advice.reasonCode,
    ...("returnedCode" in advice ? { instructionCode: advice.returnedCode } : {}),
  };
  return {
    identity: [advice.otherAttributes["aosn"], fields.effectiveOn, fields.reference, fields.reasonCode],
    fields,
  };
}
type AuddisParsed = Result.Result.Success<ReturnType<typeof parseAuddisReport>>[number];

/** `SeqNo` opens with the advice date, as `YYYYMMDD`. */
function sequenceDate(sequence: string): string | undefined {
  return /^\d{8}/.exec(sequence)?.[0].replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

function readDdica(xml: string): Read {
  return Result.map(parseDdicaReport(xml), ({ claims }) =>
    claims.flatMap((claim) =>
      claim.collections.map(({ collectedOn, amountPence }) => ({
        identity: [claim.sequenceNumber, claim.payingBankReference, collectedOn, amountPence],
        fields: {
          sun: claim.serviceUserNumber,
          effectiveOn: sequenceDate(claim.sequenceNumber),
          reference: claim.reference,
          reasonCode: claim.reasonCode,
          collectedOn,
          amountPence,
        },
      })),
    ),
  );
}

const READERS: Readonly<Record<ReportType, (xml: string) => Read>> = {
  ADDACS: (xml) => Result.map(parseAddacsReport(xml), (advices) => advices.map(messagingAdvice)),
  ARUDD: readArudd,
  AUDDIS: (xml) => Result.map(parseAuddisReport(xml), (advices) => advices.map(messagingAdvice)),
  DDICA: readDdica,
};

/** A report is read whole or refused whole, so a damaged file never loses part of its returns quietly. */
export function readReport({ reportType, xml }: RawBacsReport): ReadReport {
  const read = Result.flatMap(checkReportKind(xml, reportType), () => READERS[reportType](xml));
  return Result.isSuccess(read) ? { ok: true, advices: read.success } : { ok: false, reason: read.failure.code };
}
