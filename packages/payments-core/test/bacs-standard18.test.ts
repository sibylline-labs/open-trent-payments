import { describe, expect, test } from "bun:test";
import { decodeStandard18Record, encodeStandard18Record, pence } from "../src/index.ts";

describe("Bacs Standard 18 record codec", () => {
  // admits: pins exact 100-byte Bacs Standard 18 wire framing and integer-pence round-trip fidelity; no cheaper static rung verifies fixed-width byte offsets
  test("encodes and decodes a 100-byte Direct Debit collection record without penny drift", () => {
    const encoded = encodeStandard18Record({
      destinationSortCode: "20-00-00",
      destinationAccount: "55779911",
      transactionCode: "17",
      originatingSortCode: "30-99-50",
      originatingAccount: "12345678",
      amountPence: pence(4875),
      serviceUserName: "SEVERN TRENT TEST",
      reference: "STW-0001234567",
      payerName: "JANE CITIZEN",
      processingDateJulian: " 27045",
    });

    expect(encoded.length).toBe(100);
    const decoded = decodeStandard18Record(encoded);
    expect(decoded.destinationSortCode).toBe("200000");
    expect(decoded.destinationAccount).toBe("55779911");
    expect(decoded.transactionCode).toBe("17");
    expect(decoded.amountPence).toBe(pence(4875));
    expect(decoded.reference).toBe("STW-0001234567");
  });
});
