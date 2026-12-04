import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCompareFacesOutcome } from "./services/rekognition.service";

test("main profile accepts a solo matching photo", () => {
  const result = evaluateCompareFacesOutcome(
    [{ Similarity: 96.4 }],
    [],
    80,
    "main_profile",
  );
  assert.equal(result.isMatch, true);
  assert.equal(result.similarity, 96.4);
});

test("main profile rejects group photo containing the verified user and another face", () => {
  const result = evaluateCompareFacesOutcome(
    [{ Similarity: 94.2 }],
    [{ Confidence: 99.1 }],
    80,
    "main_profile",
  );
  assert.equal(result.isMatch, false);
  assert.match(result.error ?? "", /Group photo detected/i);
});

test("main profile rejects photo with multiple matched faces", () => {
  const result = evaluateCompareFacesOutcome(
    [{ Similarity: 92 }, { Similarity: 85 }],
    [],
    80,
    "main_profile",
  );
  assert.equal(result.isMatch, false);
  assert.match(result.error ?? "", /Group photo detected/i);
});

test("main profile rejects solo photo of a different person with mismatch message", () => {
  const result = evaluateCompareFacesOutcome(
    [],
    [{ Confidence: 99.5 }],
    80,
    "main_profile",
  );
  assert.equal(result.isMatch, false);
  assert.match(result.error ?? "", /does not match your verified selfie/i);
});
