import assert from "node:assert/strict";
import {
  MASK_TOKEN,
  analyzeMessageWithHistory,
  countMessageDigits,
  isDigitOnlyMessage,
  maskConversationHistoryRows,
  maskPhoneNumbersInText,
  type HistoryMessageInput,
} from "./utils/messageMasking";

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

const now = new Date("2026-12-22T12:00:00.000Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60 * 1000);
const hoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000);

// --- Layer 1: Single message phone numbers ---
test("Layer 1: masks plain 10-digit phone number, preserving surrounding text", () => {
  const res = maskPhoneNumbersInText("My number is 9876543210");
  assert.equal(res.wasMasked, true);
  assert.equal(res.maskedText, `My number is ${MASK_TOKEN}`);
});

test("Layer 1: masks +91, spaces, dashes, dots, brackets", () => {
  assert.equal(maskPhoneNumbersInText("+91 98765 43210").maskedText, MASK_TOKEN);
  assert.equal(maskPhoneNumbersInText("Call 987-654-3210").maskedText, `Call ${MASK_TOKEN}`);
  assert.equal(maskPhoneNumbersInText("9.8.7.6.5.4.3.2.1.0").maskedText, MASK_TOKEN);
  assert.equal(maskPhoneNumbersInText("(987) 654 3210").maskedText, MASK_TOKEN);
  assert.equal(maskPhoneNumbersInText("9 8 7 6 5 4 3 2 1 0").maskedText, MASK_TOKEN);
  assert.equal(
    maskPhoneNumbersInText("My number is +91 98765 43210.").maskedText,
    `My number is ${MASK_TOKEN}.`,
  );
});

test("Layer 1: masks emoji digits and full-width/Unicode digits", () => {
  assert.equal(maskPhoneNumbersInText("9️⃣8️⃣7️⃣6️⃣5️⃣4️⃣3️⃣2️⃣1️⃣0️⃣").maskedText, MASK_TOKEN);
  assert.equal(maskPhoneNumbersInText("９８７６５４３２１０").maskedText, MASK_TOKEN);
  assert.equal(maskPhoneNumbersInText("९८७६५४३२१०").maskedText, MASK_TOKEN);
  assert.equal(maskPhoneNumbersInText("౯౮౭౬౫౪౩౨౧౦").maskedText, MASK_TOKEN);
});

test("Layer 1: masks English number words and double/triple", () => {
  assert.equal(
    maskPhoneNumbersInText("call nine eight seven six five four three two one zero").maskedText,
    `call ${MASK_TOKEN}`,
  );
  assert.equal(
    maskPhoneNumbersInText("98 double seven six five four three").maskedText,
    MASK_TOKEN,
  );
  assert.equal(
    maskPhoneNumbersInText("oh nine eight seven six five four three two one").maskedText,
    MASK_TOKEN,
  );
  assert.equal(
    maskPhoneNumbersInText("oh 24").maskedText,
    "oh 24",
  );
});

test("Layer 1: keeps normal short numbers intact", () => {
  const normal = "Hi, I am 24, meet at 6 pm";
  const res = maskPhoneNumbersInText(normal);
  assert.equal(res.wasMasked, false);
  assert.equal(res.maskedText, normal);

  const words = "I want one coffee and two cakes";
  assert.equal(maskPhoneNumbersInText(words).maskedText, words);
});

test("Layer 1: masks multiple phone numbers in one message", () => {
  assert.equal(
    maskPhoneNumbersInText("Call 9876543210 or 9123456789").maskedText,
    `Call ${MASK_TOKEN} or ${MASK_TOKEN}`,
  );
});

// --- Helpers ---
test("Helpers: isDigitOnlyMessage & countMessageDigits", () => {
  assert.equal(isDigitOnlyMessage("98765"), true);
  assert.equal(isDigitOnlyMessage("9️⃣"), true);
  assert.equal(isDigitOnlyMessage("nine"), true);
  assert.equal(isDigitOnlyMessage("double five"), true);
  assert.equal(isDigitOnlyMessage("I am 24"), false);
  assert.equal(isDigitOnlyMessage("oh"), false);
  assert.equal(countMessageDigits("98765"), 5);
  assert.equal(countMessageDigits("double five"), 2);
});

// --- Layer 2A: Split digit-only messages (no time limit, last 20) ---
test("Layer 2A: masks fast split digit-only messages (>= 7 digits)", () => {
  const history: HistoryMessageInput[] = [
    { id: "m1", content: "98765", messageType: "text", createdAt: minutesAgo(1) },
  ];
  const res = analyzeMessageWithHistory("43210", history, now);
  assert.equal(res.wasMasked, true);
  assert.equal(res.maskedText, MASK_TOKEN);
  assert.deepEqual(res.redactions, [
    { id: "m1", content: MASK_TOKEN, maskReason: "split_digit_sequence" },
  ]);
});

test("Layer 2A: masks slow single-digit messages spread hours apart (no time limit, last 20)", () => {
  const digits = ["9", "8", "7", "6", "5", "4"];
  const history: HistoryMessageInput[] = digits.map((d, idx) => ({
    id: `d${idx}`,
    content: d,
    messageType: "text",
    createdAt: hoursAgo(20 - idx * 3), // hours apart!
  }));

  // 7th single digit triggers masking across all 7
  const res = analyzeMessageWithHistory("3", history, now);
  assert.equal(res.wasMasked, true);
  assert.equal(res.maskedText, MASK_TOKEN);
  assert.equal(res.redactions.length, 6);
  for (const r of res.redactions) {
    assert.equal(r.content, MASK_TOKEN);
    assert.equal(r.maskReason, "split_digit_sequence");
  }
});

test("Layer 2A: ignores digit-only messages older than last 20 messages", () => {
  const history: HistoryMessageInput[] = [
    { id: "old1", content: "987654", messageType: "text", createdAt: hoursAgo(50) },
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `chat${i}`,
      content: "hello",
      messageType: "text",
      createdAt: minutesAgo(20 - i),
    })),
  ];
  const res = analyzeMessageWithHistory("3", history, now);
  assert.equal(res.wasMasked, false);
  assert.equal(res.maskedText, "3");
});

// --- Layer 2B: Mixed text+number split messages (within 10 min, >= 10 digits) ---
test("Layer 2B: masks mixed text+number split messages totaling >= 10 digits within 10 min", () => {
  const history: HistoryMessageInput[] = [
    { id: "x1", content: "first part 9876", messageType: "text", createdAt: minutesAgo(4) },
    { id: "x2", content: "middle 543", messageType: "text", createdAt: minutesAgo(2) },
  ];
  const res = analyzeMessageWithHistory("end 210", history, now);
  assert.equal(res.wasMasked, true);
  assert.equal(res.maskedText, `end ${MASK_TOKEN}`);
  assert.deepEqual(
    res.redactions.map((r) => ({ id: r.id, content: r.content })),
    [
      { id: "x1", content: `first part ${MASK_TOKEN}` },
      { id: "x2", content: `middle ${MASK_TOKEN}` },
    ],
  );
});

test("Layer 2B: does NOT trigger mixed split if earlier messages are older than 10 min", () => {
  const history: HistoryMessageInput[] = [
    { id: "x1", content: "first part 98765", messageType: "text", createdAt: minutesAgo(15) },
  ];
  const res = analyzeMessageWithHistory("end 43210", history, now);
  assert.equal(res.wasMasked, false);
  assert.equal(res.maskedText, "end 43210");
});

// --- Layer 3: Repeated template with changing numbers ---
test("Layer 3: masks repeated sentence template with changed numbers", () => {
  const history: HistoryMessageInput[] = [
    { id: "t1", content: "I am 98, meet at 76 pm", messageType: "text", createdAt: minutesAgo(2) },
  ];
  const res = analyzeMessageWithHistory("I am 54, meet at 32 pm", history, now);
  assert.equal(res.wasMasked, true);
  assert.equal(res.maskedText, `I am ${MASK_TOKEN}, meet at ${MASK_TOKEN} pm`);
  assert.deepEqual(res.redactions, [
    {
      id: "t1",
      content: `I am ${MASK_TOKEN}, meet at ${MASK_TOKEN} pm`,
      maskReason: "repeated_template",
    },
  ]);

  // 3rd repeat after earlier rows are already redacted should also be masked!
  const historyAfterRedact: HistoryMessageInput[] = [
    {
      id: "t1",
      content: `I am ${MASK_TOKEN}, meet at ${MASK_TOKEN} pm`,
      messageType: "text",
      createdAt: minutesAgo(2),
      metadata: { containsMaskedContact: true, maskReason: "repeated_template" },
    },
    {
      id: "t2",
      content: `I am ${MASK_TOKEN}, meet at ${MASK_TOKEN} pm`,
      messageType: "text",
      createdAt: minutesAgo(1),
      metadata: { containsMaskedContact: true, maskReason: "repeated_template" },
    },
  ];
  const res3 = analyzeMessageWithHistory("I am 10, meet at 20 pm", historyAfterRedact, now);
  assert.equal(res3.wasMasked, true);
  assert.equal(res3.maskedText, `I am ${MASK_TOKEN}, meet at ${MASK_TOKEN} pm`);
});

test("Layer 3: does NOT mask identical repeated message with exact same number", () => {
  const history: HistoryMessageInput[] = [
    { id: "s1", content: "I am 24, meet at 6 pm", messageType: "text", createdAt: minutesAgo(1) },
  ];
  const res = analyzeMessageWithHistory("I am 24, meet at 6 pm", history, now);
  assert.equal(res.wasMasked, false);
  assert.equal(res.maskedText, "I am 24, meet at 6 pm");
});

// --- History masking (old already-sent messages) & non-text untouched ---
test("History read masking: masks old phone numbers, split sequences, and preserves image URLs", () => {
  const rows = [
    {
      id: "h4",
      senderId: "u1",
      content: "https://res.cloudinary.com/demo/image/upload/v1766389123456/photo.jpg",
      messageType: "image",
      createdAt: minutesAgo(1),
    },
    {
      id: "h3",
      senderId: "u1",
      content: "43210",
      messageType: "text",
      createdAt: minutesAgo(2),
    },
    {
      id: "h2",
      senderId: "u1",
      content: "98765",
      messageType: "text",
      createdAt: minutesAgo(3),
    },
    {
      id: "h1",
      senderId: "u2",
      content: "My old number is 9988776655",
      messageType: "text",
      createdAt: hoursAgo(24),
    },
  ];

  const masked = maskConversationHistoryRows(rows);
  const byId = new Map(masked.map((r) => [r.id, r]));

  assert.equal(byId.get("h1")?.content, `My old number is ${MASK_TOKEN}`);
  assert.equal(byId.get("h2")?.content, MASK_TOKEN);
  assert.equal(byId.get("h3")?.content, MASK_TOKEN);
  assert.equal(
    byId.get("h4")?.content,
    "https://res.cloudinary.com/demo/image/upload/v1766389123456/photo.jpg",
  );
});

console.log("\nAll message masking tests passed!");
