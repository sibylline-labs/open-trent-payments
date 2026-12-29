/** Welsh for the English sentences `payments-core` and `payment-twins` supply, by the English. */
export const WELSH_TERMS: Readonly<Record<string, string>> = {
  // ARUDD: why a collection came back unpaid.
  "Refer to payer": "Cyfeirio at y talwr",
  "Instruction cancelled": "Cyfarwyddyd wedi'i ganslo",
  "Payer deceased": "Y talwr wedi marw",
  "Account transferred": "Cyfrif wedi'i drosglwyddo",
  "Advance notice disputed": "Anghydfod ynghylch y rhybudd ymlaen llaw",
  "No account": "Dim cyfrif",
  "No instruction": "Dim cyfarwyddyd",
  "Amount differs": "Y swm yn wahanol",
  "Amount not yet due": "Y swm heb ddod yn ddyledus eto",
  "Presentation overdue": "Cyflwynwyd yn rhy hwyr",
  "Service user differs": "Defnyddiwr y gwasanaeth yn wahanol",
  "Account closed": "Cyfrif wedi'i gau",

  // The proofs, and the mistakes they have to catch.
  "A payer never has two live debits for one instalment.": "Nid oes gan dalwr fyth ddau ddebyd byw am un rhandaliad.",
  "The payer's bank is never asked for more than the consent allows.": "Ni ofynnir byth i fanc y talwr am fwy nag y mae'r caniatâd yn ei ganiatáu.",
  "Every penny on the bank statement is in the books once.": "Mae pob ceiniog ar y cyfriflen banc yn y llyfrau unwaith.",
  "A collection Bacs has not answered yet is sent again under a new key, so the payer is debited twice.":
    "Anfonir casgliad eto o dan allwedd newydd cyn i Bacs ateb, felly caiff y talwr ei ddebydu ddwywaith.",
  "A collection is presented again without checking that the last one came back.":
    "Cyflwynir casgliad eto heb wirio bod yr un diwethaf wedi dod yn ôl.",
  "The same ARUDD return, delivered twice, is taken off the ledger twice.":
    "Mae'r un dychweliad ARUDD, o'i dderbyn ddwywaith, yn cael ei dynnu o'r cyfriflyfr ddwywaith.",
  "Only settled payments count as spent, so orders the bank has not answered slip past the cap.":
    "Dim ond taliadau sydd wedi setlo sy'n cyfrif, felly mae archebion heb ateb gan y banc yn llithro heibio'r terfyn.",
  "Two collections pass the cap check together, before either is written down.":
    "Mae dau gasgliad yn pasio'r gwiriad terfyn gyda'i gilydd, cyn i'r naill na'r llall gael ei gofnodi.",
  "An order the bank has not answered yet is sent again under a new key, so the payer pays twice.":
    "Anfonir archeb eto o dan allwedd newydd cyn i'r banc ateb, felly mae'r talwr yn talu ddwywaith.",
  "The debit and the credit are written separately, so a crash between them loses money.":
    "Ysgrifennir y debyd a'r credyd ar wahân, felly mae methiant rhyngddynt yn colli arian.",
  "A message delivered twice is posted twice.": "Mae neges a dderbynnir ddwywaith yn cael ei chofnodi ddwywaith.",
  "Cash that arrives before the news of its payment is never matched to it.":
    "Nid yw arian sy'n cyrraedd cyn y newyddion am ei daliad byth yn cael ei baru ag ef.",
};
