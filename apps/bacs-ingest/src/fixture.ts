import type { RawBacsReport } from "./reports.ts";

/** Invented reports in the shape Bacs services return them. Names, accounts and references are synthetic. */
export const FIXTURE_REPORTS: ReadonlyArray<RawBacsReport> = [
  {
    fileName: "arudd-990001-20270107.xml",
    reportType: "ARUDD",
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<BACSDocument>
  <Data>
    <ARUDD>
      <Header reportType="REFT1019" adviceNumber="101" currentProcessingDate="2027-01-07" />
      <AddresseeInformation name="SEVERN TRENT TEST" />
      <ServiceLicenseInformation userName="SEVERN TRENT TEST" userNumber="990001" />
      <Advice>
        <OriginatingAccountRecords>
          <OriginatingAccountRecord>
            <OriginatingAccount name="SEVERN TRENT TEST" number="00000001" sortCode="00-00-00" type="0" bankName="TEST BANK" branchName="TEST" />
            <ReturnedDebitItem ref="STW-0001234567" transCode="17" returnCode="0205" returnDescription="REFER TO PAYER" originalProcessingDate="2027-01-05" valueOf="48.75" currency="GBP">
              <PayerAccount number="00000011" ref="STW-0001234567" name="A TEST PAYER" sortCode="00-00-01" />
            </ReturnedDebitItem>
            <ReturnedDebitItem ref="STW-0001234568" transCode="17" returnCode="1205" returnDescription="INSTRUCTION CANCELLED" originalProcessingDate="2027-01-05" valueOf="36.20" currency="GBP">
              <PayerAccount number="00000012" ref="STW-0001234568" name="B TEST PAYER" sortCode="00-00-01" />
            </ReturnedDebitItem>
            <Totals numberOf="2" valueOf="84.95" currency="GBP" />
          </OriginatingAccountRecord>
        </OriginatingAccountRecords>
      </Advice>
    </ARUDD>
  </Data>
</BACSDocument>`,
  },
  {
    fileName: "arudd-990002-20270107.xml",
    reportType: "ARUDD",
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<BACSDocument>
  <Data>
    <ARUDD>
      <Header reportType="REFT1019" adviceNumber="102" currentProcessingDate="2027-01-07" />
      <AddresseeInformation name="HAFREN DYFRDWY TEST" />
      <ServiceLicenseInformation userName="HAFREN DYFRDWY TEST" userNumber="990002" />
      <Advice>
        <OriginatingAccountRecords>
          <OriginatingAccountRecord>
            <OriginatingAccount name="HAFREN DYFRDWY TEST" number="00000002" sortCode="00-00-00" type="0" bankName="TEST BANK" branchName="TEST" />
            <ReturnedDebitItem ref="HDD-0007654321" transCode="01" returnCode="0205" returnDescription="REFER TO PAYER" originalProcessingDate="2027-01-05" valueOf="29.10" currency="GBP">
              <PayerAccount number="00000021" ref="HDD-0007654321" name="C TEST PAYER" sortCode="00-00-02" />
            </ReturnedDebitItem>
            <Totals numberOf="1" valueOf="29.10" currency="GBP" />
          </OriginatingAccountRecord>
        </OriginatingAccountRecords>
      </Advice>
    </ARUDD>
  </Data>
</BACSDocument>`,
  },
  {
    fileName: "addacs-20270107.xml",
    reportType: "ADDACS",
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<BACSDocument>
  <Data>
    <MessagingAdvices>
      <MessagingAdvice user-number="990001" record-type="A" effective-date="2027-01-06" reference="STW-0001234568" payer-name="B TEST PAYER" payer-account-number="00000012" payer-sort-code="000001" reason-code="1" aosn="00000020" />
      <MessagingAdvice user-number="990002" record-type="A" effective-date="2027-01-06" reference="HDD-0007654322" payer-name="D TEST PAYER" payer-account-number="00000022" payer-sort-code="000002" reason-code="C" aosn="00000021" />
    </MessagingAdvices>
  </Data>
</BACSDocument>`,
  },
  {
    fileName: "auddis-20270107.xml",
    reportType: "AUDDIS",
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<BACSDocument>
  <Data>
    <MessagingAdvices>
      <MessagingAdvice user-number="990001" record-type="N" effective-date="2027-01-06" reference="STW-0001234569" payer-name="E TEST PAYER" payer-account-number="00000013" payer-sort-code="000001" reason-code="5" aosn="00000030" />
    </MessagingAdvices>
  </Data>
</BACSDocument>`,
  },
  {
    fileName: "ddica-20270107.xml",
    reportType: "DDICA",
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<VocaDocument>
  <Data>
    <Document>
      <NewAdvices>
        <DDICAdvice>
          <SeqNo>2027010700A000000001</SeqNo>
          <PayingBankReference>DDIC00000000000001</PayingBankReference>
          <SUNumber>990001</SUNumber>
          <PayingBankName>TEST BANK PLC</PayingBankName>
          <SUReference>STW-0001234570</SUReference>
          <ReasonCode>1</ReasonCode>
          <PayerSortCode>000001</PayerSortCode>
          <PayerAccount>00000014</PayerAccount>
          <PayerName>F TEST PAYER</PayerName>
          <NoOfAdvForClaim>1</NoOfAdvForClaim>
          <TotalAmount>84.50</TotalAmount>
          <DDCollections>
            <DDCollection>
              <DateOfDirectDebit>2026-11-05</DateOfDirectDebit>
              <Amount>42.00</Amount>
            </DDCollection>
            <DDCollection>
              <DateOfDirectDebit>2026-12-07</DateOfDirectDebit>
              <Amount>42.50</Amount>
            </DDCollection>
          </DDCollections>
        </DDICAdvice>
        <TotalNumberOfNewAdvices>1</TotalNumberOfNewAdvices>
        <TotalValueOfDebits>84.50</TotalValueOfDebits>
        <DateOfDebit>2027-01-27</DateOfDebit>
      </NewAdvices>
    </Document>
  </Data>
</VocaDocument>`,
  },
];
