import { Result } from "effect";
import type { BankAccount, CollectionFile, InstructionFile } from "./bacs-file.ts";
import { type IsoDate, parseIsoDate } from "./calendar.ts";
import type { AdvanceNotice } from "./guarantee.ts";
import { type Pence, pence } from "./money.ts";

/**
 * A synthetic month of collections for the two licensed companies. Every person,
 * reference and Service User Number is invented. The bank accounts are the example
 * accounts from the published UK modulus checking test cases.
 */
export interface SeedServiceUser {
  readonly serviceUserNumber: string;
  readonly locale: "en-GB" | "cy-GB";
  readonly account: BankAccount;
}

export interface SeedCustomer {
  readonly reference: string;
  readonly account: BankAccount;
  readonly instalmentPence: Pence;
  readonly notice: AdvanceNotice;
}

const day = (text: string): IsoDate => Result.getOrThrow(parseIsoDate(text));

/** Payers are debited on this day; the files are processed the working day before. */
export const SEED_ENTRY_DAY = day("2027-02-01");

export const SEVERN_TRENT: SeedServiceUser = {
  serviceUserNumber: "999001",
  locale: "en-GB",
  account: { sortCode: "107999", accountNumber: "88837491", name: "SEVERN TRENT WATER" },
};

export const HAFREN_DYFRDWY: SeedServiceUser = {
  serviceUserNumber: "999002",
  locale: "cy-GB",
  account: { sortCode: "089999", accountNumber: "66374958", name: "HAFREN DYFRDWY" },
};

function customer(
  reference: string,
  name: string,
  sortCode: string,
  accountNumber: string,
  instalment: number,
): SeedCustomer {
  const instalmentPence = pence(instalment);
  return {
    reference,
    account: { sortCode, accountNumber, name },
    instalmentPence,
    notice: { receivedOn: day("2027-01-14"), dueDate: SEED_ENTRY_DAY, amountPence: instalmentPence },
  };
}

export const SEVERN_TRENT_CUSTOMERS: ReadonlyArray<SeedCustomer> = [
  customer("STW-0004417201", "MRS P OKAFOR", "202959", "63748472", 4_875),
  customer("STW-0004417202", "MR D HOLLINGWORTH", "871427", "46238510", 3_612),
  customer("STW-0004417203", "MS A KAUR", "820000", "73688637", 5_240),
  customer("STW-0004417204", "MR T BREWSTER", "827999", "73988638", 2_999),
  customer("STW-0004417205", "LEAM BRIDGE CAFE", "134020", "63849203", 18_450),
  customer("STW-0004417206", "MISS J ARKWRIGHT", "118765", "64371389", 4_108),
];

export const HAFREN_DYFRDWY_CUSTOMERS: ReadonlyArray<SeedCustomer> = [
  customer("HD-0000820101", "MRS S PRYCE", "938611", "07806039", 3_875),
  customer("HD-0000820102", "MR G LLYWELYN", "772798", "99345694", 4_420),
  customer("HD-0000820103", "MS E BEDDOES", "309070", "02355688", 2_765),
];

const submission = {
  fileNumber: 1,
  createdOn: day("2027-01-28"),
  expiresOn: day("2027-03-01"),
  processingDay: day("2027-01-29"),
};

function collectionFile(
  serviceUser: SeedServiceUser,
  serialNumber: string,
  customers: ReadonlyArray<SeedCustomer>,
): CollectionFile {
  return {
    ...submission,
    kind: "collection",
    serviceUserNumber: serviceUser.serviceUserNumber,
    serialNumber,
    originator: serviceUser.account,
    contraNarrative: "FEB 2027 INSTALMTS",
    items: customers.map(({ account, reference, instalmentPence }) => ({
      transactionCode: "17",
      payer: account,
      reference,
      amountPence: instalmentPence,
    })),
  };
}

export const SEVERN_TRENT_COLLECTION = collectionFile(SEVERN_TRENT, "STW001", SEVERN_TRENT_CUSTOMERS);
export const HAFREN_DYFRDWY_COLLECTION = collectionFile(HAFREN_DYFRDWY, "HDC001", HAFREN_DYFRDWY_CUSTOMERS);

/** One new, one cancelled and one converted instruction. */
export const SEVERN_TRENT_INSTRUCTIONS: InstructionFile = {
  ...submission,
  kind: "auddis",
  serviceUserNumber: SEVERN_TRENT.serviceUserNumber,
  serialNumber: "STW002",
  fileNumber: 2,
  originator: SEVERN_TRENT.account,
  items: [
    {
      transactionCode: "0N",
      payer: { sortCode: "827101", accountNumber: "28748352", name: "MR R VENKATESAN" },
      reference: "STW-0004417207",
    },
    {
      transactionCode: "0C",
      payer: { sortCode: "872427", accountNumber: "46238510", name: "MRS L FEARNLEY" },
      reference: "STW-0004417188",
    },
    {
      transactionCode: "0S",
      payer: { sortCode: "938063", accountNumber: "55065200", name: "MR C OSEI" },
      reference: "STW-0004417190",
    },
  ],
};

/** The new instruction could not be lodged. */
export const SEED_AUDDIS_REPORT = `<?xml version="1.0" encoding="ISO-8859-1"?>
<BACSDocument>
  <Data>
    <MessagingAdvices>
      <MessagingAdvice user-number="999001" record-type="N" effective-date="2027-02-02" reference="STW-0004417207" payer-name="MR R VENKATESAN" payer-account-number="28748352" payer-sort-code="827101" reason-code="5" aosn="00000021"/>
    </MessagingAdvices>
  </Data>
</BACSDocument>`;

/** One payer cancelled at their bank; one switched bank. */
export const SEED_ADDACS_REPORT = `<?xml version="1.0" encoding="ISO-8859-1"?>
<BACSDocument>
  <Data>
    <MessagingAdvices>
      <MessagingAdvice user-number="999001" record-type="A" effective-date="2027-02-03" reference="STW-0004417204" payer-name="MR T BREWSTER" payer-account-number="73988638" payer-sort-code="827999" reason-code="1" aosn="00000034"/>
      <MessagingAdvice user-number="999002" record-type="A" effective-date="2027-02-03" reference="HD-0000820102" payer-name="MR G LLYWELYN" payer-account-number="99345694" payer-sort-code="772798" reason-code="3" aosn="00000035"/>
    </MessagingAdvices>
  </Data>
</BACSDocument>`;

/** Two of the Severn Trent collections came back unpaid. */
export const SEED_ARUDD_REPORT = `<?xml version="1.0" encoding="ISO-8859-1"?>
<BACSDocument>
  <Data>
    <ARUDD>
      <Header reportType="REFT1019" adviceNumber="999" currentProcessingDate="2027-02-02"/>
      <AddresseeInformation name="SEVERN TRENT WATER"/>
      <ServiceLicenseInformation userName="SEVERN TRENT WATER" userNumber="999001"/>
      <Advice>
        <OriginatingAccountRecords>
          <OriginatingAccountRecord>
            <OriginatingAccount name="SEVERN TRENT WATER" number="88837491" sortCode="10-79-99" type="0" bankName="EXAMPLE BANK" branchName="COVENTRY"/>
            <ReturnedDebitItem ref="STW-0004417202" transCode="17" returnCode="0032" returnDescription="REFER TO PAYER" originalProcessingDate="2027-01-29" valueOf="36.12" currency="GBP">
              <PayerAccount number="46238510" ref="STW-0004417202" name="MR D HOLLINGWORTH" sortCode="87-14-27"/>
            </ReturnedDebitItem>
            <ReturnedDebitItem ref="STW-0004417204" transCode="17" returnCode="1032" returnDescription="INSTRUCTION CANCELLED" originalProcessingDate="2027-01-29" valueOf="29.99" currency="GBP">
              <PayerAccount number="73988638" ref="STW-0004417204" name="MR T BREWSTER" sortCode="82-79-99"/>
            </ReturnedDebitItem>
            <Totals numberOf="2" valueOf="66.11" currency="GBP"/>
          </OriginatingAccountRecord>
        </OriginatingAccountRecords>
      </Advice>
    </ARUDD>
  </Data>
</BACSDocument>`;

/** One payer was refunded by their bank for want of advance notice. */
export const SEED_DDICA_REPORT = `<?xml version="1.0" encoding="ISO-8859-1"?>
<VocaDocument>
  <Data>
    <Document type="DIRECT DEBIT INDEMNITY CLAIM ADVICE REPORT" created="2027-02-09T01:28:02" schemaVersion="1.0">
      <ServiceUserNumber>999001</ServiceUserNumber>
      <ServiceUserName>SEVERN TRENT WATER</ServiceUserName>
      <NumberOfAdvices>1</NumberOfAdvices>
      <NewAdvices>
        <DDICAdvice>
          <SeqNo>2027020801A000000417</SeqNo>
          <PayingBankReference>DDICEXAMPLE0417</PayingBankReference>
          <SUNumber>999001</SUNumber>
          <SUReference>STW-0004417206</SUReference>
          <ReasonCode>2</ReasonCode>
          <PayerSortCode>118765</PayerSortCode>
          <PayerAccount>64371389</PayerAccount>
          <PayerName>MISS J ARKWRIGHT</PayerName>
          <NoOfAdvForClaim>1</NoOfAdvForClaim>
          <TotalAmount>41.08</TotalAmount>
          <DDCollections>
            <DDCollection>
              <DateOfDirectDebit>2027-02-01</DateOfDirectDebit>
              <Amount>41.08</Amount>
            </DDCollection>
          </DDCollections>
        </DDICAdvice>
        <TotalNumberOfNewAdvices>1</TotalNumberOfNewAdvices>
        <TotalValueOfDebits>41.08</TotalValueOfDebits>
        <DateOfDebit>2027-03-01</DateOfDebit>
      </NewAdvices>
    </Document>
  </Data>
</VocaDocument>`;
