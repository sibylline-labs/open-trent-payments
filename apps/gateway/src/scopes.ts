/** What a customer, finance staff or a finance system signs with Mandate, shared by those who sign it and those who check it. */
import * as Schema from "effect/Schema";
import { type MandateRegistry, printScope } from "@sibylline-labs/mandate";
import { MAX_RECORD_PENCE } from "@open-trent-payments/payments-core";
import { ServiceUserNumber } from "../../bacs-ingest/src/contract.ts";

/** A mandate cannot name a reference that holds a space or `&`, though Bacs allows both. */
export const SignableReference = Schema.String.check(Schema.isPattern(/^[A-Z0-9][A-Z0-9./-]{4,16}[A-Z0-9]$/));

/** Whole pence, at least one and at most what one Bacs record may carry. */
export const CollectablePence = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_RECORD_PENCE }));

const serviceUser = { type: "enum", required: true, values: ServiceUserNumber.literals } as const;
const common = { role_eligible: false, enforcement_locus: "server", move_grace: null, internal: false, defaults: {} } as const;

export const PAYMENT_MANDATES: MandateRegistry = {
  "utility:dd_collect": {
    ...common,
    params: {
      max_pence: { type: "int", required: true, min: 1, max: MAX_RECORD_PENCE },
      reference: { type: "enum", required: true },
      service_user_number: serviceUser,
    },
    template: "Collect up to {max_pence} pence in total for Direct Debit reference {reference}, paid to service user {service_user_number}",
  },
  "utility:dd_reconcile": {
    ...common,
    params: { service_user_number: serviceUser },
    template: "Read the books of service user {service_user_number}",
  },
  "utility:dd_record": {
    ...common,
    params: { service_user_number: serviceUser },
    template: "Record collection files and bank statements in the books of service user {service_user_number}",
  },
  "utility:dd_allocate": {
    ...common,
    params: { service_user_number: serviceUser },
    template: "Set unexplained cash against customers' debts in the books of service user {service_user_number}",
  },
};

/** The scope to sign so that up to `maxPence` in total may be collected for one customer's reference. */
export const collectScope = (serviceUserNumber: string, reference: string, maxPence: number): string =>
  printScope({
    domain: "utility",
    action: "dd_collect",
    params: [
      ["max_pence", String(maxPence)],
      ["reference", reference],
      ["service_user_number", serviceUserNumber],
    ],
  });

const financeScope = (action: string) => (serviceUserNumber: string): string =>
  printScope({ domain: "utility", action, params: [["service_user_number", serviceUserNumber]] });

/** The scope to sign so that one brand's books may be read. */
export const reconcileScope = financeScope("dd_reconcile");
/** For the system that reports one brand's collection files and bank statements. */
export const recordScope = financeScope("dd_record");
/** For finance staff who set one brand's unexplained cash against debts. */
export const allocateScope = financeScope("dd_allocate");
