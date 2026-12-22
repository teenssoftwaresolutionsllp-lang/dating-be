import assert from "node:assert/strict";
import test from "node:test";
import { calculateAge, isAtLeastAge } from "./utils/trustScore";
import { verifyDocumentDobFromText } from "./services/rekognition.service";
import { profileUpdateSchema } from "./validation/profile.validation";

const REF_DATE = new Date(2026, 11, 9); // 2026-12-09 local calendar date

test("calculates age accurately including exact 18th birthday today", () => {
  assert.equal(calculateAge("2008-12-09", REF_DATE), 18);
  assert.equal(isAtLeastAge("2008-12-09", 18, REF_DATE), true);

  assert.equal(calculateAge("2008-12-10", REF_DATE), 17);
  assert.equal(isAtLeastAge("2008-12-10", 18, REF_DATE), false);

  assert.equal(isAtLeastAge("invalid-date", 18, REF_DATE), false);
});

test("extracts Aadhaar DOB while ignoring Download/Issue dates", () => {
  const aadhaarText = `
    government of india
    download date: 01/03/2024
    lokesh kumar
    dob : 09/12/2008
    male
    1234 5678 9012
  `;

  const matchResult = verifyDocumentDobFromText(
    aadhaarText,
    "2008-12-09",
    REF_DATE,
  );
  assert.equal(matchResult.valid, true);
  assert.equal(matchResult.detectedDob, "2008-12-09");

  const mismatchResult = verifyDocumentDobFromText(
    aadhaarText,
    "2000-06-15",
    REF_DATE,
  );
  assert.equal(mismatchResult.valid, false);
  assert.equal(mismatchResult.code, "KYC_DOB_MISMATCH");
});

test("supports named months and ignores Valid/Expiry dates on Driving License / Passport", () => {
  const dlText = `
    driving licence
    issue date: 10-01-2022
    date of birth: 15-Jun-2000
    valid till: 14-Jun-2040
  `;

  const res = verifyDocumentDobFromText(dlText, "2000-06-15", REF_DATE);
  assert.equal(res.valid, true);
  assert.equal(res.detectedDob, "2000-06-15");
});

test("supports PAN card unlabeled DOB and detects DOB mismatch", () => {
  const panText = `
    income tax department
    govt. of india
    permanent account number
    abcde1234f
    15/06/2000
  `;

  assert.equal(
    verifyDocumentDobFromText(panText, "2000-06-15", REF_DATE).valid,
    true,
  );
  const mismatch = verifyDocumentDobFromText(panText, "1999-06-15", REF_DATE);
  assert.equal(mismatch.valid, false);
  assert.equal(mismatch.code, "KYC_DOB_MISMATCH");
});

test("restricts under-18 Gov IDs even when DOB matches or profile DOB was 18+", () => {
  const minorAadhaar = `
    government of india
    dob: 15/06/2010
    female
  `;

  // Matched minor DOB -> app is restricted
  const matchedMinor = verifyDocumentDobFromText(
    minorAadhaar,
    "2010-06-15",
    REF_DATE,
  );
  assert.equal(matchedMinor.valid, false);
  assert.equal(matchedMinor.code, "UNDERAGE_RESTRICTED");

  // Spoofed 18+ profile DOB with real minor Gov ID -> still app is restricted
  const spoofedMinor = verifyDocumentDobFromText(
    minorAadhaar,
    "2000-06-15",
    REF_DATE,
  );
  assert.equal(spoofedMinor.valid, false);
  assert.equal(spoofedMinor.code, "UNDERAGE_RESTRICTED");
});

test("supports Year of Birth Aadhaar cards and rejects unreadable DOB", () => {
  const yobAdultText = `
    government of india
    year of birth : 2002
    male
  `;
  assert.equal(
    verifyDocumentDobFromText(yobAdultText, "2002-05-10", REF_DATE).valid,
    true,
  );
  assert.equal(
    verifyDocumentDobFromText(yobAdultText, "2001-05-10", REF_DATE).code,
    "KYC_DOB_MISMATCH",
  );

  const yobMinorText = `
    government of india
    year of birth: 2011
  `;
  assert.equal(
    verifyDocumentDobFromText(yobMinorText, "2000-01-01", REF_DATE).code,
    "UNDERAGE_RESTRICTED",
  );

  const unreadableText = `
    government of india
    aadhaar card
  `;
  assert.equal(
    verifyDocumentDobFromText(unreadableText, "2000-01-01", REF_DATE).code,
    "KYC_DOB_UNREADABLE",
  );
});

test("profileUpdateSchema allows exact 18+ today and rejects under-18 DOB", () => {
  const today = new Date();
  const exact18Iso = `${today.getFullYear() - 18}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const validParse = profileUpdateSchema.safeParse({ dateOfBirth: exact18Iso });
  assert.equal(validParse.success, true);

  const minorIso = `${today.getFullYear() - 17}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const minorParse = profileUpdateSchema.safeParse({ dateOfBirth: minorIso });
  assert.equal(minorParse.success, false);
});
