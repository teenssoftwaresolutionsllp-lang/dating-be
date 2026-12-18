import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCompareFacesOutcome } from "./services/rekognition.service";
import AiImageDetectionService from "./services/ai-image-detection.service";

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

test("metadata scanner rejects AI-generated markers (c2pa / made with google ai)", () => {
  const fakeBuf = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from("Made with Google AI Imagen 3 c2pa.actions"),
  ]);
  const res = AiImageDetectionService.scanMetadataForAiMarkers(fakeBuf);
  assert.equal(res.rejected, true);
  assert.equal(res.isAiGenerated, true);
  assert.equal(res.code, "AI_GENERATED_IMAGE_NOT_SUPPORTED");
});

test("metadata scanner rejects AI-editor markers (FaceApp / Remini)", () => {
  const fakeBuf = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from("Edited with FaceApp Pro"),
  ]);
  const res = AiImageDetectionService.scanMetadataForAiMarkers(fakeBuf);
  assert.equal(res.rejected, true);
  assert.equal(res.isAiEdited, true);
  assert.equal(res.code, "AI_EDITED_IMAGE_NOT_SUPPORTED");
});

test("metadata scanner accepts clean camera JPEG header", () => {
  const realBuf = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from("Apple iPhone 15 Pro HDR Camera"),
  ]);
  const res = AiImageDetectionService.scanMetadataForAiMarkers(realBuf);
  assert.equal(res.rejected, false);
});

test("pixel evaluator rejects photorealistic AI-generated images above threshold", () => {
  const res = AiImageDetectionService.evaluateSightengineScores(0.86, 0.1);
  assert.equal(res.rejected, true);
  assert.equal(res.isAiGenerated, true);
  assert.equal(res.code, "AI_GENERATED_IMAGE_NOT_SUPPORTED");
});

test("pixel evaluator rejects same-face AI-edited / deepfake images above threshold", () => {
  const res = AiImageDetectionService.evaluateSightengineScores(0.15, 0.82);
  assert.equal(res.rejected, true);
  assert.equal(res.isAiEdited, true);
  assert.equal(res.code, "AI_EDITED_IMAGE_NOT_SUPPORTED");
});

test("pixel evaluator accepts natural real photos below thresholds", () => {
  const res = AiImageDetectionService.evaluateSightengineScores(0.06, 0.04);
  assert.equal(res.rejected, false);
  assert.equal(res.isAiGenerated, false);
  assert.equal(res.isAiEdited, false);
});

test("detectAiPixelsAndEdits calls Sightengine and catches deepfaked portrait", async () => {
  const prevUser = process.env.SIGHTENGINE_API_USER;
  const prevSecret = process.env.SIGHTENGINE_API_SECRET;
  process.env.SIGHTENGINE_API_USER = "test-user";
  process.env.SIGHTENGINE_API_SECRET = "test-secret";

  try {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          status: "success",
          type: { ai_generated: 0.12, deepfake: 0.91 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await AiImageDetectionService.detectAiPixelsAndEdits(
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      "selfie_edit.jpg",
      mockFetch,
    );
    assert.equal(result.rejected, true);
    assert.equal(result.isAiEdited, true);
    assert.equal(result.code, "AI_EDITED_IMAGE_NOT_SUPPORTED");
  } finally {
    if (prevUser === undefined) delete process.env.SIGHTENGINE_API_USER;
    else process.env.SIGHTENGINE_API_USER = prevUser;
    if (prevSecret === undefined) delete process.env.SIGHTENGINE_API_SECRET;
    else process.env.SIGHTENGINE_API_SECRET = prevSecret;
  }
});

test("validation SHA-256 cache prevents duplicate checks per user and primary role", () => {
  AiImageDetectionService.clearValidationCache();
  const sampleBuf = Buffer.from("sample-real-photo-bytes-123");

  assert.equal(AiImageDetectionService.isBufferValidated("user-1", true, sampleBuf), false);
  AiImageDetectionService.markBufferValidated("user-1", true, sampleBuf);

  assert.equal(AiImageDetectionService.isBufferValidated("user-1", true, sampleBuf), true);
  assert.equal(AiImageDetectionService.isBufferValidated("user-1", false, sampleBuf), false);
  assert.equal(AiImageDetectionService.isBufferValidated("user-2", true, sampleBuf), false);
});
