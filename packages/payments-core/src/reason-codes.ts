/**
 * What a returned reason means for the Direct Debit Instruction (DDI), following the
 * published service user guidance:
 * - `keep`: the instruction stands.
 * - `cancel`: stop collecting; a new instruction is needed.
 * - `amend`: stands, with the payer details the bank supplied.
 * - `suspend`: stop collecting until the payer or the submission error is dealt with.
 * - `reinstate`: a cancelled instruction is live again.
 * - `relodge`: never lodged; correct the submission and lodge it again.
 */
export type InstructionEffect = "keep" | "cancel" | "amend" | "suspend" | "reinstate" | "relodge";

export interface ReasonMeaning {
  readonly description: string;
  readonly instruction: InstructionEffect;
}

type ReasonTable = Readonly<Record<string, ReasonMeaning>>;

/** Changes a payer's bank makes to a live instruction. */
export const ADDACS_REASONS = {
  "0": { description: "Instruction cancelled - refer to payer", instruction: "cancel" },
  "1": { description: "Instruction cancelled by payer", instruction: "cancel" },
  "2": { description: "Payer deceased", instruction: "cancel" },
  "3": { description: "Account transferred to a new bank or building society", instruction: "amend" },
  B: { description: "Account closed", instruction: "cancel" },
  C: { description: "Account transferred to a different branch of bank or building society", instruction: "amend" },
  D: { description: "Advance notice disputed", instruction: "suspend" },
  E: { description: "Instruction amended", instruction: "amend" },
  R: { description: "Instruction reinstated", instruction: "reinstate" },
} as const satisfies ReasonTable;

/** Instructions sent for lodgement that could not be lodged. */
export const AUDDIS_REASONS = {
  "1": { description: "Instruction cancelled by payer", instruction: "cancel" },
  "2": { description: "Payer deceased", instruction: "cancel" },
  "3": { description: "Account transferred to a new bank or building society", instruction: "cancel" },
  "5": { description: "No account", instruction: "cancel" },
  "6": { description: "No instruction", instruction: "cancel" },
  "7": { description: "DDI amount not zero", instruction: "relodge" },
  B: { description: "Account closed", instruction: "cancel" },
  C: { description: "Account transferred to a different branch of bank or building society", instruction: "amend" },
  F: { description: "Invalid account type", instruction: "cancel" },
  G: { description: "Bank will not accept Direct Debits on account", instruction: "cancel" },
  H: { description: "Instruction has expired", instruction: "suspend" },
  I: { description: "Payer reference is not unique", instruction: "relodge" },
  K: { description: "Instruction cancelled by paying bank", instruction: "cancel" },
  L: { description: "Incorrect payer's account details", instruction: "relodge" },
  M: { description: "Transaction code / user status incompatible", instruction: "relodge" },
  N: { description: "Transaction disallowed at payer's branch", instruction: "cancel" },
  O: { description: "Invalid reference", instruction: "relodge" },
  P: { description: "Payer's name not present", instruction: "relodge" },
  Q: { description: "Service user's name blank", instruction: "relodge" },
} as const satisfies ReasonTable;

/** Collections returned unpaid. */
export const ARUDD_REASONS = {
  "0": { description: "Refer to payer", instruction: "keep" },
  "1": { description: "Instruction cancelled", instruction: "cancel" },
  "2": { description: "Payer deceased", instruction: "cancel" },
  "3": { description: "Account transferred", instruction: "cancel" },
  "4": { description: "Advance notice disputed", instruction: "suspend" },
  "5": { description: "No account", instruction: "cancel" },
  "6": { description: "No instruction", instruction: "cancel" },
  "7": { description: "Amount differs", instruction: "suspend" },
  "8": { description: "Amount not yet due", instruction: "suspend" },
  "9": { description: "Presentation overdue", instruction: "suspend" },
  A: { description: "Service user differs", instruction: "suspend" },
  B: { description: "Account closed", instruction: "cancel" },
} as const satisfies ReasonTable;

/** Refunds a payer's bank has claimed back under the Direct Debit Guarantee. */
export const DDICA_REASONS = {
  "1": { description: "Amount and/or date of Direct Debit differ from advance notice", instruction: "suspend" },
  "2": { description: "No advance notice received by payer, or the amount quoted is disputed", instruction: "suspend" },
  "3": { description: "DDI cancelled by paying bank", instruction: "cancel" },
  "4": { description: "Payer has cancelled DDI direct with service user", instruction: "cancel" },
  "5": { description: "No instruction held; payer disputes having given authority", instruction: "cancel" },
  "6": { description: "Signature on DDI is fraudulent or not as authorised", instruction: "cancel" },
  "7": { description: "Claim raised at service user's request after Direct Debit applied", instruction: "keep" },
  "8": { description: "Service user name disputed; payer does not recognise service user", instruction: "suspend" },
} as const satisfies ReasonTable;

export type AddacsReasonCode = `${keyof typeof ADDACS_REASONS}`;
export type AuddisReasonCode = `${keyof typeof AUDDIS_REASONS}`;
export type AruddReasonCode = `${keyof typeof ARUDD_REASONS}`;
export type DdicaReasonCode = `${keyof typeof DDICA_REASONS}`;
