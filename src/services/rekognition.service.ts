import {
  RekognitionClient,
  CompareFacesCommand,
  DetectTextCommand,
  DetectLabelsCommand,
  DetectFacesCommand,
} from "@aws-sdk/client-rekognition";
import {
  formatDisplayDob,
  isAtLeastAge,
  parseCalendarDate,
} from "../utils/trustScore";

export interface FaceComparisonResult {
  isMatch: boolean;
  similarity: number;
  provider: "aws_rekognition";
  error?: string;
}

export interface DocumentTextCheckResult {
  isValidDocument: boolean;
  detectedType:
  | "AADHAAR"
  | "PAN"
  | "PASSPORT"
  | "DRIVING_LICENSE"
  | "VOTER_ID"
  | "RATION_CARD"
  | "STUDENT_ID"
  | "UNSUPPORTED"
  | "UNKNOWN";
  error?: string;
}

export interface GenderVerificationResult {
  isMatch: boolean;
  detectedGender?: "Male" | "Female";
  confidence?: number;
  source?: "selfie" | "document_text" | "document_face";
  error?: string;
}

export interface AiDetectionResult {
  isAiGenerated: boolean;
  reason?: string;
}

export interface ScreenSpoofDetectionResult {
  isSpoof: boolean;
  reason?: string;
  code?: string;
  detectedLabels?: string[];
}

export interface SelfieAnalysisResult {
  valid: boolean;
  error?: string;
  code?: string;
}

export interface DocumentAnalysisResult {
  valid: boolean;
  detectedType?: DocumentTextCheckResult["detectedType"];
  detectedDob?: string;
  error?: string;
  code?: string;
}

export interface DocumentDobVerificationResult {
  valid: boolean;
  detectedDob?: string;
  detectedYob?: number;
  code?: "UNDERAGE_RESTRICTED" | "KYC_DOB_MISMATCH" | "KYC_DOB_UNREADABLE";
  error?: string;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function toNormalizedCalendarIso(
  year: number,
  month: number,
  day: number,
  referenceDate: Date,
): string | null {
  if (year < 1920 || year > referenceDate.getFullYear()) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return parseCalendarDate(iso) ? iso : null;
}

/**
 * Extract and verify the Government ID Date of Birth against the profile DOB and 18+ age requirement.
 */
export function verifyDocumentDobFromText(
  rawText: string,
  expectedDob?: string | null,
  referenceDate: Date = new Date(),
): DocumentDobVerificationResult {
  const normalizedText = rawText.toLowerCase();
  const explicitDobCandidates: string[] = [];
  const neutralDateCandidates: string[] = [];

  const DOB_CONTEXT_REGEX =
    /(?:dob|d\.o\.b|date\s*of\s*birth|birth|yob|जन्म|పుట్టిన)/i;
  const NON_DOB_CONTEXT_REGEX =
    /(?:issue|issued|valid|validity|expiry|expires|exp\b|download|printed|print\b|enrol|enrollment|updated)/i;

  const pushMatch = (iso: string | null, matchIndex: number) => {
    if (!iso) return;
    const windowStart = Math.max(0, matchIndex - 45);
    const contextBefore = normalizedText.slice(windowStart, matchIndex);
    // Use the closest label cue in the preceding window
    const dobMatches = [...contextBefore.matchAll(new RegExp(DOB_CONTEXT_REGEX.source, "gi"))];
    const nonDobMatches = [...contextBefore.matchAll(new RegExp(NON_DOB_CONTEXT_REGEX.source, "gi"))];
    const lastDobIdx = dobMatches.length ? (dobMatches[dobMatches.length - 1].index ?? -1) : -1;
    const lastNonDobIdx = nonDobMatches.length ? (nonDobMatches[nonDobMatches.length - 1].index ?? -1) : -1;

    if (lastNonDobIdx > lastDobIdx) {
      return;
    }
    if (lastDobIdx >= 0) {
      if (!explicitDobCandidates.includes(iso)) explicitDobCandidates.push(iso);
    } else if (!neutralDateCandidates.includes(iso)) {
      neutralDateCandidates.push(iso);
    }
  };

  // Pattern 1: DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY
  const dmyRegex = /\b(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*((?:19|20)\d{2})\b/g;
  for (const m of normalizedText.matchAll(dmyRegex)) {
    const day = Number.parseInt(m[1], 10);
    const month = Number.parseInt(m[2], 10);
    const year = Number.parseInt(m[3], 10);
    pushMatch(toNormalizedCalendarIso(year, month, day, referenceDate), m.index ?? 0);
  }

  // Pattern 2: YYYY-MM-DD or YYYY/MM/DD
  const ymdRegex = /\b((?:19|20)\d{2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\b/g;
  for (const m of normalizedText.matchAll(ymdRegex)) {
    const year = Number.parseInt(m[1], 10);
    const month = Number.parseInt(m[2], 10);
    const day = Number.parseInt(m[3], 10);
    pushMatch(toNormalizedCalendarIso(year, month, day, referenceDate), m.index ?? 0);
  }

  // Pattern 3: DD MMM YYYY (e.g., 15 JUN 2000, 15-Jun-2000)
  const namedMonthRegex =
    /\b(\d{1,2})[\s\-\/]+(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)[\s\-\/,]+((?:19|20)\d{2})\b/gi;
  for (const m of normalizedText.matchAll(namedMonthRegex)) {
    const day = Number.parseInt(m[1], 10);
    const month = MONTH_NAME_MAP[m[2].toLowerCase()] ?? 0;
    const year = Number.parseInt(m[3], 10);
    pushMatch(toNormalizedCalendarIso(year, month, day, referenceDate), m.index ?? 0);
  }

  const dobPool =
    explicitDobCandidates.length > 0 ? explicitDobCandidates : neutralDateCandidates;

  const expectedParts = parseCalendarDate(expectedDob);
  const expectedIso = expectedParts
    ? `${expectedParts.year}-${String(expectedParts.month).padStart(2, "0")}-${String(expectedParts.day).padStart(2, "0")}`
    : null;

  if (dobPool.length > 0) {
    // Reject immediately if the matched/primary ID DOB is under 18
    const matchedDocDob = expectedIso && dobPool.includes(expectedIso) ? expectedIso : null;
    if (matchedDocDob && !isAtLeastAge(matchedDocDob, 18, referenceDate)) {
      return {
        valid: false,
        detectedDob: matchedDocDob,
        code: "UNDERAGE_RESTRICTED",
        error:
          "This app is restricted for you. You must be 18 years or older to use Crushzo.",
      };
    }

    if (!matchedDocDob) {
      const firstDocDob = dobPool[0];
      if (!isAtLeastAge(firstDocDob, 18, referenceDate) && explicitDobCandidates.length > 0) {
        return {
          valid: false,
          detectedDob: firstDocDob,
          code: "UNDERAGE_RESTRICTED",
          error:
            "This app is restricted for you. You must be 18 years or older to use Crushzo.",
        };
      }
      if (dobPool.length === 1 && !isAtLeastAge(firstDocDob, 18, referenceDate)) {
        return {
          valid: false,
          detectedDob: firstDocDob,
          code: "UNDERAGE_RESTRICTED",
          error:
            "This app is restricted for you. You must be 18 years or older to use Crushzo.",
        };
      }
      if (expectedIso) {
        return {
          valid: false,
          detectedDob: firstDocDob,
          code: "KYC_DOB_MISMATCH",
          error: `Date of birth mismatch: Your profile date of birth (${formatDisplayDob(expectedIso)}) does not match the date of birth on your Government ID (${formatDisplayDob(firstDocDob)}). Please enter the exact date of birth shown on your Government ID or upload the correct Government ID.`,
        };
      }
    }

    const verifiedDob = matchedDocDob || dobPool[0];
    if (!isAtLeastAge(verifiedDob, 18, referenceDate)) {
      return {
        valid: false,
        detectedDob: verifiedDob,
        code: "UNDERAGE_RESTRICTED",
        error:
          "This app is restricted for you. You must be 18 years or older to use Crushzo.",
      };
    }

    return { valid: true, detectedDob: verifiedDob };
  }

  // Fallback for older Aadhaar cards showing only Year of Birth (YOB)
  const yobMatch = /\b(?:year\s*of\s*birth|yob)\s*[:\-]?\s*((?:19|20)\d{2})\b/i.exec(
    normalizedText,
  );
  if (yobMatch) {
    const docYob = Number.parseInt(yobMatch[1], 10);
    const maxAllowedYobFor18 = referenceDate.getFullYear() - 18;
    if (docYob > maxAllowedYobFor18) {
      return {
        valid: false,
        detectedYob: docYob,
        code: "UNDERAGE_RESTRICTED",
        error:
          "This app is restricted for you. You must be 18 years or older to use Crushzo.",
      };
    }
    if (expectedParts && expectedParts.year !== docYob) {
      return {
        valid: false,
        detectedYob: docYob,
        code: "KYC_DOB_MISMATCH",
        error: `Date of birth mismatch: Your profile birth year (${expectedParts.year}) does not match the Year of Birth on your Government ID (${docYob}). Please enter the exact date of birth shown on your Government ID or upload the correct Government ID.`,
      };
    }
    if (expectedIso && !isAtLeastAge(expectedIso, 18, referenceDate)) {
      return {
        valid: false,
        detectedYob: docYob,
        code: "UNDERAGE_RESTRICTED",
        error:
          "This app is restricted for you. You must be 18 years or older to use Crushzo.",
      };
    }
    return { valid: true, detectedYob: docYob };
  }

  return {
    valid: false,
    code: "KYC_DOB_UNREADABLE",
    error:
      "Unable to read the Date of Birth from your Government ID. Please upload a clear, well-lit photo where your full Date of Birth is visible.",
  };
}

const AI_KEYWORDS = [
  "midjourney",
  "dall-e",
  "dalle",
  "stable diffusion",
  "stablediffusion",
  "comfyui",
  "automatic1111",
  "novelai",
  "leonardo.ai",
  "leonardo ai",
  "bing image creator",
  "adobe firefly",
  "c2pa.actions.c2pa.created.generative",
  "c2pa",
  "flux.1",
  "black forest labs",
  "civitai",
  "faceapp",
  "negative prompt:",
];

const SYNTHETIC_LABELS = new Set([
  "digital art",
  "illustration",
  "drawing",
  "cartoon",
  "anime",
  "cgi",
  "animation",
  "animated",
  "graphic novel",
  "artificial intelligence",
  "avatar",
  "sketch",
  "clip art",
  "painting",
]);

const SCREEN_LABELS = new Set([
  "screen",
  "monitor",
  "computer monitor",
  "display",
  "digital display",
  "cell phone",
  "mobile phone",
  "smartphone",
  "phone",
  "tablet computer",
  "laptop",
  "computer",
  "electronics",
  "television",
  "tv",
  "picture frame",
]);

export class RekognitionService {
  private static cachedClient: RekognitionClient | null = null;
  private static cachedConfigKey = "";

  private static get client(): RekognitionClient {
    const region = process.env.AWS_REGION?.trim() || "ap-south-1";
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim() || "";
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim() || "";
    const configKey = `${region}:${accessKeyId}:${secretAccessKey}`;
    if (!this.cachedClient || this.cachedConfigKey !== configKey) {
      this.cachedClient = new RekognitionClient({
        region,
        credentials: { accessKeyId, secretAccessKey },
      });
      this.cachedConfigKey = configKey;
    }
    return this.cachedClient;
  }

  private static get threshold(): number {
    const raw = process.env.AWS_REKOGNITION_MIN_CONFIDENCE;
    return raw ? Number.parseFloat(raw) || 80 : 80;
  }

  public static isConfigured(): boolean {
    return Boolean(
      process.env.AWS_ACCESS_KEY_ID?.trim() &&
      process.env.AWS_SECRET_ACCESS_KEY?.trim(),
    );
  }

  private static hasAiMetadataKeyword(imageBuffer: Buffer): boolean {
    try {
      const headerLength = Math.min(imageBuffer.length, 64 * 1024);
      const footerLength = Math.min(imageBuffer.length, 64 * 1024);
      const head = imageBuffer.toString("binary", 0, headerLength).toLowerCase();
      const tail = imageBuffer
        .toString("binary", Math.max(0, imageBuffer.length - footerLength))
        .toLowerCase();
      const combined = `${head} ${tail}`;
      for (const kw of AI_KEYWORDS) {
        if (combined.includes(kw)) {
          console.warn(
            `⚠️ [AI Detection] Found generator keyword in metadata: "${kw}"`,
          );
          return true;
        }
      }
    } catch {
      // Ignore metadata decode errors
    }
    return false;
  }

  private static hasSyntheticLabel(
    labels: Array<{ Name?: string; Confidence?: number }>,
  ): boolean {
    for (const label of labels) {
      const name = (label.Name || "").toLowerCase();
      const conf = label.Confidence || 0;
      if (SYNTHETIC_LABELS.has(name) && conf >= 75) {
        console.warn(
          `⚠️ [AI Detection] AWS flagged synthetic/non-photographic label: "${label.Name}" (${conf.toFixed(1)}%)`,
        );
        return true;
      }
    }
    return false;
  }

  private static evaluateDocumentText(
    textLines: string,
    expectedType: string,
  ): DocumentTextCheckResult {
    // 1. Aadhaar Card markers
    const isAadhaar =
      textLines.includes("aadhaar") ||
      textLines.includes("aadhar") ||
      textLines.includes("unique identification") ||
      textLines.includes("uidai") ||
      textLines.includes("मेरा आधार") ||
      textLines.includes("enrolment no") ||
      textLines.includes("enrollment no") ||
      (/\b\d{4}\s\d{4}\s\d{4}\b/.test(textLines) &&
        (textLines.includes("government") ||
          textLines.includes("govt") ||
          textLines.includes("india") ||
          textLines.includes("dob") ||
          textLines.includes("male") ||
          textLines.includes("female")));

    // 2. PAN Card markers
    const isPan =
      textLines.includes("income tax") ||
      textLines.includes("permanent account") ||
      textLines.includes("pan number") ||
      /\b[a-z]{5}\d{4}[a-z]\b/i.test(textLines) ||
      (textLines.includes("govt. of india") &&
        textLines.includes("father's name"));

    // 3. Passport markers
    const isPassport =
      textLines.includes("passport") ||
      textLines.includes("passeport") ||
      textLines.includes("republic of india") ||
      (textLines.includes("country code") &&
        textLines.includes("nationality")) ||
      /p<ind/i.test(textLines) ||
      /p<[a-z]{3}/i.test(textLines) ||
      textLines.includes("<<<<<");

    // 4. Driving License markers
    const isDrivingLicense =
      textLines.includes("driving licence") ||
      textLines.includes("driving license") ||
      textLines.includes("motor vehicles act") ||
      textLines.includes("transport department") ||
      textLines.includes("licencing authority") ||
      textLines.includes("licensing authority") ||
      textLines.includes("authorisation to drive") ||
      textLines.includes("driving permit") ||
      /\bdl\s*no\b/i.test(textLines) ||
      /\bd\.l\.\s*no\b/i.test(textLines);

    // 5. Unsupported Government ID markers
    const isVoterId =
      textLines.includes("election commission") ||
      textLines.includes("elector photo identity") ||
      textLines.includes("voter") ||
      textLines.includes("निर्वाचन आयोग") ||
      /\bepic\s*no\b/i.test(textLines) ||
      /\bepic\b/i.test(textLines);

    const isRationCard =
      textLines.includes("ration card") ||
      textLines.includes("खाद्य एवं रसद") ||
      textLines.includes("food & civil supplies") ||
      textLines.includes("consumer affairs, food");

    const isStudentOrWorkId =
      textLines.includes("student id") ||
      textLines.includes("student identity") ||
      textLines.includes("hall ticket") ||
      textLines.includes("college id") ||
      textLines.includes("employee id") ||
      textLines.includes("staff id");

    const isVehicleRc =
      textLines.includes("registration certificate") ||
      textLines.includes("chassis no") ||
      textLines.includes("engine no");

    const normExpected = expectedType.toLowerCase().trim();
    let expectedCategory:
      | "AADHAAR"
      | "PAN"
      | "PASSPORT"
      | "DRIVING_LICENSE"
      | "UNKNOWN" = "UNKNOWN";
    let expectedLabel = expectedType;

    if (normExpected.includes("aadhaar") || normExpected.includes("aadhar")) {
      expectedCategory = "AADHAAR";
      expectedLabel = "Aadhaar Card";
    } else if (normExpected.includes("pan")) {
      expectedCategory = "PAN";
      expectedLabel = "PAN Card";
    } else if (normExpected.includes("passport")) {
      expectedCategory = "PASSPORT";
      expectedLabel = "Passport";
    } else if (
      normExpected.includes("driving") ||
      normExpected.includes("licen") ||
      normExpected === "dl"
    ) {
      expectedCategory = "DRIVING_LICENSE";
      expectedLabel = "Driving License";
    }

    if (isVoterId) {
      return {
        isValidDocument: false,
        detectedType: "VOTER_ID",
        error: `Unsupported Document: Voter ID is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
      };
    }

    if (isRationCard) {
      return {
        isValidDocument: false,
        detectedType: "RATION_CARD",
        error: `Unsupported Document: Ration Card is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
      };
    }

    if (isStudentOrWorkId) {
      return {
        isValidDocument: false,
        detectedType: "STUDENT_ID",
        error: `Unsupported Document: Student/Employee ID is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
      };
    }

    if (isVehicleRc) {
      return {
        isValidDocument: false,
        detectedType: "UNSUPPORTED",
        error: `Unsupported Document: Vehicle Registration Certificate (RC) is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
      };
    }

    let detectedCategory:
      | "AADHAAR"
      | "PAN"
      | "PASSPORT"
      | "DRIVING_LICENSE"
      | null = null;
    let detectedLabel = "";

    if (isAadhaar) {
      detectedCategory = "AADHAAR";
      detectedLabel = "Aadhaar Card";
    } else if (isPan) {
      detectedCategory = "PAN";
      detectedLabel = "PAN Card";
    } else if (isPassport) {
      detectedCategory = "PASSPORT";
      detectedLabel = "Passport";
    } else if (isDrivingLicense) {
      detectedCategory = "DRIVING_LICENSE";
      detectedLabel = "Driving License";
    }

    if (
      detectedCategory &&
      expectedCategory !== "UNKNOWN" &&
      detectedCategory !== expectedCategory
    ) {
      return {
        isValidDocument: false,
        detectedType: detectedCategory,
        error: `Document Mismatch: You selected ${expectedLabel}, but uploaded a ${detectedLabel} photo. Please upload your selected Government ID (${expectedLabel}).`,
      };
    }

    if (expectedCategory === "AADHAAR" && !isAadhaar) {
      return {
        isValidDocument: false,
        detectedType: "UNKNOWN",
        error:
          "Please upload your selected Government ID (Aadhaar Card). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.",
      };
    }

    if (expectedCategory === "PAN" && !isPan) {
      return {
        isValidDocument: false,
        detectedType: "UNKNOWN",
        error:
          "Please upload your selected Government ID (PAN Card). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.",
      };
    }

    if (expectedCategory === "PASSPORT" && !isPassport) {
      return {
        isValidDocument: false,
        detectedType: "UNKNOWN",
        error:
          "Please upload your selected Government ID (Passport). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.",
      };
    }

    if (expectedCategory === "DRIVING_LICENSE" && !isDrivingLicense) {
      return {
        isValidDocument: false,
        detectedType: "UNKNOWN",
        error:
          "Please upload your selected Government ID (Driving License). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.",
      };
    }

    if (!detectedCategory && textLines.length < 10) {
      return {
        isValidDocument: false,
        detectedType: "UNKNOWN",
        error: `Unable to read document details. Please upload a clear, legible photo of your selected Government ID (${expectedLabel}).`,
      };
    }

    return {
      isValidDocument: true,
      detectedType: detectedCategory || "UNKNOWN",
    };
  }

  private static extractGenderFromDocumentText(
    textLines: string,
  ): "Male" | "Female" | null {
    if (
      textLines.includes("female") ||
      textLines.includes("महिला") ||
      textLines.includes("sex: f") ||
      textLines.includes("sex : f") ||
      textLines.includes("gender: f") ||
      /\bsex\s+f\b/i.test(textLines)
    ) {
      return "Female";
    }
    if (
      textLines.includes("male") ||
      textLines.includes("पुरुष") ||
      textLines.includes("sex: m") ||
      textLines.includes("sex : m") ||
      textLines.includes("gender: m") ||
      /\bsex\s+m\b/i.test(textLines)
    ) {
      return "Male";
    }
    return null;
  }

  /**
   * Single-pass parallel selfie verification: checks metadata, AI labels,
   * screen spoofing, single live face quality, and optional gender match
   * using at most 1 DetectLabels + 1 DetectFaces call in parallel.
   */
  public static async analyzeSelfie(
    selfieBuffer: Buffer,
    expectedGender?: string,
  ): Promise<SelfieAnalysisResult> {
    if (this.hasAiMetadataKeyword(selfieBuffer)) {
      return {
        valid: false,
        code: "AI_GENERATED_IMAGE_NOT_SUPPORTED",
        error:
          "AI-generated or synthetic images are not supported. Please take a live camera selfie.",
      };
    }

    if (!this.isConfigured()) {
      return { valid: true };
    }

    try {
      const [labelsRes, facesRes] = await Promise.all([
        this.client.send(
          new DetectLabelsCommand({
            Image: { Bytes: selfieBuffer },
            MaxLabels: 30,
            MinConfidence: 65,
          }),
        ),
        this.client.send(
          new DetectFacesCommand({
            Image: { Bytes: selfieBuffer },
            Attributes: ["ALL"],
          }),
        ),
      ]);

      const labels = labelsRes.Labels || [];
      if (this.hasSyntheticLabel(labels)) {
        return {
          valid: false,
          code: "AI_GENERATED_IMAGE_NOT_SUPPORTED",
          error:
            "AI-generated or synthetic images are not supported. Please take a live camera selfie.",
        };
      }

      const flaggedLabels: string[] = [];
      for (const label of labels) {
        const name = (label.Name || "").toLowerCase().trim();
        const conf = label.Confidence || 0;
        if (SCREEN_LABELS.has(name) && conf >= 65) {
          flaggedLabels.push(`${label.Name} (${conf.toFixed(1)}%)`);
        }
      }

      if (flaggedLabels.length > 0) {
        console.warn(
          `⚠️ [Anti-Spoof] Screen/device labels detected in selfie: ${flaggedLabels.join(", ")}`,
        );
        return {
          valid: false,
          code: "SCREEN_SPOOF_DETECTED",
          error:
            "Screen or secondary device detected. Please take a live selfie of your real face directly with the front camera.",
        };
      }

      const faces = facesRes.FaceDetails || [];
      if (faces.length === 0) {
        return {
          valid: false,
          code: "NO_FACE_DETECTED",
          error:
            "No clear human face detected. Please position your face inside the oval frame in good lighting.",
        };
      }

      if (faces.length > 1) {
        return {
          valid: false,
          code: "MULTIPLE_FACES_DETECTED",
          error:
            "Multiple faces detected. Please ensure only your face is inside the oval frame.",
        };
      }

      const face = faces[0];
      const box = face.BoundingBox;
      if (box && ((box.Width ?? 0) < 0.15 || (box.Height ?? 0) < 0.15)) {
        return {
          valid: false,
          code: "FACE_TOO_SMALL",
          error:
            "Your face is too far away. Please move closer so your face fills the oval frame.",
        };
      }

      if (face.Sunglasses?.Value && (face.Sunglasses.Confidence || 0) >= 85) {
        return {
          valid: false,
          code: "SUNGLASSES_DETECTED",
          error:
            "Please remove sunglasses or tinted eyewear and take a clear live selfie.",
        };
      }

      const brightness = face.Quality?.Brightness;
      const sharpness = face.Quality?.Sharpness;
      if (
        (typeof brightness === "number" && brightness < 15) ||
        (typeof sharpness === "number" && sharpness < 15)
      ) {
        return {
          valid: false,
          code: "POOR_SELFIE_QUALITY",
          error:
            "Selfie is too dark or blurry. Please face a light source and keep steady inside the oval.",
        };
      }

      if (typeof brightness === "number" && brightness > 98) {
        return {
          valid: false,
          code: "SCREEN_GLARE_DETECTED",
          error:
            "Excessive screen glare or overexposure detected. Please take a clear live selfie of your real face.",
        };
      }

      const normExpected = expectedGender?.toLowerCase().trim();
      if (normExpected === "female" || normExpected === "male") {
        const expectedLabel = normExpected === "female" ? "Female" : "Male";
        if (
          face.Gender?.Value &&
          (face.Gender.Confidence || 0) >= 85 &&
          face.Gender.Value.toLowerCase() !== normExpected
        ) {
          return {
            valid: false,
            code: "GENDER_MISMATCH",
            error: `Gender Mismatch: You selected ${expectedLabel} in your profile, but uploaded a ${face.Gender.Value} selfie. Please ensure your documents and selfie match your profile details.`,
          };
        }
      }

      return { valid: true };
    } catch (err: any) {
      console.warn(
        "⚠️ [AWS Rekognition] Selfie analysis warning:",
        err?.message || err,
      );
      return { valid: true };
    }
  }

  /**
   * Single-pass parallel document verification: checks metadata, AI labels,
   * document type OCR, and optional document gender match using at most
   * 1 DetectLabels + 1 DetectText call in parallel.
   */
  public static async analyzeDocument(
    documentBuffer: Buffer,
    expectedType: string,
    expectedGender?: string,
    expectedDob?: string | null,
  ): Promise<DocumentAnalysisResult> {
    if (this.hasAiMetadataKeyword(documentBuffer)) {
      return {
        valid: false,
        code: "AI_GENERATED_IMAGE_NOT_SUPPORTED",
        error:
          "AI-generated or synthetic images are not supported. Please upload a real, genuine photo of your Government ID.",
      };
    }

    if (!this.isConfigured()) {
      return { valid: true, detectedType: "UNKNOWN" };
    }

    try {
      const [labelsRes, textRes] = await Promise.all([
        this.client
          .send(
            new DetectLabelsCommand({
              Image: { Bytes: documentBuffer },
              MaxLabels: 20,
              MinConfidence: 75,
            }),
          )
          .catch(() => ({ Labels: [] })),
        this.client.send(
          new DetectTextCommand({
            Image: { Bytes: documentBuffer },
          }),
        ),
      ]);

      if (this.hasSyntheticLabel(labelsRes.Labels || [])) {
        return {
          valid: false,
          code: "AI_GENERATED_IMAGE_NOT_SUPPORTED",
          error:
            "AI-generated or synthetic images are not supported. Please upload a real, genuine photo of your Government ID.",
        };
      }

      const textLines = (textRes.TextDetections || [])
        .filter((t) => !t.Type || t.Type === "LINE")
        .map((t) => (t.DetectedText || "").toLowerCase())
        .join(" \n ");

      const docCheck = this.evaluateDocumentText(textLines, expectedType);
      if (!docCheck.isValidDocument) {
        return {
          valid: false,
          detectedType: docCheck.detectedType,
          code: "DOCUMENT_TYPE_MISMATCH",
          error: docCheck.error,
        };
      }

      const normExpected = expectedGender?.toLowerCase().trim();
      if (normExpected === "female" || normExpected === "male") {
        const expectedLabel = normExpected === "female" ? "Female" : "Male";
        const docGender = this.extractGenderFromDocumentText(textLines);
        if (docGender && docGender.toLowerCase() !== normExpected) {
          return {
            valid: false,
            detectedType: docCheck.detectedType,
            code: "GENDER_MISMATCH",
            error: `Gender Mismatch: You selected ${expectedLabel} in your profile, but uploaded a ${docGender} Government ID. Please ensure your documents match your profile details.`,
          };
        }
      }

      const dobCheck = verifyDocumentDobFromText(textLines, expectedDob);
      if (!dobCheck.valid) {
        return {
          valid: false,
          detectedType: docCheck.detectedType,
          detectedDob: dobCheck.detectedDob,
          code: dobCheck.code,
          error: dobCheck.error,
        };
      }

      return {
        valid: true,
        detectedType: docCheck.detectedType,
        detectedDob: dobCheck.detectedDob,
      };
    } catch (err: any) {
      console.warn(
        "⚠️ [AWS Rekognition] Document analysis error:",
        err?.message || err,
      );
      return { valid: true, detectedType: "UNKNOWN" };
    }
  }

  /**
   * Fallback solo-face guard used for Main Profile Photo when no reference
   * KYC selfie is available. Rejects missing faces and group photos (> 1 face).
   */
  public static async detectSingleFace(
    imageBuffer: Buffer,
  ): Promise<{ valid: boolean; code?: string; error?: string }> {
    if (!this.isConfigured()) {
      return { valid: true };
    }

    try {
      const response = await this.client.send(
        new DetectFacesCommand({
          Image: { Bytes: imageBuffer },
          Attributes: ["DEFAULT"],
        }),
      );
      const faceCount = response.FaceDetails?.length ?? 0;
      if (faceCount === 0) {
        return {
          valid: false,
          code: "NO_FACE_DETECTED",
          error:
            "No clear face detected. Your main profile photo must be a clear solo photo of yourself.",
        };
      }
      if (faceCount > 1) {
        return {
          valid: false,
          code: "GROUP_PHOTO_NOT_ALLOWED",
          error:
            "Group photo detected: Your main profile photo must show only you (a clear solo photo), without other people. You can add group photos in the gallery slots.",
        };
      }
      return { valid: true };
    } catch (err: any) {
      console.warn(
        "⚠️ [AWS Rekognition] Single face check warning:",
        err?.message || err,
      );
      return { valid: true };
    }
  }

  /**
   * 1. DETECT AI-GENERATED OR SYNTHETIC IMAGES
   * Scans both image metadata/generator signatures (Midjourney, DALL-E, Stable Diffusion, etc.)
   * and uses AWS Rekognition scene/concept labels (Digital Art, Illustration, CGI, Anime, Cartoon).
   */
  public static async detectAiOrSyntheticImage(
    imageBuffer: Buffer,
  ): Promise<AiDetectionResult> {
    // A. Check for AI generator fingerprints in raw metadata (Instant, 0MB RAM)
    try {
      const headerLength = Math.min(imageBuffer.length, 64 * 1024);
      const footerLength = Math.min(imageBuffer.length, 64 * 1024);
      const head = imageBuffer.toString("binary", 0, headerLength).toLowerCase();
      const tail = imageBuffer
        .toString("binary", Math.max(0, imageBuffer.length - footerLength))
        .toLowerCase();
      const combined = head + " " + tail;

      const aiKeywords = [
        "midjourney",
        "dall-e",
        "dalle",
        "stable diffusion",
        "stablediffusion",
        "comfyui",
        "automatic1111",
        "novelai",
        "leonardo.ai",
        "leonardo ai",
        "bing image creator",
        "adobe firefly",
        "c2pa.actions.c2pa.created.generative",
        "c2pa",
        "flux.1",
        "black forest labs",
        "civitai",
        "faceapp",
        "negative prompt:",
      ];

      for (const kw of aiKeywords) {
        if (combined.includes(kw)) {
          console.warn(`⚠️ [AI Detection] Found generator keyword in metadata: "${kw}"`);
          return {
            isAiGenerated: true,
            reason:
              "AI-generated or synthetic images are not supported. Please upload a real, genuine photo of yourself.",
          };
        }
      }
    } catch {
      // Continue to cloud inspection
    }

    if (!this.isConfigured()) {
      return { isAiGenerated: false };
    }

    // B. Check with AWS Rekognition DetectLabels (Cloud AI inspection)
    try {
      const command = new DetectLabelsCommand({
        Image: { Bytes: imageBuffer },
        MaxLabels: 20,
        MinConfidence: 75,
      });

      const response = await this.client.send(command);
      const labels = response.Labels || [];

      const syntheticLabels = new Set([
        "digital art",
        "illustration",
        "drawing",
        "cartoon",
        "anime",
        "cgi",
        "animation",
        "animated",
        "graphic novel",
        "artificial intelligence",
        "avatar",
        "sketch",
        "clip art",
        "painting",
      ]);

      for (const label of labels) {
        const name = (label.Name || "").toLowerCase();
        const conf = label.Confidence || 0;
        if (syntheticLabels.has(name) && conf >= 75) {
          console.warn(
            `⚠️ [AI Detection] AWS flagged synthetic/non-photographic label: "${label.Name}" (${conf.toFixed(1)}%)`,
          );
          return {
            isAiGenerated: true,
            reason:
              "AI-generated or synthetic images are not supported. Please upload a real, genuine photo of yourself.",
          };
        }
      }
    } catch (err: any) {
      console.warn("⚠️ [AWS Rekognition] DetectLabels warning:", err?.message || err);
    }

    return { isAiGenerated: false };
  }

  /**
   * 1B. DETECT SCREEN REPLAY, GLARE, OR PRESENTATION SPOOFING
   * Uses AWS Rekognition DetectLabels (screen/phone/monitor/bezel detection)
   * and DetectFaces (single live face quality, brightness/glare, and framing checks).
   */
  public static async detectScreenOrSpoof(
    selfieBuffer: Buffer,
  ): Promise<ScreenSpoofDetectionResult> {
    if (!this.isConfigured()) {
      return { isSpoof: false };
    }

    try {
      const [labelsRes, facesRes] = await Promise.all([
        this.client.send(
          new DetectLabelsCommand({
            Image: { Bytes: selfieBuffer },
            MaxLabels: 30,
            MinConfidence: 65,
          }),
        ),
        this.client.send(
          new DetectFacesCommand({
            Image: { Bytes: selfieBuffer },
            Attributes: ["ALL"],
          }),
        ),
      ]);

      // A. Screen / hardware / display bezel detection
      const screenLabels = new Set([
        "screen",
        "monitor",
        "computer monitor",
        "display",
        "digital display",
        "cell phone",
        "mobile phone",
        "smartphone",
        "phone",
        "tablet computer",
        "laptop",
        "computer",
        "electronics",
        "television",
        "tv",
        "picture frame",
      ]);

      const flaggedLabels: string[] = [];
      for (const label of labelsRes.Labels || []) {
        const name = (label.Name || "").toLowerCase().trim();
        const conf = label.Confidence || 0;
        if (screenLabels.has(name) && conf >= 65) {
          flaggedLabels.push(`${label.Name} (${conf.toFixed(1)}%)`);
        }
      }

      if (flaggedLabels.length > 0) {
        console.warn(
          `⚠️ [Anti-Spoof] Screen/device labels detected in selfie: ${flaggedLabels.join(", ")}`,
        );
        return {
          isSpoof: true,
          code: "SCREEN_SPOOF_DETECTED",
          detectedLabels: flaggedLabels,
          reason:
            "Screen or secondary device detected. Please take a live selfie of your real face directly with the front camera.",
        };
      }

      // B. Face presence, framing, sunglasses & glare checks
      const faces = facesRes.FaceDetails || [];
      if (faces.length === 0) {
        return {
          isSpoof: true,
          code: "NO_FACE_DETECTED",
          reason:
            "No clear human face detected. Please position your face inside the oval frame in good lighting.",
        };
      }

      if (faces.length > 1) {
        return {
          isSpoof: true,
          code: "MULTIPLE_FACES_DETECTED",
          reason:
            "Multiple faces detected. Please ensure only your face is inside the oval frame.",
        };
      }

      const face = faces[0];
      const box = face.BoundingBox;
      if (box && ((box.Width ?? 0) < 0.15 || (box.Height ?? 0) < 0.15)) {
        return {
          isSpoof: true,
          code: "FACE_TOO_SMALL",
          reason:
            "Your face is too far away. Please move closer so your face fills the oval frame.",
        };
      }

      if (face.Sunglasses?.Value && (face.Sunglasses.Confidence || 0) >= 85) {
        return {
          isSpoof: true,
          code: "SUNGLASSES_DETECTED",
          reason:
            "Please remove sunglasses or tinted eyewear and take a clear live selfie.",
        };
      }

      const brightness = face.Quality?.Brightness;
      const sharpness = face.Quality?.Sharpness;
      if (
        (typeof brightness === "number" && brightness < 15) ||
        (typeof sharpness === "number" && sharpness < 15)
      ) {
        return {
          isSpoof: true,
          code: "POOR_SELFIE_QUALITY",
          reason:
            "Selfie is too dark or blurry. Please face a light source and keep steady inside the oval.",
        };
      }

      if (typeof brightness === "number" && brightness > 98) {
        return {
          isSpoof: true,
          code: "SCREEN_GLARE_DETECTED",
          reason:
            "Excessive screen glare or overexposure detected. Please take a clear live selfie of your real face.",
        };
      }

      return { isSpoof: false };
    } catch (err: any) {
      console.warn(
        "⚠️ [AWS Rekognition] Screen/spoof detection warning:",
        err?.message || err,
      );
      return { isSpoof: false };
    }
  }

  /**
   * 2. CLOUD OCR DOCUMENT VERIFICATION
   * Uses AWS Rekognition Text Detection in the cloud to accurately identify
   * if the uploaded document is one of the 4 supported Government IDs:
   * (Aadhaar Card, PAN Card, Passport, Driving License) and matches the selection.
   * Rejects any document outside the 4 IDs (Voter ID, Ration card, College ID, etc.)
   * Runs in AWS Cloud (0MB RAM on Render, executes in ~250ms).
   */
  public static async verifyDocumentType(
    documentBuffer: Buffer,
    expectedType: string,
  ): Promise<DocumentTextCheckResult> {
    if (!this.isConfigured()) {
      return { isValidDocument: true, detectedType: "UNKNOWN" };
    }

    try {
      const command = new DetectTextCommand({
        Image: { Bytes: documentBuffer },
      });

      const response = await this.client.send(command);
      const textLines = (response.TextDetections || [])
        .map((t) => (t.DetectedText || "").toLowerCase())
        .join(" ");

      console.log(
        `📄 [AWS Rekognition DetectText] Scanned text snippet (${textLines.length} chars): ${textLines.slice(0, 160)}...`,
      );

      // 1. Aadhaar Card markers
      const isAadhaar =
        textLines.includes("aadhaar") ||
        textLines.includes("aadhar") ||
        textLines.includes("unique identification") ||
        textLines.includes("uidai") ||
        textLines.includes("मेरा आधार") ||
        textLines.includes("enrolment no") ||
        textLines.includes("enrollment no") ||
        (/\b\d{4}\s\d{4}\s\d{4}\b/.test(textLines) &&
          (textLines.includes("government") ||
            textLines.includes("govt") ||
            textLines.includes("india") ||
            textLines.includes("dob") ||
            textLines.includes("male") ||
            textLines.includes("female")));

      // 2. PAN Card markers
      const isPan =
        textLines.includes("income tax") ||
        textLines.includes("permanent account") ||
        textLines.includes("pan number") ||
        /\b[a-z]{5}\d{4}[a-z]\b/i.test(textLines) ||
        (textLines.includes("govt. of india") &&
          textLines.includes("father's name"));

      // 3. Passport markers
      const isPassport =
        textLines.includes("passport") ||
        textLines.includes("passeport") ||
        textLines.includes("republic of india") ||
        (textLines.includes("country code") &&
          textLines.includes("nationality")) ||
        /p<ind/i.test(textLines) ||
        /p<[a-z]{3}/i.test(textLines) ||
        textLines.includes("<<<<<");

      // 4. Driving License markers
      const isDrivingLicense =
        textLines.includes("driving licence") ||
        textLines.includes("driving license") ||
        textLines.includes("motor vehicles act") ||
        textLines.includes("transport department") ||
        textLines.includes("licencing authority") ||
        textLines.includes("licensing authority") ||
        textLines.includes("authorisation to drive") ||
        textLines.includes("driving permit") ||
        /\bdl\s*no\b/i.test(textLines) ||
        /\bd\.l\.\s*no\b/i.test(textLines);

      // 5. Unsupported Government ID markers (Voter ID, Ration Card, Student ID, RC, etc.)
      const isVoterId =
        textLines.includes("election commission") ||
        textLines.includes("elector photo identity") ||
        textLines.includes("voter") ||
        textLines.includes("निर्वाचन आयोग") ||
        /\bepic\s*no\b/i.test(textLines) ||
        /\bepic\b/i.test(textLines);

      const isRationCard =
        textLines.includes("ration card") ||
        textLines.includes("खाद्य एवं रसद") ||
        textLines.includes("food & civil supplies") ||
        textLines.includes("consumer affairs, food");

      const isStudentOrWorkId =
        textLines.includes("student id") ||
        textLines.includes("student identity") ||
        textLines.includes("hall ticket") ||
        textLines.includes("college id") ||
        textLines.includes("employee id") ||
        textLines.includes("staff id");

      const isVehicleRc =
        textLines.includes("registration certificate") ||
        textLines.includes("chassis no") ||
        textLines.includes("engine no");

      // Resolve the expected document category
      const normExpected = expectedType.toLowerCase().trim();
      let expectedCategory:
        | "AADHAAR"
        | "PAN"
        | "PASSPORT"
        | "DRIVING_LICENSE"
        | "UNKNOWN" = "UNKNOWN";
      let expectedLabel = expectedType;

      if (normExpected.includes("aadhaar") || normExpected.includes("aadhar")) {
        expectedCategory = "AADHAAR";
        expectedLabel = "Aadhaar Card";
      } else if (normExpected.includes("pan")) {
        expectedCategory = "PAN";
        expectedLabel = "PAN Card";
      } else if (normExpected.includes("passport")) {
        expectedCategory = "PASSPORT";
        expectedLabel = "Passport";
      } else if (
        normExpected.includes("driving") ||
        normExpected.includes("licen") ||
        normExpected === "dl"
      ) {
        expectedCategory = "DRIVING_LICENSE";
        expectedLabel = "Driving License";
      }

      // Check if uploaded document is an explicitly detected UNSUPPORTED ID
      if (isVoterId) {
        return {
          isValidDocument: false,
          detectedType: "VOTER_ID",
          error: `Unsupported Document: Voter ID is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
        };
      }

      if (isRationCard) {
        return {
          isValidDocument: false,
          detectedType: "RATION_CARD",
          error: `Unsupported Document: Ration Card is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
        };
      }

      if (isStudentOrWorkId) {
        return {
          isValidDocument: false,
          detectedType: "STUDENT_ID",
          error: `Unsupported Document: Student/Employee ID is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
        };
      }

      if (isVehicleRc) {
        return {
          isValidDocument: false,
          detectedType: "UNSUPPORTED",
          error: `Unsupported Document: Vehicle Registration Certificate (RC) is not supported. Please upload your selected Government ID (${expectedLabel}). Only Aadhaar Card, PAN Card, Passport, or Driving License are accepted.`,
        };
      }

      // Determine which of the 4 supported IDs was detected
      let detectedCategory:
        | "AADHAAR"
        | "PAN"
        | "PASSPORT"
        | "DRIVING_LICENSE"
        | null = null;
      let detectedLabel = "";

      if (isAadhaar) {
        detectedCategory = "AADHAAR";
        detectedLabel = "Aadhaar Card";
      } else if (isPan) {
        detectedCategory = "PAN";
        detectedLabel = "PAN Card";
      } else if (isPassport) {
        detectedCategory = "PASSPORT";
        detectedLabel = "Passport";
      } else if (isDrivingLicense) {
        detectedCategory = "DRIVING_LICENSE";
        detectedLabel = "Driving License";
      }

      // Check for mismatch among the 4 supported IDs
      if (
        detectedCategory &&
        expectedCategory !== "UNKNOWN" &&
        detectedCategory !== expectedCategory
      ) {
        console.warn(
          `⚠️ [AWS Rekognition] Document Mismatch: User selected ${expectedLabel}, but uploaded ${detectedLabel}!`,
        );
        return {
          isValidDocument: false,
          detectedType: detectedCategory,
          error: `Document Mismatch: You selected ${expectedLabel}, but uploaded a ${detectedLabel} photo. Please upload your selected Government ID (${expectedLabel}).`,
        };
      }

      // Check if uploaded document matches expected type
      if (expectedCategory === "AADHAAR" && !isAadhaar) {
        return {
          isValidDocument: false,
          detectedType: "UNKNOWN",
          error: `Please upload your selected Government ID (Aadhaar Card). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.`,
        };
      }

      if (expectedCategory === "PAN" && !isPan) {
        return {
          isValidDocument: false,
          detectedType: "UNKNOWN",
          error: `Please upload your selected Government ID (PAN Card). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.`,
        };
      }

      if (expectedCategory === "PASSPORT" && !isPassport) {
        return {
          isValidDocument: false,
          detectedType: "UNKNOWN",
          error: `Please upload your selected Government ID (Passport). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.`,
        };
      }

      if (expectedCategory === "DRIVING_LICENSE" && !isDrivingLicense) {
        return {
          isValidDocument: false,
          detectedType: "UNKNOWN",
          error: `Please upload your selected Government ID (Driving License). Only Aadhaar Card, PAN Card, Passport, or Driving License are supported.`,
        };
      }

      // If text detections were completely empty / unreadable
      if (!detectedCategory && textLines.length < 10) {
        return {
          isValidDocument: false,
          detectedType: "UNKNOWN",
          error: `Unable to read document details. Please upload a clear, legible photo of your selected Government ID (${expectedLabel}).`,
        };
      }

      return {
        isValidDocument: true,
        detectedType: detectedCategory || "UNKNOWN",
      };
    } catch (err: any) {
      console.warn(
        "⚠️ [AWS Rekognition] Text detection error:",
        err?.message || err,
      );
      return { isValidDocument: true, detectedType: "UNKNOWN" };
    }
  }

  /**
   * 3. BIOMETRIC FACE MATCH
   * Compares two human face photos using AWS Rekognition.
   * Can be used for:
   *  - KYC: Aadhaar card photo vs Live Camera Selfie (context = 'kyc')
   *  - Profile Photo: Verified KYC Selfie vs Main Profile Photo (context = 'main_profile')
   */
  public static async compareFaces(
    sourceImage: Buffer, // Government ID or Verified Selfie
    targetImage: Buffer, // Live Camera Selfie or Profile Photo
    customThreshold?: number,
    context: "kyc" | "main_profile" = "kyc",
  ): Promise<FaceComparisonResult> {
    if (!this.isConfigured()) {
      return {
        isMatch: false,
        similarity: 0,
        provider: "aws_rekognition",
        error:
          "AWS Rekognition credentials missing. Please set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in Render Environment.",
      };
    }

    const minSimilarity = customThreshold ?? this.threshold;

    try {
      const command = new CompareFacesCommand({
        SourceImage: { Bytes: sourceImage },
        TargetImage: { Bytes: targetImage },
        SimilarityThreshold: minSimilarity,
      });

      const response = await this.client.send(command);

      const outcome = evaluateCompareFacesOutcome(
        response.FaceMatches || [],
        response.UnmatchedFaces || [],
        minSimilarity,
        context,
      );
      if (outcome.isMatch) {
        console.log(
          `✅ [AWS Rekognition] Biometric Face Match Verified! Similarity: ${outcome.similarity}% (Threshold: ${minSimilarity}%, Context: ${context})`,
        );
      } else {
        console.warn(
          `⚠️ [AWS Rekognition] Rejected (${context}): ${outcome.error}`,
        );
      }
      return outcome;
    } catch (err: any) {
      console.error("❌ [AWS Rekognition] Face Match Error:", err);
      if (err.name === "InvalidParameterException") {
        return {
          isMatch: false,
          similarity: 0,
          provider: "aws_rekognition",
          error:
            "Face Detection Failed: Unable to detect a clear human face in one or both of the uploaded photos. Please take a clear, well-lit photo.",
        };
      }
      return {
        isMatch: false,
        similarity: 0,
        provider: "aws_rekognition",
        error: `AWS Rekognition error: ${err.message || "Face comparison failed"}`,
      };
    }
  }

  /**
   * 4. GENDER VERIFICATION
   * Validates that the uploaded live selfie and Government ID match the user's selected profile gender.
   * Uses both AWS Rekognition facial gender analysis (DetectFaces with Attributes: ALL)
   * and Government ID document text analysis (DetectText).
   */
  public static async verifyGender(
    selfieBuffer: Buffer,
    documentBuffer?: Buffer,
    expectedGender?: string, // e.g. "female" | "male"
  ): Promise<GenderVerificationResult> {
    if (!this.isConfigured() || !expectedGender) {
      return { isMatch: true };
    }

    const normExpected = expectedGender.toLowerCase().trim();
    if (normExpected !== "female" && normExpected !== "male") {
      // Non-binary or other: bypass binary check
      return { isMatch: true };
    }

    const expectedLabel = normExpected === "female" ? "Female" : "Male";

    try {
      // 1. Analyze Live Selfie face for gender
      const selfieCommand = new DetectFacesCommand({
        Image: { Bytes: selfieBuffer },
        Attributes: ["ALL"],
      });
      const selfieRes = await this.client.send(selfieCommand);
      const face = selfieRes.FaceDetails?.[0];

      if (
        face &&
        face.Gender &&
        face.Gender.Value &&
        (face.Gender.Confidence || 0) >= 85
      ) {
        const detectedGender = face.Gender.Value as "Male" | "Female";
        const confidence = Math.round(face.Gender.Confidence || 0);
        console.log(
          `👤 [AWS Rekognition Gender] Live Selfie detected as: ${detectedGender} (${confidence}% confidence). Expected: ${expectedLabel}`,
        );

        if (detectedGender.toLowerCase() !== normExpected) {
          console.warn(
            `⚠️ [Gender Mismatch] User selected ${expectedLabel}, but live selfie detected as ${detectedGender} (${confidence}%)`,
          );
          return {
            isMatch: false,
            detectedGender,
            confidence,
            source: "selfie",
            error: `Gender Mismatch: You selected ${expectedLabel} in your profile, but uploaded a ${detectedGender} selfie. Please ensure your documents and selfie match your profile details.`,
          };
        }
      }

      // 2. If documentBuffer provided, check Government ID text for gender
      if (documentBuffer) {
        const textCommand = new DetectTextCommand({
          Image: { Bytes: documentBuffer },
        });
        const textRes = await this.client.send(textCommand);
        const textLines = (textRes.TextDetections || [])
          .map((t) => (t.DetectedText || "").toLowerCase())
          .join(" ");

        let docGender: "Male" | "Female" | null = null;

        // Check for female markers first (since 'female' contains 'male')
        if (
          textLines.includes("female") ||
          textLines.includes("महिला") ||
          textLines.includes("sex: f") ||
          textLines.includes("sex : f") ||
          textLines.includes("gender: f") ||
          /\bsex\s+f\b/i.test(textLines)
        ) {
          docGender = "Female";
        } else if (
          textLines.includes("male") ||
          textLines.includes("पुरुष") ||
          textLines.includes("sex: m") ||
          textLines.includes("sex : m") ||
          textLines.includes("gender: m") ||
          /\bsex\s+m\b/i.test(textLines)
        ) {
          docGender = "Male";
        }

        if (docGender && docGender.toLowerCase() !== normExpected) {
          console.warn(
            `⚠️ [Gender Mismatch] User selected ${expectedLabel}, but Government ID text indicates ${docGender}`,
          );
          return {
            isMatch: false,
            detectedGender: docGender,
            source: "document_text",
            error: `Gender Mismatch: You selected ${expectedLabel} in your profile, but uploaded a ${docGender} Government ID. Please ensure your documents match your profile details.`,
          };
        }
      }

      return { isMatch: true };
    } catch (err: any) {
      console.warn(
        "⚠️ [AWS Rekognition] Gender verification warning:",
        err?.message || err,
      );
      return { isMatch: true };
    }
  }
}

export function evaluateCompareFacesOutcome(
  matches: Array<{ Similarity?: number }>,
  unmatched: Array<unknown>,
  minSimilarity: number,
  context: "kyc" | "main_profile",
): FaceComparisonResult {
  const totalFaces = matches.length + unmatched.length;

  // Main profile photo must strictly be a solo photo (reject group photos even if the user is in them)
  if (context === "main_profile" && totalFaces > 1) {
    return {
      isMatch: false,
      similarity: 0,
      provider: "aws_rekognition",
      error:
        "Group photo detected: Your main profile photo must show only you (a clear solo photo), without other people. You can add group photos in the gallery slots.",
    };
  }

  const match = matches[0];
  if (match && match.Similarity && match.Similarity >= minSimilarity) {
    return {
      isMatch: true,
      similarity: Math.round(match.Similarity * 10) / 10,
      provider: "aws_rekognition",
    };
  }

  return {
    isMatch: false,
    similarity: 0,
    provider: "aws_rekognition",
    error:
      context === "main_profile"
        ? "Main profile photo does not match your verified selfie. Please upload a clear photo of yourself."
        : "Biometric Mismatch: The live selfie does not match the photo on your Government ID. Please upload your own documents.",
  };
}

export default RekognitionService;
