export const MASK_TOKEN = "******";

export const DIGIT_ONLY_HISTORY_LIMIT = 20;
export const DIGIT_ONLY_THRESHOLD = 7;

export const MIXED_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
export const MIXED_HISTORY_LIMIT = 10;
export const MIXED_DIGIT_THRESHOLD = 10;

export const SINGLE_MESSAGE_PHONE_MIN_DIGITS = 7;

export type MaskReason =
  | "phone_number"
  | "split_digit_sequence"
  | "split_mixed_sequence"
  | "repeated_template";

export interface MaskTextResult {
  maskedText: string;
  wasMasked: boolean;
  reasons: MaskReason[];
}

export interface RedactedMessageUpdate {
  id: string;
  content: string;
  maskReason: MaskReason;
}

export interface HistoryMessageInput {
  id: string;
  content: string | null;
  messageType?: string;
  createdAt: Date;
  metadata?: unknown;
}

export interface AnalyzeMessageResult extends MaskTextResult {
  redactions: RedactedMessageUpdate[];
}

interface TextSpan {
  start: number;
  end: number;
}

interface DigitToken {
  kind: "digit";
  digits: string; // 1 char for normal digit/word, 2 for double, 3 for triple
  start: number;
  end: number;
  isAmbiguousOh?: boolean;
}

const NUMBER_WORDS: Record<string, string> = {
  zero: "0",
  oh: "0",
  o: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

const MULTIPLIER_WORDS: Record<string, number> = {
  double: 2,
  triple: 3,
};

const PHONE_SEPARATORS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  "-",
  "–",
  "—",
  ".",
  "_",
  "/",
  "(",
  ")",
  "+",
  ",",
  "\u00a0",
  "\u200b",
  "\u200c",
  "\u200d",
]);

/**
 * Maps ASCII, full-width, Devanagari, Telugu, and Arabic-Indic digit characters to ASCII '0'-'9'.
 */
function toAsciiDigit(char: string): string | null {
  const code = char.codePointAt(0);
  if (code === undefined) return null;

  // ASCII 0-9
  if (code >= 0x30 && code <= 0x39) return char;
  // Full-width ０-９
  if (code >= 0xff10 && code <= 0xff19) return String(code - 0xff10);
  // Devanagari ०-९
  if (code >= 0x0966 && code <= 0x096f) return String(code - 0x0966);
  // Telugu ౦-౯
  if (code >= 0x0c66 && code <= 0x0c6f) return String(code - 0x0c66);
  // Arabic-Indic ٠-٩
  if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
  // Extended Arabic-Indic ۰-۹
  if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
  // Mathematical bold/sans/monospace digits (e.g. 𝟎-𝟗)
  if (code >= 0x1d7ce && code <= 0x1d7ff) return String((code - 0x1d7ce) % 10);

  return null;
}

function isAsciiLetter(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isWordChar(char: string): boolean {
  return isAsciiLetter(char) || toAsciiDigit(char) !== null;
}

/**
 * Extracts digit tokens (ASCII, Unicode, emoji keycaps, English number words, double/triple).
 * Preserves exact UTF-16 [start, end) offsets into the original text.
 */
function tokenizeDigits(text: string): DigitToken[] {
  const tokens: DigitToken[] = [];
  let i = 0;

  while (i < text.length) {
    // 1. Emoji keycap digit (e.g. 9️⃣ or 9⃣)
    const ch = text[i];
    if (ch >= "0" && ch <= "9") {
      if (text[i + 1] === "\ufe0f" && text[i + 2] === "\u20e3") {
        tokens.push({ kind: "digit", digits: ch, start: i, end: i + 3 });
        i += 3;
        continue;
      }
      if (text[i + 1] === "\u20e3") {
        tokens.push({ kind: "digit", digits: ch, start: i, end: i + 2 });
        i += 2;
        continue;
      }
    }

    // 2. Single Unicode / ASCII digit (handle surrogate pairs like 𝟎-𝟗)
    const cp = text.codePointAt(i);
    if (cp !== undefined) {
      const charLen = cp > 0xffff ? 2 : 1;
      const fullChar = text.slice(i, i + charLen);
      const ascii = toAsciiDigit(fullChar);
      if (ascii !== null) {
        tokens.push({ kind: "digit", digits: ascii, start: i, end: i + charLen });
        i += charLen;
        continue;
      }
    }

    // 3. Word-based digits: "zero".."nine", "oh", "o", "double X", "triple X"
    const isAtWordStart = i === 0 || !isWordChar(text[i - 1]);
    if (isAtWordStart && isAsciiLetter(ch)) {
      let end = i;
      while (end < text.length && isAsciiLetter(text[end])) {
        end++;
      }
      const isAtWordEnd = end === text.length || !isWordChar(text[end]);
      const word = text.slice(i, end).toLowerCase();

      if (isAtWordEnd && word in MULTIPLIER_WORDS) {
        // Look ahead past spaces/hyphens for a digit or number word
        let nextPos = end;
        while (nextPos < text.length && (text[nextPos] === " " || text[nextPos] === "-")) {
          nextPos++;
        }
        const count = MULTIPLIER_WORDS[word];
        let nextEnd = nextPos;
        while (nextEnd < text.length && isAsciiLetter(text[nextEnd])) {
          nextEnd++;
        }
        const nextWord = text.slice(nextPos, nextEnd).toLowerCase();
        const nextAtEnd = nextEnd === text.length || !isWordChar(text[nextEnd]);

        if (nextAtEnd && nextWord in NUMBER_WORDS && nextWord !== "o") {
          tokens.push({
            kind: "digit",
            digits: NUMBER_WORDS[nextWord].repeat(count),
            start: i,
            end: nextEnd,
          });
          i = nextEnd;
          continue;
        }

        const nextCp = text.codePointAt(nextPos);
        if (nextCp !== undefined) {
          const nextCharLen = nextCp > 0xffff ? 2 : 1;
          const nextAscii = toAsciiDigit(text.slice(nextPos, nextPos + nextCharLen));
          const afterDigitPos = nextPos + nextCharLen;
          const afterIsBoundary =
            afterDigitPos >= text.length ||
            (!isAsciiLetter(text[afterDigitPos]) &&
              toAsciiDigit(text.slice(afterDigitPos, afterDigitPos + 1)) === null);
          if (nextAscii !== null && afterIsBoundary) {
            tokens.push({
              kind: "digit",
              digits: nextAscii.repeat(count),
              start: i,
              end: afterDigitPos,
            });
            i = afterDigitPos;
            continue;
          }
        }
      }

      if (isAtWordEnd && word in NUMBER_WORDS) {
        tokens.push({
          kind: "digit",
          digits: NUMBER_WORDS[word],
          start: i,
          end,
          isAmbiguousOh: word === "oh" || word === "o",
        });
        i = end;
        continue;
      }

      i = end;
      continue;
    }

    i += cp !== undefined && cp > 0xffff ? 2 : 1;
  }

  return tokens;
}

function isOnlyPhoneSeparators(slice: string): boolean {
  for (let i = 0; i < slice.length; i++) {
    if (!PHONE_SEPARATORS.has(slice[i])) {
      return false;
    }
  }
  return true;
}

interface DigitRun {
  tokens: DigitToken[];
  digits: string;
  start: number;
  end: number;
}

function groupDigitRuns(text: string, tokens: DigitToken[]): DigitRun[] {
  if (tokens.length === 0) return [];

  const runs: DigitRun[] = [];
  let current: DigitToken[] = [tokens[0]];

  for (let i = 1; i < tokens.length; i++) {
    const prev = current[current.length - 1];
    const next = tokens[i];
    const between = text.slice(prev.end, next.start);

    if (isOnlyPhoneSeparators(between)) {
      current.push(next);
    } else {
      runs.push(finalizeRun(text, current));
      current = [next];
    }
  }
  runs.push(finalizeRun(text, current));
  return runs;
}

function finalizeRun(text: string, tokens: DigitToken[]): DigitRun {
  // Trim leading/trailing ambiguous "oh"/"o" so words like "oh 9876543210" keep "oh"
  let startIdx = 0;
  let endIdx = tokens.length - 1;
  const nonOhCount = tokens.filter((t) => !t.isAmbiguousOh).length;

  // If the entire run is just "oh"/"o", keep it as 0-length non-phone
  if (nonOhCount === 0) {
    return {
      tokens: [],
      digits: "",
      start: tokens[0].start,
      end: tokens[0].start,
    };
  }

  while (startIdx < endIdx && tokens[startIdx].isAmbiguousOh && nonOhCount < 3) {
    startIdx++;
  }
  while (endIdx > startIdx && tokens[endIdx].isAmbiguousOh && nonOhCount < 3) {
    endIdx--;
  }

  const sliced = tokens.slice(startIdx, endIdx + 1);
  let spanStart = sliced[0].start;
  let spanEnd = sliced[sliced.length - 1].end;

  // Include immediate leading '+' (e.g. "+91 98765 43210")
  if (spanStart > 0 && text[spanStart - 1] === "+") {
    spanStart--;
  }

  // Include balanced leading '(' only if a ')' appears inside the run (e.g. "(987) 654-3210")
  if (spanStart > 0 && text[spanStart - 1] === "(" && text.slice(spanStart, spanEnd).includes(")")) {
    spanStart--;
  }

  return {
    tokens: sliced,
    digits: sliced.map((t) => t.digits).join(""),
    start: spanStart,
    end: spanEnd,
  };
}

function applySpanReplacements(text: string, spans: TextSpan[]): string {
  if (spans.length === 0) return text;

  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged: TextSpan[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }

  let result = "";
  let cursor = 0;
  for (const span of merged) {
    result += text.slice(cursor, span.start) + MASK_TOKEN;
    cursor = span.end;
  }
  result += text.slice(cursor);
  return result;
}

/**
 * Counts unmasked digit characters (ASCII, Unicode, emoji keycaps, unambiguous number words).
 */
export function countMessageDigits(text: string): number {
  const tokens = tokenizeDigits(text);
  let total = 0;
  const nonOhCount = tokens.filter((t) => !t.isAmbiguousOh).length;
  for (const t of tokens) {
    if (t.isAmbiguousOh && nonOhCount < 2) continue;
    total += t.digits.length;
  }
  return total;
}

/**
 * Returns true if the message consists only of digits / number words / emoji digits
 * and optional phone separators/emojis (no other letters or words).
 */
export function isDigitOnlyMessage(text: string): boolean {
  const tokens = tokenizeDigits(text);
  const nonOhTokens = tokens.filter((t) => !t.isAmbiguousOh);
  if (nonOhTokens.length === 0) return false;

  // Mask out recognized digit tokens and check if any letters remain
  let remainder = "";
  let cursor = 0;
  for (const token of tokens) {
    if (token.isAmbiguousOh && nonOhTokens.length === 0) continue;
    remainder += text.slice(cursor, token.start);
    cursor = token.end;
  }
  remainder += text.slice(cursor);

  // If any Unicode letter remains outside the recognized number words, it's not digit-only
  if (/\p{L}/u.test(remainder)) {
    return false;
  }
  return true;
}

/**
 * Layer 1: Masks phone numbers (7+ digits, formatted with separators, +country code,
 * emoji digits, Unicode digits, or English number words) while preserving surrounding text.
 */
export function maskPhoneNumbersInText(text: string): MaskTextResult {
  if (!text) {
    return { maskedText: text, wasMasked: false, reasons: [] };
  }

  const tokens = tokenizeDigits(text);
  const runs = groupDigitRuns(text, tokens);
  const spansToMask: TextSpan[] = [];

  for (const run of runs) {
    if (run.digits.length >= SINGLE_MESSAGE_PHONE_MIN_DIGITS) {
      spansToMask.push({ start: run.start, end: run.end });
    }
  }

  if (spansToMask.length === 0) {
    return { maskedText: text, wasMasked: false, reasons: [] };
  }

  return {
    maskedText: applySpanReplacements(text, spansToMask),
    wasMasked: true,
    reasons: ["phone_number"],
  };
}

/**
 * Masks every unmasked number / digit run in a message (used for Layers 2 & 3 redaction).
 */
export function maskAllNumberSpans(text: string): MaskTextResult {
  if (!text) {
    return { maskedText: text, wasMasked: false, reasons: [] };
  }

  const tokens = tokenizeDigits(text);
  const runs = groupDigitRuns(text, tokens).filter((r) => r.digits.length > 0);
  if (runs.length === 0) {
    return { maskedText: text, wasMasked: false, reasons: [] };
  }

  const spans = runs.map((r) => ({ start: r.start, end: r.end }));
  const maskedText = applySpanReplacements(text, spans);
  return {
    maskedText,
    wasMasked: maskedText !== text,
    reasons: [],
  };
}

interface MessageTemplateInfo {
  template: string;
  digitSignature: string;
}

/**
 * Normalizes a mixed text+number message into a template (numbers -> <NUM>)
 * so repeated messages with changed numbers can be detected (Layer 3).
 */
export function getMessageTemplate(text: string): MessageTemplateInfo | null {
  if (!text || isDigitOnlyMessage(text)) return null;

  const tokens = tokenizeDigits(text);
  const runs = groupDigitRuns(text, tokens).filter((r) => r.digits.length > 0);
  if (runs.length === 0) return null;

  let replaced = "";
  let cursor = 0;
  for (const run of runs) {
    replaced += text.slice(cursor, run.start) + " <NUM> ";
    cursor = run.end;
  }
  replaced += text.slice(cursor);

  const normalized = replaced
    .toLowerCase()
    .replace(/\*{4,}/g, " <num> ")
    .replace(/[^\p{L}<>\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Require at least one real word outside <num>
  const wordsOutsideNum = normalized
    .split(" ")
    .filter((w) => w && w !== "<num>");
  if (wordsOutsideNum.length === 0) return null;

  return {
    template: normalized,
    digitSignature: runs.map((r) => r.digits).join("|"),
  };
}

function getNormalizedTemplateForComparison(text: string): string | null {
  if (!text) return null;
  const direct = getMessageTemplate(text);
  if (direct) return direct.template;

  // Handle already-redacted messages containing ******
  if (!text.includes(MASK_TOKEN)) return null;
  const normalized = text
    .toLowerCase()
    .replaceAll(MASK_TOKEN, " <num> ")
    .replace(/[^\p{L}<>\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const wordsOutsideNum = normalized
    .split(" ")
    .filter((w) => w && w !== "<num>");
  if (wordsOutsideNum.length === 0) return null;
  return normalized;
}

function getMetadataMaskReason(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const reason = (metadata as Record<string, unknown>).maskReason;
  return typeof reason === "string" ? reason : undefined;
}

/**
 * Full 3-layer masking analyzer for a newly sent text message against the sender's
 * recent text messages (ordered oldest -> newest).
 */
export function analyzeMessageWithHistory(
  newText: string,
  recentSenderMessages: HistoryMessageInput[],
  now: Date = new Date(),
): AnalyzeMessageResult {
  const layer1 = maskPhoneNumbersInText(newText);
  let currentText = layer1.maskedText;
  const reasons = new Set<MaskReason>(layer1.reasons);
  const redactionMap = new Map<string, RedactedMessageUpdate>();

  const registerRedaction = (msg: HistoryMessageInput, maskReason: MaskReason) => {
    if (!msg.content) return;
    const redacted = maskAllNumberSpans(msg.content);
    if (redacted.wasMasked && redacted.maskedText !== msg.content) {
      redactionMap.set(msg.id, {
        id: msg.id,
        content: redacted.maskedText,
        maskReason,
      });
    }
  };

  const textHistory = recentSenderMessages.filter(
    (m) => (m.messageType ?? "text") === "text" && typeof m.content === "string",
  );

  // Layer 2A: Split digit-only messages across last 20 messages (NO time limit)
  if (isDigitOnlyMessage(currentText)) {
    const recent20 = textHistory.slice(-DIGIT_ONLY_HISTORY_LIMIT);
    const earlierDigitOnly = recent20.filter(
      (m) => m.content && isDigitOnlyMessage(m.content),
    );
    const currentDigits = countMessageDigits(currentText);
    const earlierDigits = earlierDigitOnly.reduce(
      (sum, m) => sum + countMessageDigits(m.content || ""),
      0,
    );

    if (currentDigits + earlierDigits >= DIGIT_ONLY_THRESHOLD) {
      const masked = maskAllNumberSpans(currentText);
      if (masked.wasMasked) {
        currentText = masked.maskedText;
        reasons.add("split_digit_sequence");
      }
      for (const prev of earlierDigitOnly) {
        registerRedaction(prev, "split_digit_sequence");
      }
    }
  }

  // Filter 10-minute / last-10 window for Layers 2B and 3
  const nowMs = now.getTime();
  const windowMessages = textHistory
    .filter((m) => nowMs - new Date(m.createdAt).getTime() <= MIXED_WINDOW_MS)
    .slice(-MIXED_HISTORY_LIMIT);

  // Layer 2B: Mixed text+number split messages within 10 minutes (total >= 10 digits)
  const currentUnmaskedDigits = countMessageDigits(currentText);
  if (currentUnmaskedDigits > 0) {
    const earlierWithDigits = windowMessages.filter(
      (m) => m.content && countMessageDigits(m.content) > 0,
    );
    const earlierMixedDigits = earlierWithDigits.reduce(
      (sum, m) => sum + countMessageDigits(m.content || ""),
      0,
    );

    if (currentUnmaskedDigits + earlierMixedDigits >= MIXED_DIGIT_THRESHOLD) {
      const masked = maskAllNumberSpans(currentText);
      if (masked.wasMasked) {
        currentText = masked.maskedText;
        reasons.add("split_mixed_sequence");
      }
      for (const prev of earlierWithDigits) {
        registerRedaction(prev, "split_mixed_sequence");
      }
    }
  }

  // Layer 3: Repeated template with changing numbers within 10 minutes (>= 2 total messages)
  const newTemplate = getMessageTemplate(currentText);
  if (newTemplate) {
    const matchingEarlier = windowMessages.filter((m) => {
      if (!m.content) return false;
      const prevTemplate = getMessageTemplate(m.content);
      if (prevTemplate) {
        return (
          prevTemplate.template === newTemplate.template &&
          prevTemplate.digitSignature !== newTemplate.digitSignature
        );
      }
      // Also catch 3rd+ repeats where the earlier message was already redacted by Layer 3
      if (getMetadataMaskReason(m.metadata) === "repeated_template") {
        return (
          getNormalizedTemplateForComparison(m.content) === newTemplate.template
        );
      }
      return false;
    });

    if (matchingEarlier.length >= 1) {
      const masked = maskAllNumberSpans(currentText);
      if (masked.wasMasked) {
        currentText = masked.maskedText;
        reasons.add("repeated_template");
      }
      for (const prev of matchingEarlier) {
        registerRedaction(prev, "repeated_template");
      }
    }
  }

  return {
    maskedText: currentText,
    wasMasked: currentText !== newText,
    reasons: Array.from(reasons),
    redactions: Array.from(redactionMap.values()),
  };
}

/**
 * Applies all 3 layers in memory to existing conversation history rows (oldest -> newest)
 * so old already-sent messages are masked on read without requiring a database migration.
 */
export function maskConversationHistoryRows<
  T extends {
    id: string;
    senderId: string;
    content: string | null;
    messageType?: string;
    createdAt: Date;
    metadata?: unknown;
  },
>(rows: T[]): T[] {
  // Work chronologically (oldest -> newest)
  const sorted = [...rows].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  const bySender = new Map<string, HistoryMessageInput[]>();
  const maskedContentById = new Map<string, string>();
  const maskReasonById = new Map<string, MaskReason>();

  for (const row of sorted) {
    if ((row.messageType ?? "text") !== "text" || !row.content) {
      continue;
    }

    const senderHistory = bySender.get(row.senderId) ?? [];
    const analysis = analyzeMessageWithHistory(
      row.content,
      senderHistory,
      new Date(row.createdAt),
    );

    maskedContentById.set(row.id, analysis.maskedText);
    if (analysis.wasMasked && analysis.reasons.length > 0) {
      maskReasonById.set(row.id, analysis.reasons[0]);
    }

    for (const redaction of analysis.redactions) {
      maskedContentById.set(redaction.id, redaction.content);
      maskReasonById.set(redaction.id, redaction.maskReason);
      const historyItem = senderHistory.find((item) => item.id === redaction.id);
      if (historyItem) {
        historyItem.content = redaction.content;
        historyItem.metadata = {
          ...(typeof historyItem.metadata === "object" && historyItem.metadata
            ? (historyItem.metadata as Record<string, unknown>)
            : {}),
          containsMaskedContact: true,
          maskReason: redaction.maskReason,
        };
      }
    }

    const nextMeta =
      analysis.wasMasked
        ? {
            ...(typeof row.metadata === "object" && row.metadata
              ? (row.metadata as Record<string, unknown>)
              : {}),
            containsMaskedContact: true,
            maskReason: analysis.reasons[0],
          }
        : row.metadata;

    senderHistory.push({
      id: row.id,
      content: analysis.maskedText,
      messageType: row.messageType,
      createdAt: new Date(row.createdAt),
      metadata: nextMeta,
    });
    bySender.set(row.senderId, senderHistory);
  }

  return rows.map((row) => {
    if ((row.messageType ?? "text") !== "text" || !row.content) {
      return row;
    }
    const maskedContent = maskedContentById.get(row.id) ?? row.content;
    const maskReason = maskReasonById.get(row.id);
    if (!maskReason) {
      return maskedContent === row.content ? row : { ...row, content: maskedContent };
    }
    const baseMeta =
      typeof row.metadata === "object" && row.metadata
        ? (row.metadata as Record<string, unknown>)
        : {};
    return {
      ...row,
      content: maskedContent,
      metadata: {
        ...baseMeta,
        containsMaskedContact: true,
        maskReason,
      },
    };
  });
}
