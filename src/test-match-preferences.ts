import assert from "node:assert/strict";
import test from "node:test";
import {
  UNLIMITED_DISTANCE_KM,
  calculateDistanceKm,
  evaluateFeedCandidateTier,
  isDislikeWithinCooldown,
  matchesCandidatePreferences,
  matchesStrictBaseRules,
  shuffleCandidates,
} from "./services/match-preferences.rules";

const dobForAge = (ageYears: number): string => {
  const now = new Date();
  const dob = new Date(
    Date.UTC(now.getUTCFullYear() - ageYears, now.getUTCMonth(), now.getUTCDate()),
  );
  return dob.toISOString().slice(0, 10);
};

// Hyderabad & nearby / far coordinates
const HYDERABAD = { lat: 17.385, lon: 78.4867 };
const SECUNDERABAD = { lat: 17.4399, lon: 78.4983 }; // ~6 km from Hyderabad
const MUMBAI = { lat: 19.076, lon: 72.8777 }; // ~620 km from Hyderabad

test("filters candidates by preferred age range", () => {
  const context = {
    viewerGender: "male",
    viewerLatitude: HYDERABAD.lat,
    viewerLongitude: HYDERABAD.lon,
    preferences: { minAge: 22, maxAge: 28, maxDistanceKm: 50 },
  };

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: dobForAge(25),
        gender: "female",
        latitude: SECUNDERABAD.lat,
        longitude: SECUNDERABAD.lon,
      },
      context,
    ),
    true,
  );

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: dobForAge(21),
        gender: "female",
        latitude: SECUNDERABAD.lat,
        longitude: SECUNDERABAD.lon,
      },
      context,
    ),
    false,
  );

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: dobForAge(29),
        gender: "female",
        latitude: SECUNDERABAD.lat,
        longitude: SECUNDERABAD.lon,
      },
      context,
    ),
    false,
  );

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: null,
        gender: "female",
        latitude: SECUNDERABAD.lat,
        longitude: SECUNDERABAD.lon,
      },
      context,
    ),
    false,
  );
});

test("filters candidates by maximum distance in km", () => {
  const distNearby = calculateDistanceKm(
    HYDERABAD.lat,
    HYDERABAD.lon,
    SECUNDERABAD.lat,
    SECUNDERABAD.lon,
  );
  const distFar = calculateDistanceKm(
    HYDERABAD.lat,
    HYDERABAD.lon,
    MUMBAI.lat,
    MUMBAI.lon,
  );
  assert.ok(distNearby !== null && distNearby < 25);
  assert.ok(distFar !== null && distFar > 500);

  const context = {
    viewerGender: "male",
    viewerLatitude: HYDERABAD.lat,
    viewerLongitude: HYDERABAD.lon,
    preferences: { minAge: 18, maxAge: 60, maxDistanceKm: 25 },
  };

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: dobForAge(24),
        gender: "female",
        latitude: SECUNDERABAD.lat,
        longitude: SECUNDERABAD.lon,
      },
      context,
    ),
    true,
  );

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: dobForAge(24),
        gender: "female",
        latitude: MUMBAI.lat,
        longitude: MUMBAI.lon,
      },
      context,
    ),
    false,
  );
});

test("filters candidates by religion preference and treats open-ended values as any", () => {
  const strictContext = {
    viewerGender: "male",
    preferences: {
      minAge: 18,
      maxAge: 60,
      religionPreferences: ["Hindu"],
    },
  };

  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(25), gender: "female", religion: " hindu " },
      strictContext,
    ),
    true,
  );
  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(25), gender: "female", religion: "Jain" },
      strictContext,
    ),
    false,
  );
  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(25), gender: "female", religion: null },
      strictContext,
    ),
    false,
  );

  const openContext = {
    viewerGender: "male",
    preferences: {
      minAge: 18,
      maxAge: 60,
      religionPreferences: ["Open to all"],
    },
  };
  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(25), gender: "female", religion: "Sikh" },
      openContext,
    ),
    true,
  );
});

test("respects preferredGenders and verifiedOnly preferences", () => {
  const context = {
    viewerGender: "male",
    preferences: {
      minAge: 20,
      maxAge: 35,
      preferredGenders: ["female", "non_binary"],
      verifiedOnly: true,
    },
  };

  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(26), gender: "non_binary", isVerified: true },
      context,
    ),
    true,
  );
  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(26), gender: "female", isVerified: false },
      context,
    ),
    false,
  );
  assert.equal(
    matchesCandidatePreferences(
      { dateOfBirth: dobForAge(26), gender: "male", isVerified: true },
      context,
    ),
    false,
  );
});

test("treats Any Where (1000+ km) as unlimited distance", () => {
  const anywhereContext = {
    viewerGender: "male",
    viewerLatitude: HYDERABAD.lat,
    viewerLongitude: HYDERABAD.lon,
    preferences: {
      minAge: 18,
      maxAge: 60,
      maxDistanceKm: UNLIMITED_DISTANCE_KM,
    },
  };

  assert.equal(
    matchesCandidatePreferences(
      {
        dateOfBirth: dobForAge(25),
        gender: "female",
        latitude: MUMBAI.lat,
        longitude: MUMBAI.lon,
      },
      anywhereContext,
    ),
    true,
  );
});

test("classifies eligible candidates into Wave 1, Wave 2, and Wave 3 while keeping base rules strict", () => {
  const context = {
    viewerGender: "female",
    viewerLatitude: HYDERABAD.lat,
    viewerLongitude: HYDERABAD.lon,
    preferences: {
      minAge: 22,
      maxAge: 26,
      maxDistanceKm: 25,
      religionPreferences: ["Hindu"],
    },
  };

  // Wave 1: exact match on age, distance, religion
  const wave1 = evaluateFeedCandidateTier(
    {
      dateOfBirth: dobForAge(25),
      gender: "male",
      religion: "Hindu",
      latitude: SECUNDERABAD.lat,
      longitude: SECUNDERABAD.lon,
      isVerified: true,
    },
    context,
  );
  assert.equal(wave1?.tier, 1);

  // Wave 2: close match (nearby + exact age, different religion)
  const wave2 = evaluateFeedCandidateTier(
    {
      dateOfBirth: dobForAge(25),
      gender: "male",
      religion: "Muslim",
      latitude: SECUNDERABAD.lat,
      longitude: SECUNDERABAD.lon,
    },
    context,
  );
  assert.equal(wave2?.tier, 2);

  // Wave 3: explore fallback (far away, outside close age, different religion)
  const wave3 = evaluateFeedCandidateTier(
    {
      dateOfBirth: dobForAge(35),
      gender: "male",
      religion: "Christian",
      latitude: MUMBAI.lat,
      longitude: MUMBAI.lon,
    },
    context,
  );
  assert.equal(wave3?.tier, 3);

  // Strict base exclusions: wrong gender or underage (<18)
  assert.equal(
    matchesStrictBaseRules(
      { dateOfBirth: dobForAge(24), gender: "female" },
      context,
    ),
    false,
  );
  assert.equal(
    evaluateFeedCandidateTier(
      { dateOfBirth: dobForAge(17), gender: "male", religion: "Hindu" },
      context,
    ),
    null,
  );
});

test("enforces 1-hour dislike cooldown boundary and preserves items on shuffle", () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  const fiftyNineMinsAgo = new Date(now - 59 * 60 * 1000);
  const sixtyOneMinsAgo = new Date(now - 61 * 60 * 1000);

  assert.equal(isDislikeWithinCooldown(fiftyNineMinsAgo, now, 60), true);
  assert.equal(isDislikeWithinCooldown(sixtyOneMinsAgo, now, 60), false);

  const shuffled = shuffleCandidates(["a", "b", "c", "d"]);
  assert.deepEqual([...shuffled].sort(), ["a", "b", "c", "d"]);
});

test("matches Wave 2 on shared habits and vibes even when partner preferences differ", () => {
  const context = {
    viewerGender: "female",
    viewerLatitude: HYDERABAD.lat,
    viewerLongitude: HYDERABAD.lon,
    viewerHabits: {
      foodPreference: "Vegetarian",
      drinking: "Never",
      smoking: "No",
      vibes: ["Caring", "Deep Talks"],
    },
    preferences: {
      minAge: 22,
      maxAge: 26,
      maxDistanceKm: 25,
      religionPreferences: ["Hindu"],
    },
  };

  // Far city, older age, different religion — still Wave 2 because habits & vibes match
  const closeByHabits = evaluateFeedCandidateTier(
    {
      dateOfBirth: dobForAge(35),
      gender: "male",
      religion: "Christian",
      latitude: MUMBAI.lat,
      longitude: MUMBAI.lon,
      foodPreference: "Vegetarian",
      drinking: "Never",
      smoking: "No",
      vibes: ["Caring", "Adventurous"],
    },
    context,
  );
  assert.equal(closeByHabits?.tier, 2);

  // Far city, older age, different religion, zero habit/vibe match -> Wave 3 fallback
  const noHabitsMatch = evaluateFeedCandidateTier(
    {
      dateOfBirth: dobForAge(35),
      gender: "male",
      religion: "Christian",
      latitude: MUMBAI.lat,
      longitude: MUMBAI.lon,
      foodPreference: "Non-Vegetarian",
      drinking: "Frequently",
      smoking: "Regularly",
      vibes: ["Classy"],
    },
    context,
  );
  assert.equal(noHabitsMatch?.tier, 3);
});
