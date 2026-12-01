import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateDistanceKm,
  matchesCandidatePreferences,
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
