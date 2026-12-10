/**
 * Profile Trust & Completeness Score Calculator
 * 
 * Computes profile trustworthiness tier:
 * - 25% (Red): Basic Information completed (Name, DOB, Gender, City, Bio)
 * - 50% (Yellow): + Education & Career details (Degree, Profession, Company, Income)
 * - 75% (Blue): + Visual & Cultural details (Photos + Spoken Languages / Interests)
 * - 100% (Green): + Government KYC Identity Verification completed (Aadhaar / Passport / ID)
 */

export interface TrustScoreInput {
  hasBasicInfo: boolean;
  hasEducation: boolean;
  hasPhotosAndLanguages: boolean;
  isKycVerified: boolean;
}

export interface TrustScoreResult {
  score: number; // 25, 50, 75, 100
  badge: "25%" | "50%" | "75%" | "100%";
  color: "red" | "yellow" | "blue" | "green";
  tier: "basic" | "moderate" | "high" | "verified";
  isVerified: boolean;
  breakdown: {
    basicInfo: boolean;
    educationAndCareer: boolean;
    photosAndLanguages: boolean;
    kycVerified: boolean;
  };
}

export function calculateTrustScore(input: TrustScoreInput): TrustScoreResult {
  let score = 0;

  // Basic Info (+25%)
  if (input.hasBasicInfo) {
    score += 25;
  }

  // Education & Career (+25%)
  if (input.hasEducation) {
    score += 25;
  }

  // Photos & Languages (+25%)
  if (input.hasPhotosAndLanguages) {
    score += 25;
  }

  // KYC Verified (+25%)
  if (input.isKycVerified) {
    score += 25;
  }

  // Ensure minimum baseline if profile exists
  if (score === 0) {
    score = 25;
  }

  let badge: "25%" | "50%" | "75%" | "100%" = "25%";
  let color: "red" | "yellow" | "blue" | "green" = "red";
  let tier: "basic" | "moderate" | "high" | "verified" = "basic";

  if (score >= 100) {
    score = 100;
    badge = "100%";
    color = "green";
    tier = "verified";
  } else if (score >= 75) {
    badge = "75%";
    color = "blue";
    tier = "high";
  } else if (score >= 50) {
    badge = "50%";
    color = "yellow";
    tier = "moderate";
  } else {
    badge = "25%";
    color = "red";
    tier = "basic";
  }

  return {
    score,
    badge,
    color,
    tier,
    isVerified: input.isKycVerified,
    breakdown: {
      basicInfo: input.hasBasicInfo,
      educationAndCareer: input.hasEducation,
      photosAndLanguages: input.hasPhotosAndLanguages,
      kycVerified: input.isKycVerified,
    },
  };
}

/**
 * Format height in cm to feet & inches (e.g. 168 cm -> "5.6 fts")
 */
export function formatHeightToFeet(heightCm?: number | null): string | null {
  if (!heightCm || heightCm <= 0) return null;
  const totalInches = heightCm / 2.54;
  const feet = Math.floor(totalInches / 12);
  const inches = Math.round(totalInches % 12);
  return `${feet}.${inches} fts`;
}

export interface CalendarDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

/**
 * Parse a YYYY-MM-DD (or ISO prefix) date string into calendar parts without UTC shift.
 */
export function parseCalendarDate(dobString?: string | null): CalendarDateParts | null {
  if (!dobString || typeof dobString !== "string") return null;
  const isoPart = dobString.trim().split("T")[0];
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoPart);
  if (!match) {
    const fallback = new Date(dobString);
    if (Number.isNaN(fallback.getTime())) return null;
    return {
      year: fallback.getFullYear(),
      month: fallback.getMonth() + 1,
      day: fallback.getDate(),
    };
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const verify = new Date(year, month - 1, day);
  if (
    verify.getFullYear() !== year ||
    verify.getMonth() + 1 !== month ||
    verify.getDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

/**
 * Format a YYYY-MM-DD string as DD/MM/YYYY for user-facing error messages.
 */
export function formatDisplayDob(dobString?: string | null): string {
  const parts = parseCalendarDate(dobString);
  if (!parts) return dobString || "";
  return `${String(parts.day).padStart(2, "0")}/${String(parts.month).padStart(2, "0")}/${parts.year}`;
}

/**
 * Calculate age in full years from date of birth string (YYYY-MM-DD), including exact 18th birthday today.
 */
export function calculateAge(
  dobString?: string | null,
  referenceDate: Date = new Date(),
): number | null {
  const dob = parseCalendarDate(dobString);
  if (!dob) return null;

  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth() + 1;
  const refDay = referenceDate.getDate();

  let age = refYear - dob.year;
  if (refMonth < dob.month || (refMonth === dob.month && refDay < dob.day)) {
    age--;
  }

  return age;
}

/**
 * Return true when the user is at least minAge years old (e.g. >= 18 inclusive).
 */
export function isAtLeastAge(
  dobString?: string | null,
  minAge: number = 18,
  referenceDate: Date = new Date(),
): boolean {
  const age = calculateAge(dobString, referenceDate);
  return age !== null && age >= minAge;
}
