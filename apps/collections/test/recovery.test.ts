import { bacsReturns, DAY_MS, type Message, startCollections } from "./support.ts";
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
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

  // admits: integration: a night without the bank is ordinary, and must not leave a debt for a person to untangle.
  test("carries on by itself after the bank has been down for hours", async () => {
    let up = false;
    const worker = startCollections({ up: () => up });
    const hours = async (count: number) => {
      for (let step = 0; step < count * 12; step += 1) await worker.pass(300_000);
    };
    await worker.consume([unpaid]);
    await hours(8);
    expect((await look(worker)).debts).toMatchObject([{ status: "owed", link: null }]);
    up = true;
    await worker.pass(300_000);
    await look(worker);
    up = false;
    await hours(8);
    expect((await look(worker)).debts).toMatchObject([{ status: "in-progress" }]);
    up = true;
    await hours(1);
    expect((await look(worker)).debts).toMatchObject([{ status: "settled" }]);
    expect(paid(worker.severnTrent.payments)).toEqual([["pay-by-bank", AMOUNT]]);
  });

  // admits: integration: money may have left the payer under any status but a rejection, so only that may free the debt.
  test.each([
    ["ACSC", "settled"],
    ["ACCC", "settled"],
    ["ACSP", "in-progress"],
    ["BLCK", "in-progress"],
    ["made-up", "in-progress"],
    ["RJCT", "owed"],
  ])("a bank payment at %s leaves the debt %s", async (code, status) => {
    let approved = true;
    const worker = startCollections({ paymentConsent: () => (approved ? "AUTH" : "AWAU"), settle: () => code });
    await worker.consume([unpaid]);
    await worker.pass();
    await look(worker);
    await worker.pass();
    approved = false;
    await worker.pass(60_000);
    expect((await look(worker)).debts).toMatchObject([{ status }]);
    expect(worker.severnTrent.payments.size).toBe(1);
  });

  // admits: integration: one unreadable answer must not stop the ledger following up everybody else.
  test("replaces a link the payer refused, and is not held up by one bank", async () => {
    const [first, second] = [another("a"), another("b")];
    const codes: Record<string, string> = { a: "RJCT", b: "AWAU" };
    const worker = startCollections({ paymentConsent: (id) => codes[id.slice("twin-consent-".length)[0]!]! });
    await worker.consume([first, second]);
    await worker.pass();
    const before = (await worker.api.recovery({ sun: SUN, reference: REFERENCE })) as any;
    expect(before.value.debts[0].link.authorisationUrl).toEndWith("-2");
    Object.assign(codes, { a: "made-up", b: "AUTH" });
    await worker.pass(60_000);
    expect(worker.severnTrent.payments.size).toBe(1);
    await worker.pass(60_000);
    expect((await look(worker)).debts).toMatchObject([{ status: "owed" }, { status: "settled" }]);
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
  ] as const)("refuses %s and leaves the ledger as it was", async (_name, change, vrpStatus, wait, rules) => {
    let vrp = "AUTH";
    const worker = startCollections({ paymentConsent: () => "AWAU", vrpConsent: () => vrp });
    await worker.consume([unpaid]);
    await worker.api.openVrpConsent(consentRequest(change as Partial<VrpConsentRequest>));
    await worker.pass(wait);
    await worker.pass();
    vrp = vrpStatus;
    const before = worker.rows();

    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 412, fields: { rules } });
    expect(worker.rows()).toEqual(before);
    await worker.pass();
    expect(worker.severnTrent.payments.size).toBe(0);
  });

  // admits: integration: another customer's consent, or the other company's mandate, must never pay this debt.
  test("refuses a consent or a mandate that belongs to someone else", async () => {
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    await worker.consume([unpaid]);
    await worker.api.openVrpConsent(consentRequest({ reference: "STW-0001234568" }));
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 404 });
    const { mandate, ...rest } = collection();
    expect(await worker.severnTrentLedger.collectByVrp({ ...rest, mandate: { ...mandate, serviceUserNumber: "990002" } })).toMatchObject({ ok: false, status: 403 });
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

  // admits: integration: answers can overtake each other, and an old yes must not undo a newer no.
  test("ignores an answer older than the one it already has", async () => {
    let [vrp, at] = ["CANC", 2];
    const worker = startCollections({ paymentConsent: () => "AWAU", vrpConsent: () => vrp, vrpConsentAt: () => at });
    await worker.consume([unpaid]);
    expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ value: { state: "cancelled" } });
    [vrp, at] = ["AUTH", 1];
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 412 });
    [vrp, at] = ["AUTH", 3];
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: true });
  });

  // admits: integration: midnight can end a consent, or start a period, between claiming a debt and sending the order.
  test("holds a payment to the limits of the day it is sent", async () => {
    const lateEvening = 14.9 * 60 * 60 * 1000;
    for (const [validTo, payments] of [["2027-01-08", 0], ["2027-01-09", 1]] as const) {
      const worker = startCollections({ paymentConsent: () => "AWAU" });
      await worker.consume([unpaid, another("a")]);
      await worker.api.openVrpConsent(consentRequest({ validTo, periodicLimits: [{ period: "day", alignment: "calendar", limitPence: AMOUNT }] } as never));
      await worker.pass(lateEvening);
      expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: true });
      await worker.pass(600_000);
      expect(worker.severnTrent.payments.size).toBe(payments);
      expect(await worker.api.collectByVrp(collection("a".repeat(64)))).toMatchObject({ ok: false, status: 412 });
    }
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
    expect([...worker.severnTrent.deleted]).toEqual([`twin-consent-${CONSENT_ID}`]);
    expect((await look(worker)).debts).toMatchObject([{ status: "owed", link: { expiresAt: "2027-01-09T09:00:00.000Z" } }]);

    expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ ok: true, value: { state: "withdrawn" } });
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: false, status: 412, fields: { rules: ["not-authorised"] } });
    expect(await worker.api.openVrpConsent(consentRequest({ maxPaymentPence: 7000 as never }))).toMatchObject({ ok: false, status: 409 });
  });
});

describe("a consent withdrawn while the bank is out of reach", () => {
  const ref = { sun: SUN, reference: REFERENCE, consentId: CONSENT_ID } as const;

  // admits: integration: an order that never reached the bank must not be paid when it is repeated after the payer withdrew.
  test("tells the bank before it repeats an order", async () => {
    let up = true;
    const worker = startCollections({ paymentConsent: () => "AWAU", up: () => up });
    await worker.consume([unpaid]);
    await worker.api.openVrpConsent(consentRequest());
    await worker.api.collectByVrp(collection());
    up = false;
    await worker.pass();
    // By now the repeat is due before the bank has been told of the withdrawal.
    worker.wait(5_000);
    await worker.api.withdrawVrpConsent(ref);
    up = true;
    await worker.pass(10_000);
    await worker.pass(60_000);
    expect(worker.severnTrent.payments.size).toBe(0);
    expect((await look(worker)).debts).toMatchObject([{ status: "owed" }]);
  });

  // admits: integration: a consent withdrawn before the bank answered must not be made there afterwards.
  test("does not create a consent that was withdrawn first", async () => {
    let up = false;
    let created = 0;
    const worker = startCollections({ up: () => up }, (bank) => ({
      ...bank,
      createVrpConsent: (request) => {
        created += 1;
        return bank.createVrpConsent(request);
      },
    }));
    expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ ok: false, status: 503 });
    expect(await worker.api.withdrawVrpConsent(ref)).toMatchObject({ ok: true });
    up = true;
    created = 0;
    expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ ok: true, value: { state: "withdrawn", authorisationUrl: null } });
    expect(created).toBe(0);
  });

  // admits: integration: the payer can withdraw while the bank is still creating the consent, before we know its id there.
  test("deletes a consent that was withdrawn while the bank created it", async () => {
    const worker = startCollections({}, (bank) => ({
      ...bank,
      createVrpConsent: (request) => Effect.andThen(Effect.promise(() => Bun.sleep(20)), bank.createVrpConsent(request)),
    }));
    const opening = worker.api.openVrpConsent(consentRequest());
    await worker.api.withdrawVrpConsent(ref);
    expect(await opening).toMatchObject({ ok: true, value: { state: "withdrawn", authorisationUrl: null } });
    await worker.pass();
    expect(worker.severnTrent.deleted.size).toBe(1);
  });
});

describe("returns that change what may be collected", () => {
  // admits: integration: this table decides who is asked for money and who is charged without being asked.
  test.each([
    ["0", true, true],
    ["1", true, false],
    ["2", false, false],
    ["3", true, true],
    ["4", false, false],
    ["5", true, true],
    ["6", true, false],
    ["7", false, false],
    ["8", false, false],
    ["9", false, false],
    ["A", false, false],
    ["B", true, true],
  ])("reason %s: link %p, VRP %p", async (reasonCode, link, vrp) => {
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    await worker.api.openVrpConsent(consentRequest());
    await worker.consume([changed({ reasonCode })]);
    await worker.pass();
    expect((await look(worker)).debts[0]!.link !== null).toBe(link);
    expect((await worker.api.collectByVrp(collection())).ok).toBe(vrp);
  });

  // admits: integration: equal monthly instalments are normal, so a re-presented one must not reopen another month's dispute.
  test("changes only the collection that was re-presented, and only to ask less", async () => {
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    const disputed = another("a", { reasonCode: "4", collectedOn: "2026-12-07" });
    const again = (digit: string, reasonCode: string) =>
      another(digit, { reasonCode, transactionCode: "18", collectedOn: "2027-01-14", effectiveOn: "2027-01-18" });
    await worker.api.openVrpConsent(consentRequest());
    await worker.consume([disputed, unpaid, again("b", "0")]);
    expect((await look(worker)).debts).toMatchObject([{ routes: [], link: null }, { routes: ["pay-by-bank", "vrp"] }]);

    // Collected, but not yet sent, when the news arrives that the payer has cancelled.
    expect(await worker.api.collectByVrp(collection())).toMatchObject({ ok: true });
    await worker.consume([again("c", "1"), again("b", "0")]);
    await worker.pass();
    expect(worker.severnTrent.payments.size).toBe(0);
    expect((await look(worker)).debts).toMatchObject([{ routes: [] }, { status: "owed", routes: ["pay-by-bank"] }]);
  });

  // admits: integration: the queue can bring a re-presented return before the first one, while last month's equal debt is already here.
  test("reads returns the same way in any order, and only within the month Bacs allows", async () => {
    const february = another("f", { collectedOn: "2027-02-02" });
    const cancelled = another("c", { reasonCode: "1", transactionCode: "18", collectedOn: "2027-02-04" });
    const tooLate = another("e", { reasonCode: "4", transactionCode: "18", collectedOn: "2027-03-20" });
    for (const order of [[unpaid, cancelled, february, tooLate], [february, unpaid, tooLate, cancelled]]) {
      const worker = startCollections({ paymentConsent: () => "AWAU" });
      expect(await worker.consume(order)).toEqual(["ack", "ack", "ack", "ack"]);
      expect((await look(worker)).debts).toMatchObject([{ debtId }, { debtId: "f".repeat(64), routes: ["pay-by-bank"] }]);
    }
  });

  // admits: integration: Bacs asking again for the same money must not become a second debt.
  test("keeps one debt when a re-presented collection also comes back", async () => {
    const again = another("c", { transactionCode: "18", collectedOn: "2027-01-14", effectiveOn: "2027-01-18" });
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    expect(await worker.consume([again])).toEqual(["ack"]);
    expect((await look(worker)).debts).toEqual([]);
    expect(await worker.consume([unpaid, again])).toEqual(["ack", "ack"]);
    expect((await look(worker)).debts).toMatchObject([{ debtId, amountPence: AMOUNT }]);
  });

  // admits: integration: a family must not be asked for money, whichever Bacs report brings the news and in whatever order.
  test.each([
    ["ARUDD", {}],
    ["ADDACS", {}],
    ["AUDDIS", { instructionCode: "0N" }],
  ])("stops every request once an %s report says the payer has died", async (reportType, rest) => {
    const died = another("d", { reportType, reasonCode: "2", ...rest });
    for (const order of [[unpaid, died], [died, unpaid]]) {
      const worker = startCollections();
      await worker.consume(order);
      await worker.pass();
      for (const debt of (await look(worker)).debts) expect(debt).toMatchObject({ status: "owed", link: null, routes: [] });
      expect(await worker.api.openVrpConsent(consentRequest())).toMatchObject({ ok: false, status: 409 });
    }
    const asked = startCollections({ vrpConsent: () => "AWAU" });
    expect(await asked.api.openVrpConsent(consentRequest())).toMatchObject({ value: { authorisationUrl: expect.stringContaining("https://") } });
    await asked.consume([died]);
    expect((await look(asked)).consents).toMatchObject([{ state: "withdrawn", authorisationUrl: null }]);

    let up = true;
    const tried = startCollections({ paymentConsent: () => "AWAU", up: () => up });
    await tried.consume([unpaid]);
    await tried.api.openVrpConsent(consentRequest());
    await tried.api.collectByVrp(collection());
    up = false;
    await tried.pass();
    tried.wait(5_000);
    await tried.consume([died]);
    up = true;
    await tried.pass();
    await tried.pass(60_000);
    expect(tried.severnTrent.payments.size).toBe(0);

    for (const route of ["pay-by-bank", "vrp"]) {
      const worker = startCollections();
      await worker.consume([unpaid]);
      await worker.api.openVrpConsent(consentRequest());
      if (route === "vrp") await worker.api.collectByVrp(collection());
      else {
        await worker.pass();
        await look(worker);
      }
      await worker.consume([died]);
      await worker.pass();
      await worker.pass(60_000);
      expect(worker.severnTrent.payments.size).toBe(0);
    }
  });

  // admits: integration: reason 2 in an indemnity claim is a complaint about notice, not a death.
  test("keeps asking when reason 2 comes from an indemnity claim", async () => {
    const worker = startCollections({ paymentConsent: () => "AWAU" });
    await worker.consume([unpaid, another("d", { reportType: "DDICA", reasonCode: "2" })]);
    expect((await look(worker)).debts).toMatchObject([{ routes: ["pay-by-bank", "vrp"] }]);
  });

  // admits: integration: one message the ledger cannot take must go to the dead-letter queue alone.
  test("settles a bad message, or a live return with no live bank, by itself", async () => {
    expect(await startCollections().consume([{ obj: "nonsense" }, unpaid, another("e", { source: "live" })])).toEqual(["retry", "ack", "retry"]);
  });
});
