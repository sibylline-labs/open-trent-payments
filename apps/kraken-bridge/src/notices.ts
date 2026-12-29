/**
 * The Direct Debit Guarantee, in the English and Welsh wording Bacs publishes for service users:
 * https://www.bacs.co.uk/media/jhmnvajl/ddi_and_dd_guidelines.pdf
 */
import type { GuaranteeNotice } from "./contract.ts";

/** Working days of notice before a change to the amount, date or frequency. */
const ADVANCE_NOTICE_DAYS = 10;

export function guaranteeNotices(serviceUser: string): ReadonlyArray<GuaranteeNotice> {
  return [
    {
      locale: "en-GB",
      title: "The Direct Debit Guarantee",
      paragraphs: [
        "This Guarantee is offered by all banks and building societies that accept instructions to pay Direct Debits.",
        `If there are any changes to the amount, date or frequency of your Direct Debit ${serviceUser} will notify you ${ADVANCE_NOTICE_DAYS} working days in advance of your account being debited or as otherwise agreed. If you request ${serviceUser} to collect a payment, confirmation of the amount and date will be given to you at the time of the request.`,
        `If an error is made in the payment of your Direct Debit, by ${serviceUser} or your bank or building society, you are entitled to a full and immediate refund of the amount paid from your bank or building society. If you receive a refund you are not entitled to, you must pay it back when ${serviceUser} asks you to.`,
        "You can cancel a Direct Debit at any time by simply contacting your bank or building society. Written confirmation may be required. Please also notify us.",
      ],
    },
    {
      locale: "cy-GB",
      title: "Gwarant Debyd Uniongyrchol",
      paragraphs: [
        "Mae’r Warant hon yn cael ei chynnig gan bob banc a chymdeithas adeiladu sy’n derbyn cyfarwyddiadau i dalu Debyd Uniongyrchol.",
        `Os bydd unrhyw newid yn symiau, dyddiadau neu amlder eich Debyd Uniongyrchol, bydd ${serviceUser} yn rhoi gwybod i chi ${ADVANCE_NOTICE_DAYS} diwrnod gwaith cyn i’ch cyfrif gael ei ddebydu, neu fel y cytunwyd fel arall. Os byddwch chi’n gofyn i ${serviceUser} gasglu taliad, bydd cadarnhad o’r swm a’r dyddiad yn cael ei roi i chi pan wneir y cais.`,
        `Os bydd ${serviceUser} neu eich banc neu gymdeithas adeiladu, yn gwneud camgymeriad ynghylch talu eich Debyd Uniongyrchol, mae gennych yr hawl i dderbyn ad-daliad llawn ar unwaith o’r swm a dalwyd gan eich banc neu gymdeithas adeiladu. Os byddwch chi’n derbyn ad-daliad nad oedd gennych yr hawl i’w dderbyn, mae’n rhaid i chi ei dalu yn ôl pan fydd ${serviceUser} yn gofyn i chi wneud hynny.`,
        "Gallwch ganslo Debyd Uniongyrchol unrhyw bryd drwy gysylltu â’ch banc neu gymdeithas adeiladu. Efallai y bydd angen cadarnhad ysgrifenedig. Rhowch wybod i ninnau hefyd, os gwelwch yn dda.",
      ],
    },
  ];
}
