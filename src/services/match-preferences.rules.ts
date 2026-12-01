import { calculateAge } from "../utils/trustScore";

const OPEN_FILTER_VALUES = new Set([
  "open to all",
  "any",
  "no preference",
  "all",
  "everyone",
  "doesn't matter",
]);

export interface MatchPreferencesInput {
  minAge?: number | null;
  maxAge?: number | null;
  maxDistanceKm?: number | null;
  preferredGenders?: string[] | null;
  religionPreferences?: string[] | null;
  verifiedOnly?: boolean | null;
}

export interface CandidatePreferenceFields {
  dateOfBirth?: string | null;
  gender?: string | null;
  religion?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  isVerified?: boolean;
}

export interface MatchPreferenceContext {
  viewerGender?: string | null;
  viewerLatitude?: number | null;
  viewerLongitude?: number | null;
  preferences?: MatchPreferencesInput | null;
  enforceDistance?: boolean;
}

/**
 * Derive default opposite gender when explicit preferredGenders are not set.
 */
export function getOppositeGender(
  gender: string | null | undefined,
): string | null {
  switch (gender?.trim().toLowerCase()) {
    case "male":
      return "female";
    case "female":
      return "male";
    default:
      return null;
  }
}

/**
 * Compute great-circle distance in kilometers between two coordinates.
 * Returns null if either endpoint lacks finite coordinates.
 */
export function calculateDistanceKm(
  viewerLat: number | null | undefined,
  viewerLon: number | null | undefined,
  candidateLat: number | null | undefined,
  candidateLon: number | null | undefined,
): number | null {
  if (
    viewerLat == null ||
    viewerLon == null ||
    candidateLat == null ||
    candidateLon == null ||
    !Number.isFinite(viewerLat) ||
    !Number.isFinite(viewerLon) ||
    !Number.isFinite(candidateLat) ||
    !Number.isFinite(candidateLon)
  ) {
    return null;
  }

  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const latDelta = toRadians(candidateLat - viewerLat);
  const lonDelta = toRadians(candidateLon - viewerLon);
  const haversine =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(toRadians(viewerLat)) *
      Math.cos(toRadians(candidateLat)) *
      Math.sin(lonDelta / 2) ** 2;

  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

/**
 * Normalize saved religion preferences, ignoring open-ended selections.
 */
export function normalizeReligionPreferences(
  religionPreferences?: string[] | null,
): string[] {
  return (religionPreferences ?? [])
    .map((religion) => religion.trim().toLowerCase())
    .filter((religion) => religion.length > 0 && !OPEN_FILTER_VALUES.has(religion));
}

/**
 * Normalize saved gender preferences, ignoring open-ended selections.
 */
export function normalizePreferredGenders(
  preferredGenders?: string[] | null,
): Set<string> {
  return new Set(
    (preferredGenders ?? [])
      .map((gender) => gender.trim().toLowerCase())
      .filter((gender) => gender.length > 0 && !OPEN_FILTER_VALUES.has(gender)),
  );
}

/**
 * Check whether a candidate satisfies the viewer's gender, age, distance,
 * religion, and verification preferences.
 */
export function matchesCandidatePreferences(
  candidate: CandidatePreferenceFields,
  context: MatchPreferenceContext,
): boolean {
  const {
    viewerGender,
    viewerLatitude,
    viewerLongitude,
    preferences,
    enforceDistance = true,
  } = context;

  const candidateGender = candidate.gender?.trim().toLowerCase() ?? "";
  const preferredGenders = normalizePreferredGenders(
    preferences?.preferredGenders,
  );
  if (preferredGenders.size > 0) {
    if (!candidateGender || !preferredGenders.has(candidateGender)) {
      return false;
    }
  } else {
    const requiredGender = getOppositeGender(viewerGender);
    if (requiredGender && candidateGender !== requiredGender) {
      return false;
    }
  }

  const minAge = preferences?.minAge ?? 18;
  const maxAge = preferences?.maxAge ?? 60;
  const age = calculateAge(candidate.dateOfBirth);
  if (age === null || age < minAge || age > maxAge) {
    return false;
  }

  if (preferences?.verifiedOnly && !candidate.isVerified) {
    return false;
  }

  const religionFilters = normalizeReligionPreferences(
    preferences?.religionPreferences,
  );
  if (religionFilters.length > 0) {
    const candidateReligion = candidate.religion?.trim().toLowerCase() ?? "";
    if (!candidateReligion || !religionFilters.includes(candidateReligion)) {
      return false;
    }
  }

  if (enforceDistance) {
    const maxDistanceKm = preferences?.maxDistanceKm ?? 50;
    const distanceKm = calculateDistanceKm(
      viewerLatitude,
      viewerLongitude,
      candidate.latitude,
      candidate.longitude,
    );
    if (distanceKm !== null && distanceKm > maxDistanceKm) {
      return false;
    }
  }

  return true;
}
