import { bacsReturns, DAY_MS, type Message, startCollections } from "./support.ts";
import { describe, expect, test } from "bun:test";
import type { VrpCollection, VrpConsentRequest } from "../src/contract.ts";
import type { PaymentOrder } from "../src/port.ts";

const SUN = "990001";
/** Returned "refer to payer" by the offline feed. */
const REFERENCE = "STW-0001234567";
const AMOUNT = 4875;
const CONSENT_ID = "consent-0001";

const messages = await bacsReturns();
const unpaid = messages.find(({ payload }) => payload["reference"] === REFERENCE)!;
const debtId = String(unpaid.payload["eventId"]);
const changed = (change: Record<string, unknown>): Message => ({ ...unpaid, payload: { ...unpaid.payload, ...change } });
const another = (digit: string, change: Record<string, unknown> = {}) => changed({ eventId: digit.repeat(64), ...change });

const consentRequest = (change: Partial<VrpConsentRequest> = {}) =>
  ({
    sun: SUN,
    reference: REFERENCE,
    consentId: CONSENT_ID,
    validTo: "2027-12-31",
    maxPaymentPence: 6000,
    periodicLimits: [{ period: "month", alignment: "consent", limitPence: 9750 }],
    ...change,
  }) as VrpConsentRequest;
const collection = (id = debtId, maxPence = 100_000, mandateId = "mandate-1") =>
  ({ mandate: { mandateId, maxPence, serviceUserNumber: SUN }, debtId: id, consentId: CONSENT_ID }) as VrpCollection;

type Worker = ReturnType<typeof startCollections>;
async function look(worker: Worker, reference = REFERENCE, sun: "990001" | "990002" = SUN) {
  const reply = await worker.api.recovery({ sun, reference });
  if (!reply.ok) throw new Error(`recovery answered ${reply.status}`);
  return reply.value;
}
const paid = (payments: ReadonlyMap<string, PaymentOrder>) => [...payments.values()].map(({ route, amountPence }) => [route, Number(amountPence)]);

describe("from an unpaid Direct Debit to a settled debt", () => {
  // admits: integration: ingest, queue, ledger and bank must agree on one payment per debt, whatever the queue repeats or reorders.
  test("offers a link at once and settles each debt exactly once", async () => {
    let approved = false;
    const worker = startCollections({ paymentConsent: () => (approved ? "AUTH" : "AWAU") });
    expect(await worker.consume([...messages.toReversed(), ...messages])).toEqual(Array(messages.length * 2).fill("ack"));
    await worker.pass();

    const offered = await look(worker);
    expect(offered).toMatchObject({ source: "fixture", debts: [{ debtId, amountPence: AMOUNT, display: "£48.75", status: "owed", routes: ["pay-by-bank", "vrp"] }] });
    expect(offered.debts[0]!.link?.authorisationUrl).toStartWith("https://bank.example/authorise?consent=");
    expect((await look(worker)).debts[0]!.link).toEqual(offered.debts[0]!.link);
    expect(worker.severnTrent.payments.size).toBe(0);

    approved = true;
    expect((await look(worker)).debts).toMatchObject([{ status: "in-progress", link: null }]);
    await worker.pass();
    await Promise.all([look(worker), look(worker), worker.consume(messages)]);
    await worker.pass(60_000);
    expect((await look(worker)).debts).toMatchObject([{ status: "settled", link: null, routes: [] }]);

    await worker.pass(60_000);
    expect(paid(worker.severnTrent.payments)).toEqual([["pay-by-bank", AMOUNT], ["pay-by-bank", 3620]]);
    expect(paid(worker.hafrenDyfrdwy.payments)).toEqual([["pay-by-bank", 2910]]);
  });

  // admits: integration: a lost answer looks like a failure, but the bank has already paid; the retry must not pay again.
  test("pays once when the bank's answer is lost, and stops asking before the bank forgets the order", async () => {
    const sent: Array<string> = [];
    let down = true;
    const answers = ({ key }: PaymentOrder) => {
      sent.push(key);
      return !down;
    };
    const worker = startCollections({ answers });
    await worker.consume([unpaid]);
    await worker.pass();
    await look(worker);
    await worker.pass();
    expect(paid(worker.severnTrent.payments)).toEqual([["pay-by-bank", AMOUNT]]);
    expect((await worker.api.openVrpConsent(consentRequest())).ok).toBe(true);
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 409 });
    expect((await look(worker)).debts).toMatchObject([{ status: "in-progress" }]);

    down = false;
    await worker.pass(10_000);
    await worker.pass(60_000);
    expect((await look(worker)).debts).toMatchObject([{ status: "settled" }]);
    expect(sent).toEqual([sent[0]!, sent[0]!]);
    expect(worker.severnTrent.payments.size).toBe(1);

    down = true;
    const silent = startCollections({ answers });
    await silent.consume([unpaid]);
    await silent.pass();
    await look(silent);
    await silent.pass();
    const before = sent.length;
    await silent.pass(DAY_MS);
    await silent.pass(DAY_MS);
    expect(sent.length).toBe(before);
    expect((await look(silent)).debts).toMatchObject([{ status: "in-progress", link: null }]);
  });

  // admits: integration: nobody calls us when a payer approves and closes the page, so the ledger has to ask.
  test("finishes for a payer who never comes back, and renews a link that lapsed", async () => {
    let status = "AWAU";
    const worker = startCollections({ paymentConsent: () => status });
    await worker.consume([unpaid]);
    await worker.pass();
    const first = (await look(worker)).debts[0]!.link!;
    await worker.pass(DAY_MS);
    const second = (await look(worker)).debts[0]!.link!;
    expect(second.authorisationUrl).not.toBe(first.authorisationUrl);

    status = "AUTH";
    await worker.pass(60_000);
    await worker.pass(60_000);
    await worker.pass(60_000);
    expect(paid(worker.severnTrent.payments)).toEqual([["pay-by-bank", AMOUNT]]);
    expect((await look(worker)).debts).toMatchObject([{ status: "settled" }]);
  });
});

describe("collecting by VRP", () => {
  // admits: integration: the caps are worth nothing if a refusal has already claimed the debt or queued a bank call.
  test.each([
    ["over the payment limit", { maxPaymentPence: AMOUNT - 1 }, "AUTH", 0, ["over-payment-limit"]],
    ["over the period limit", { periodicLimits: [{ period: "month", alignment: "consent", limitPence: AMOUNT - 1 }] }, "AUTH", 0, ["over-period-limit"]],
    ["after its last day", { validTo: "2027-01-08" }, "AUTH", DAY_MS, ["expired"]],
    ["once the bank says it expired", {}, "EXPD", 0, ["not-authorised"]],
    ["once the payer revoked it", {}, "CANC", 0, ["not-authorised"]],
    ["before the payer approves it", {}, "AWAU", 0, ["not-authorised"]],
  ] as const)("refuses %s and leaves the ledger as it was", async (_name, change, vrpStatus, wait, rules) => {
    const worker = startCollections({ paymentConsent: () => "AWAU", vrpConsent: () => vrpStatus });
    await worker.consume([unpaid]);
    await worker.pass();
    await worker.api.openVrpConsent(consentRequest(change as Partial<VrpConsentRequest>));
    await worker.pass(wait);
    await look(worker);
    const before = worker.rows();

    const refused = await worker.api.collectByVrp(collection());
    expect(refused).toMatchObject({ ok: false, status: 412, fields: { rules } });
    expect(worker.rows()).toEqual(before);
    await worker.pass();
    expect(worker.severnTrent.payments.size).toBe(0);
  });

  // admits: integration: a link and a collection race for one debt, and approving the losing link must pay nothing.
  test("takes the debt over from an unused link, and refuses one that is being paid", async () => {
    let approved = false;
    const worker = startCollections({ paymentConsent: () => (approved ? "AUTH" : "AWAU") });
    await worker.consume([unpaid]);
    await worker.pass();
    await worker.api.openVrpConsent(consentRequest());
    const [first, repeat] = await Promise.all([worker.api.collectByVrp(collection()), worker.api.collectByVrp(collection())]);
    expect([first, repeat]).toMatchObject([{ ok: true, value: { status: "in-progress" } }, { ok: true, value: { status: "in-progress" } }]);
    approved = true;
    await look(worker);
    await worker.pass();
    await worker.pass(60_000);
    expect((await look(worker)).debts).toMatchObject([{ status: "settled" }]);
    expect(paid(worker.severnTrent.payments)).toEqual([["vrp", AMOUNT]]);

    const other = startCollections();
    await other.consume([unpaid]);
    await other.pass();
    await look(other);
    await other.api.openVrpConsent(consentRequest());
    expect(await other.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 409 });
    await other.pass();
    await other.pass(60_000);
    expect(paid(other.severnTrent.payments)).toEqual([["pay-by-bank", AMOUNT]]);
  });

  // admits: integration: payments the bank has not answered yet still use up the consent and the mandate; rejected ones do not.
  test("counts unanswered payments against the consent and the mandate", async () => {
    let answer = "RCVD";
    const worker = startCollections({ paymentConsent: () => "AWAU", accept: () => answer, settle: () => "PDNG" });
    await worker.consume([unpaid, another("a"), another("b")]);
    await worker.api.openVrpConsent(consentRequest());
    answer = "RJCT";
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: true });
    await worker.pass();
    expect((await look(worker)).debts.find((debt) => debt.debtId === debtId)).toMatchObject({ status: "owed", link: {} });

    answer = "RCVD";
    expect(await worker.api.collectByVrp(collection("a".repeat(64), AMOUNT))).toMatchObject({ ok: true });
    expect(await worker.api.collectByVrp(collection("b".repeat(64), AMOUNT * 2 - 1))).toMatchObject({ ok: false, status: 403 });
    expect(await worker.api.collectByVrp(collection("b".repeat(64)))).toMatchObject({ ok: true });
    await worker.pass();
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 412, fields: { rules: ["over-period-limit"] } });
  });

  // admits: integration: payers revoke at their bank without telling us, so what we last knew must not be charged against.
  test("asks the bank before each collection, and again if the payer changes their mind there", async () => {
    let vrp = "AUTH";
    const worker = startCollections({ paymentConsent: () => "AWAU", vrpConsent: () => vrp });
    await worker.consume([unpaid]);
    expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ ok: true, value: { state: "authorised" } });
    vrp = "CANC";
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 412, fields: { rules: ["not-authorised"] } });
    vrp = "AUTH";
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: true });
  });

  // admits: integration: a payer who withdraws with us must never be charged again, even while the bank still says yes.
  test("never revives a consent withdrawn with us, nor sends a payment still queued under it", async () => {
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    const ref = { sun: SUN, reference: REFERENCE, consentId: CONSENT_ID } as const;
    await worker.consume([unpaid]);
    await worker.api.openVrpConsent(consentRequest());
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: true });
    expect(await worker.api.withdrawVrpConsent({ ...ref, reference: "STW-0001234568" })).toMatchObject({ ok: false, status: 404 });
    expect(await worker.api.withdrawVrpConsent(ref)).toMatchObject({ ok: true, value: { state: "withdrawn" } });
    await worker.pass();
    await worker.pass();
    expect(worker.severnTrent.payments.size).toBe(0);
    expect((await look(worker)).debts).toMatchObject([{ status: "owed", link: { expiresAt: "2027-01-09T09:00:00.000Z" } }]);

    expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ ok: true, value: { state: "withdrawn" } });
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 412, fields: { rules: ["not-authorised"] } });
    expect(await worker.api.openVrpConsent(consentRequest({ maxPaymentPence: 7000 as never }))).toMatchObject({ ok: false, status: 409 });
  });
});

describe("returns that change what may be collected", () => {
  // admits: integration: Bacs asking again for the same money must not become a second debt.
  test("keeps one debt when a re-presented collection also comes back", async () => {
    const again = another("c", { transactionCode: "18", collectedOn: "2027-01-14", effectiveOn: "2027-01-18" });
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    expect(await worker.consume([again])).toEqual(["retry"]);
    expect(await worker.consume([unpaid, again, again])).toEqual(["ack", "ack", "ack"]);
    expect((await look(worker)).debts).toMatchObject([{ debtId, amountPence: AMOUNT }]);
  });

  // admits: integration: a family must not be sent a payment link, whichever Bacs report brings the news and in whatever order.
  test("stops every request once the payer has died", async () => {
    const died = another("d", { reportType: "ADDACS", reasonCode: "2" });
    for (const order of [[unpaid, died], [died, unpaid]]) {
      const worker = startCollections();
      await worker.consume(order);
      await worker.pass();
      expect((await look(worker)).debts).toMatchObject([{ status: "owed", link: null, routes: [] }]);
      await worker.api.openVrpConsent(consentRequest());
      expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 409 });
      expect(worker.severnTrent.payments.size).toBe(0);
    }
  });

  // admits: integration: one message the ledger cannot take must go to the dead-letter queue alone.
  test("settles a bad message, or a live return with no live bank, by itself", async () => {
    expect(await startCollections().consume([{ obj: "nonsense" }, unpaid, another("e", { source: "live" })])).toEqual(["retry", "ack", "retry"]);
  });
});
