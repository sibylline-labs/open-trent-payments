import { Result } from "effect";
import type { DoStorage, DstSuite } from "@sibylline-labs/hera/testing/dst";
import { checkVrpPayment, type IsoDate, parseIsoDate, pence, type VrpPayment, type VrpTerms } from "@open-trent-payments/payments-core";

export interface VrpCollectCommand {
  readonly op: "collect";
  readonly debtId: string;
  readonly on: IsoDate;
  readonly amountPence: number;
  /** What the payer's bank does with the order. */
  readonly bank: "pays" | "rejects";
}

export type VrpCollectReply = "settled" | "rejected" | "refused";

/** Broken ledgers, each with one mistake this proof has to catch. */
export const VRP_MUTANTS = [
  { name: "ignores-unanswered-payments", breaks: "Only settled payments count as spent, so orders the bank has not answered slip past the cap." },
  { name: "claims-after-checking", breaks: "Two collections pass the cap check together, before either is written down." },
  { name: "new-key-each-attempt", breaks: "An order the bank has not answered yet is sent again under a new key, so the payer pays twice." },
] as const;
export type VrpMutant = (typeof VRP_MUTANTS)[number]["name"];

interface VrpRow extends VrpPayment {
  readonly state: "submitting" | "settled" | "rejected";
}

const day = (text: string) => Result.getOrThrow(parseIsoDate(text));
const DAYS = ["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"].map(day);
export const VRP_TWIN_TERMS: VrpTerms = {
  type: "commercial",
  createdOn: day("2027-01-01"),
  validFrom: day("2027-01-01"),
  validTo: day("2027-12-31"),
  maxPaymentPence: pence(9_000),
  periodicLimits: [
    { period: "day", alignment: "calendar", limitPence: pence(12_000) },
    { period: "month", alignment: "calendar", limitPence: pence(20_000) },
  ],
};
const [DAY_CAP, MONTH_CAP] = VRP_TWIN_TERMS.periodicLimits.map(({ limitPence }) => Number(limitPence)) as [number, number];

const BANK = "bank";
/** Every payment the bank made, whatever the ledger believes. */
const paidByBank = (storage: DoStorage) => storage.list<VrpPayment>("paid:").map(([, payment]) => payment);

/**
 * One VRP consent, its ledger and the payer's bank. The bank here pays whatever it is asked, so only the
 * ledger's own check (`checkVrpPayment`, the one production uses) stands between the payer and the cap.
 * The proof adds up the bank's record by itself, by day and by month.
 */
export function makeVrpCapDstSuite(mutant?: VrpMutant): DstSuite<VrpCollectCommand, undefined, VrpCollectReply> {
  return {
    name: "open-trent-payments.vrp-cap-never-exceeded",
    boot: () => undefined,
    generate: (random) =>
      Array.from({ length: 20 }, (_, i) => ({
        actor: `collector-${i % 4}`,
        message: {
          op: "collect" as const,
          debtId: `debt-${random.int(0, 14)}`,
          on: random.pick(DAYS),
          amountPence: random.int(1_000, 9_500),
          bank: random.chance(0.2) ? ("rejects" as const) : ("pays" as const),
        },
      })),
    handle: function* ({ storage, peer, step, attempt }, message) {
      const rowKey = `payment:${message.debtId}`;
      const read = () => storage.get<VrpRow>(rowKey);
      let row = read();
      if (row === undefined) {
        const spent = storage
          .list<VrpRow>("payment:")
          .map(([, payment]) => payment)
          .filter(({ state }) => (mutant === "ignores-unanswered-payments" ? state === "settled" : state !== "rejected"));
        const payment = { on: message.on, amountPence: pence(message.amountPence) };
        const check = checkVrpPayment({ state: "authorised", terms: VRP_TWIN_TERMS }, { ...payment, payee: "business" }, spent);
        if (check.status === "refused") return "refused";
        if (mutant === "claims-after-checking") yield;
        row = { ...payment, state: "submitting" };
        storage.put(rowKey, row);
        yield;
      }
      if (row.state !== "submitting") return row.state;

      const { on, amountPence } = row;
      const key = message.debtId + (mutant === "new-key-each-attempt" ? `-${step}-${attempt}` : "");
      const bank = peer(BANK).storage;
      const answered = bank.get<"settled" | "rejected">(`answer:${key}`);
      const answer = answered ?? (message.bank === "pays" ? "settled" : "rejected");
      if (answered === undefined) {
        bank.put(`answer:${key}`, answer);
        if (answer === "settled") bank.put(`paid:${key}`, { on, amountPence } satisfies VrpPayment);
      }
      yield;

      if (read()?.state === "submitting") storage.put(rowKey, { ...row, state: answer } satisfies VrpRow);
      return answer;
    },
    invariants: {
      "vrp-cap-never-exceeded": (world) => {
        const spent = new Map<string, number>();
        for (const { on, amountPence } of paidByBank(world.node(BANK).storage)) {
          if (amountPence > VRP_TWIN_TERMS.maxPaymentPence) return `one payment of ${amountPence}p is over the payment limit`;
          for (const [period, cap] of [[on, DAY_CAP], [on.slice(0, 7), MONTH_CAP]] as const) {
            const total = (spent.get(period) ?? 0) + amountPence;
            if (total > cap) return `the bank paid ${total}p in ${period}, over the ${cap}p cap`;
            spent.set(period, total);
          }
        }
        return true;
      },
    },
    settled: {
      "ledger-agrees-with-bank": (world) => {
        const rows = world.node().storage.list<VrpRow>("payment:").map(([, row]) => row);
        const settled = rows.filter(({ state }) => state === "settled").reduce((total, { amountPence }) => total + amountPence, 0);
        const paid = paidByBank(world.node(BANK).storage).reduce((total, { amountPence }) => total + amountPence, 0);
        if (rows.some(({ state }) => state === "submitting")) return "a payment was never answered";
        return settled === paid || `the ledger settled ${settled}p and the bank paid ${paid}p`;
      },
    },
  };
}
