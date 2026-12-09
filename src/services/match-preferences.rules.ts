import { calculateAge } from "../utils/trustScore";

export const UNLIMITED_DISTANCE_KM = 1000;
export const DEFAULT_DISLIKE_COOLDOWN_MINUTES = 60;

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
  sharedInterestCount?: number;
  theyLikedYou?: boolean;
  foodPreference?: string | null;
  drinking?: string | null;
  smoking?: string | null;
  vibes?: string[] | null;
}

export interface ViewerProfileHabits {
  foodPreference?: string | null;
  drinking?: string | null;
  smoking?: string | null;
  vibes?: string[] | null;
}

export type FeedWaveTier = 1 | 2 | 3;

export interface FeedTierEvaluation {
  tier: FeedWaveTier;
  alignmentScore: number;
}

export interface MatchPreferenceContext {
  viewerGender?: string | null;
  viewerLatitude?: number | null;
  viewerLongitude?: number | null;
  viewerHabits?: ViewerProfileHabits | null;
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
    if (maxDistanceKm < UNLIMITED_DISTANCE_KM) {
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
  }

  return true;
}

/**
 * Read dislike cooldown window in minutes (defaults to 60 mins for small launch pools).
 */
export function getDislikeCooldownMinutes(): number {
  const raw = Number(process.env.DISLIKE_COOLDOWN_MINUTES);
  if (Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  return DEFAULT_DISLIKE_COOLDOWN_MINUTES;
}

/**
 * Check whether a dislike swipe is still inside its cooldown window.
 */
export function isDislikeWithinCooldown(
  swipedAt: Date | string | null | undefined,
  nowMs: number = Date.now(),
  cooldownMinutes: number = getDislikeCooldownMinutes(),
): boolean {
  if (cooldownMinutes <= 0 || !swipedAt) {
    return false;
  }
  const ts = swipedAt instanceof Date ? swipedAt.getTime() : new Date(swipedAt).getTime();
  if (!Number.isFinite(ts)) {
    return false;
  }
  return nowMs - ts < cooldownMinutes * 60 * 1000;
}

/**
 * Return a new array shuffled using Fisher-Yates.
 */
export function shuffleCandidates<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Enforce non-negotiable base rules: valid adult age (>= 18) and matching gender preference.
 */
export function matchesStrictBaseRules(
  candidate: CandidatePreferenceFields,
  context: Pick<MatchPreferenceContext, "viewerGender" | "preferences">,
): boolean {
  const candidateGender = candidate.gender?.trim().toLowerCase() ?? "";
  if (!candidateGender) {
    return false;
  }

  const preferredGenders = normalizePreferredGenders(
    context.preferences?.preferredGenders,
  );
  if (preferredGenders.size > 0) {
    if (!preferredGenders.has(candidateGender)) {
      return false;
    }
  } else {
    const requiredGender = getOppositeGender(context.viewerGender);
    if (requiredGender && candidateGender !== requiredGender) {
      return false;
    }
  }

  const age = calculateAge(candidate.dateOfBirth);
  return age !== null && age >= 18;
}

/**
 * Classify an eligible candidate into Wave 1 (exact partner preferences),
 * Wave 2 (close match including habits, vibes, lifestyle & interests),
 * or Wave 3 (explore fallback), along with an intra-tier alignment score.
 */
export function evaluateFeedCandidateTier(
  candidate: CandidatePreferenceFields,
  context: MatchPreferenceContext,
): FeedTierEvaluation | null {
  if (!matchesStrictBaseRules(candidate, context)) {
    return null;
  }

  const { viewerLatitude, viewerLongitude, viewerHabits, preferences } = context;
  const age = calculateAge(candidate.dateOfBirth)!;
  const minAge = preferences?.minAge ?? 18;
  const maxAge = preferences?.maxAge ?? 60;
  const ageExact = age >= minAge && age <= maxAge;
  const ageClose = age >= Math.max(18, minAge - 5) && age <= maxAge + 5;

  const maxDistanceKm = preferences?.maxDistanceKm ?? 50;
  const isUnlimitedDistance = maxDistanceKm >= UNLIMITED_DISTANCE_KM;
  const distanceKm = calculateDistanceKm(
    viewerLatitude,
    viewerLongitude,
    candidate.latitude,
    candidate.longitude,
  );
  const distanceExact =
    isUnlimitedDistance || distanceKm === null || distanceKm <= maxDistanceKm;
  const distanceClose =
    distanceExact || (distanceKm !== null && distanceKm <= Math.max(maxDistanceKm * 3, 200));

  const religionFilters = normalizeReligionPreferences(
    preferences?.religionPreferences,
  );
  const candidateReligion = candidate.religion?.trim().toLowerCase() ?? "";
  const religionExact =
    religionFilters.length === 0 ||
    (Boolean(candidateReligion) && religionFilters.includes(candidateReligion));

  const verifiedExact = !preferences?.verifiedOnly || Boolean(candidate.isVerified);
  const sharedInterestCount = candidate.sharedInterestCount ?? 0;

  const norm = (val?: string | null) => val?.trim().toLowerCase() ?? "";
  const sameFood =
    Boolean(norm(viewerHabits?.foodPreference)) &&
    norm(viewerHabits?.foodPreference) === norm(candidate.foodPreference);
  const sameDrinking =
    Boolean(norm(viewerHabits?.drinking)) &&
    norm(viewerHabits?.drinking) === norm(candidate.drinking);
  const sameSmoking =
    Boolean(norm(viewerHabits?.smoking)) &&
    norm(viewerHabits?.smoking) === norm(candidate.smoking);

  const viewerVibesSet = new Set(
    (viewerHabits?.vibes ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean),
  );
  const sharedVibesCount = (candidate.vibes ?? []).filter((v) =>
    viewerVibesSet.has(v.trim().toLowerCase()),
  ).length;
  const hasHabitOrVibeMatch =
    sameFood || sameDrinking || sameSmoking || sharedVibesCount > 0;

  let alignmentScore = 0;
  if (ageExact) alignmentScore += 25;
  else if (ageClose) alignmentScore += 12;

  if (distanceKm !== null) {
    if (distanceExact) alignmentScore += 25;
    else if (distanceClose) alignmentScore += 10;
  }

  if (religionFilters.length > 0 && religionExact) {
    alignmentScore += 20;
  }
  if (sharedInterestCount > 0) {
    alignmentScore += Math.min(20, sharedInterestCount * 5);
  }
  if (sameFood) alignmentScore += 8;
  if (sameDrinking) alignmentScore += 8;
  if (sameSmoking) alignmentScore += 8;
  if (sharedVibesCount > 0) {
    alignmentScore += Math.min(18, sharedVibesCount * 6);
  }

  if (ageExact && distanceExact && religionExact && verifiedExact) {
    return { tier: 1, alignmentScore };
  }

  const hasCloseSignal =
    ageExact ||
    ageClose ||
    (distanceKm !== null && (distanceExact || distanceClose)) ||
    (religionFilters.length > 0 && religionExact) ||
    sharedInterestCount > 0 ||
    hasHabitOrVibeMatch;

  if (hasCloseSignal) {
    return { tier: 2, alignmentScore };
  }

  return { tier: 3, alignmentScore };
}
