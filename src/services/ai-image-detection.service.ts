import { createHash } from "node:crypto";

export type AiPhotoRejectionCode =
  | "AI_GENERATED_IMAGE_NOT_SUPPORTED"
  | "AI_EDITED_IMAGE_NOT_SUPPORTED"
  | "AI_DETECTOR_UNAVAILABLE";

export interface AiDetectionOutcome {
  rejected: boolean;
  isAiGenerated: boolean;
  isAiEdited: boolean;
  code?: AiPhotoRejectionCode;
  reason?: string;
  provider: "metadata" | "sightengine" | "unconfigured";
  scores?: {
    genai: number;
    deepfake: number;
  };
}

const AI_GENERATOR_METADATA_KEYWORDS = [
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
  "c2pa.actions",
  "c2pa",
  "jumbf",
  "trainedalgorithmicmedia",
  "digitalcomposite",
  "made with google ai",
  "synthid",
  "imagen",
  "gpt-image",
  "chatgpt",
  "openai",
  "sora",
  "meta ai",
  "imagine with meta ai",
  "grok",
  "ideogram",
  "recraft",
  "kling",
  "flux.1",
  "black forest labs",
  "civitai",
  "negative prompt:",
];

const AI_EDITOR_METADATA_KEYWORDS = [
  "faceapp",
  "remini",
  "lensa",
  "facetune",
  "meitu",
  "beautyplus",
  "picsart",
];

const DEFAULT_GENAI_THRESHOLD = 0.7;
const DEFAULT_DEEPFAKE_THRESHOLD = 0.7;
const DEFAULT_TIMEOUT_MS = 6000;
const VALIDATION_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_VALIDATION_CACHE_ENTRIES = 500;

const validatedPhotoCache = new Map<string, number>();

function parsePositiveThreshold(envValue: string | undefined, fallback: number): number {
  if (!envValue) return fallback;
  const parsed = Number.parseFloat(envValue);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    return fallback;
  }
  return parsed;
}

function inferImageMimeType(buffer: Buffer, filename?: string): string {
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "image/png";
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "image/webp";
  }
  const lowerName = (filename || "").toLowerCase();
  if (lowerName.endsWith(".png")) return "image/png";
  if (lowerName.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

function buildValidationCacheKey(
  userId: string,
  isPrimary: boolean,
  buffer: Buffer,
): string {
  const hash = createHash("sha256").update(buffer).digest("hex");
  return `${userId}:${isPrimary ? "primary" : "gallery"}:${hash}`;
}

export class AiImageDetectionService {
  public static get genaiThreshold(): number {
    return parsePositiveThreshold(
      process.env.AI_DETECTION_GENAI_THRESHOLD,
      DEFAULT_GENAI_THRESHOLD,
    );
  }

  public static get deepfakeThreshold(): number {
    return parsePositiveThreshold(
      process.env.AI_DETECTION_DEEPFAKE_THRESHOLD,
      DEFAULT_DEEPFAKE_THRESHOLD,
    );
  }

  public static isStrictFailClosed(): boolean {
    return process.env.AI_DETECTION_STRICT_FAIL_CLOSED?.trim().toLowerCase() === "true";
  }

  public static isSightengineConfigured(): boolean {
    return Boolean(
      process.env.SIGHTENGINE_API_USER?.trim() &&
      process.env.SIGHTENGINE_API_SECRET?.trim(),
    );
  }

  /**
   * Returns true if this exact image buffer was already validated for the user & slot role recently.
   */
  public static isBufferValidated(
    userId: string,
    isPrimary: boolean,
    buffer: Buffer,
  ): boolean {
    const key = buildValidationCacheKey(userId, isPrimary, buffer);
    const expiresAt = validatedPhotoCache.get(key);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      validatedPhotoCache.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Caches a validated buffer hash for 15 minutes to avoid duplicate paid checks on onboarding "Next".
   */
  public static markBufferValidated(
    userId: string,
    isPrimary: boolean,
    buffer: Buffer,
  ): void {
    const now = Date.now();
    for (const [k, exp] of validatedPhotoCache.entries()) {
      if (exp <= now) validatedPhotoCache.delete(k);
    }
    if (validatedPhotoCache.size >= MAX_VALIDATION_CACHE_ENTRIES) {
      const oldestKey = validatedPhotoCache.keys().next().value;
      if (oldestKey) validatedPhotoCache.delete(oldestKey);
    }
    const key = buildValidationCacheKey(userId, isPrimary, buffer);
    validatedPhotoCache.set(key, now + VALIDATION_CACHE_TTL_MS);
  }

  public static clearValidationCache(): void {
    validatedPhotoCache.clear();
  }

  /**
   * Layer 1 (Free, instant): Scans raw header/footer/PNG chunks for AI generator or AI editor signatures.
   */
  public static scanMetadataForAiMarkers(imageBuffer: Buffer): AiDetectionOutcome {
    try {
      const isPng =
        imageBuffer.length >= 8 &&
        imageBuffer[0] === 0x89 &&
        imageBuffer[1] === 0x50 &&
        imageBuffer[2] === 0x4e &&
        imageBuffer[3] === 0x47;

      const headBytes = Math.min(imageBuffer.length, isPng ? 256 * 1024 : 64 * 1024);
      const tailBytes = Math.min(imageBuffer.length, 64 * 1024);
      const head = imageBuffer.toString("binary", 0, headBytes).toLowerCase();
      const tail = imageBuffer
        .toString("binary", Math.max(0, imageBuffer.length - tailBytes))
        .toLowerCase();
      const combined = `${head} ${tail}`;

      for (const kw of AI_EDITOR_METADATA_KEYWORDS) {
        if (combined.includes(kw)) {
          console.warn(
            `⚠️ [AI Detection] Found AI photo editor signature in metadata: "${kw}"`,
          );
          return {
            rejected: true,
            isAiGenerated: false,
            isAiEdited: true,
            code: "AI_EDITED_IMAGE_NOT_SUPPORTED",
            reason:
              "Heavily AI-edited or face-altered photos are not allowed. Please upload a natural, unedited photo.",
            provider: "metadata",
          };
        }
      }

      for (const kw of AI_GENERATOR_METADATA_KEYWORDS) {
        if (combined.includes(kw)) {
          console.warn(
            `⚠️ [AI Detection] Found AI generator signature in metadata: "${kw}"`,
          );
          return {
            rejected: true,
            isAiGenerated: true,
            isAiEdited: false,
            code: "AI_GENERATED_IMAGE_NOT_SUPPORTED",
            reason:
              "AI-generated photos are not allowed. Please upload a real, unedited photo of yourself.",
            provider: "metadata",
          };
        }
      }
    } catch {
      // Ignore metadata decode errors and continue to pixel detection
    }

    return {
      rejected: false,
      isAiGenerated: false,
      isAiEdited: false,
      provider: "metadata",
    };
  }

  /**
   * Layer 2 (Pixel-level AI & face-edit detection):
   * Calls Sightengine `genai,deepfake` to catch photorealistic AI images and same-face AI edits
   * even after screenshots or JPEG re-compression strip metadata.
   */
  public static async detectAiPixelsAndEdits(
    imageBuffer: Buffer,
    filename?: string,
    fetchImpl: typeof fetch = fetch,
  ): Promise<AiDetectionOutcome> {
    if (!this.isSightengineConfigured()) {
      if (this.isStrictFailClosed()) {
        return {
          rejected: true,
          isAiGenerated: false,
          isAiEdited: false,
          code: "AI_DETECTOR_UNAVAILABLE",
          reason:
            "Photo authenticity check is temporarily unavailable. Please try again shortly.",
          provider: "unconfigured",
        };
      }
      return {
        rejected: false,
        isAiGenerated: false,
        isAiEdited: false,
        provider: "unconfigured",
      };
    }

    const apiUser = process.env.SIGHTENGINE_API_USER!.trim();
    const apiSecret = process.env.SIGHTENGINE_API_SECRET!.trim();
    const timeoutMs =
      Number.parseInt(process.env.AI_DETECTION_TIMEOUT_MS || "", 10) ||
      DEFAULT_TIMEOUT_MS;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const mimeType = inferImageMimeType(imageBuffer, filename);
      const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
      const formData = new FormData();
      formData.append("models", "genai,deepfake");
      formData.append("api_user", apiUser);
      formData.append("api_secret", apiSecret);
      formData.append(
        "media",
        new Blob([new Uint8Array(imageBuffer)], { type: mimeType }),
        filename || `photo.${ext}`,
      );

      const response = await fetchImpl("https://api.sightengine.com/1.0/check.json", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Sightengine HTTP ${response.status}`);
      }

      const payload = (await response.json()) as {
        status?: string;
        type?: { ai_generated?: number; deepfake?: number };
        error?: { message?: string };
      };

      if (payload.status && payload.status !== "success") {
        throw new Error(payload.error?.message || `Sightengine status: ${payload.status}`);
      }

      const genaiScore = Number(payload.type?.ai_generated ?? 0);
      const deepfakeScore = Number(payload.type?.deepfake ?? 0);

      return this.evaluateSightengineScores(genaiScore, deepfakeScore);
    } catch (err: any) {
      console.warn(
        "⚠️ [AI Detection] Sightengine pixel check failed:",
        err?.message || err,
      );
      if (this.isStrictFailClosed()) {
        return {
          rejected: true,
          isAiGenerated: false,
          isAiEdited: false,
          code: "AI_DETECTOR_UNAVAILABLE",
          reason:
            "Unable to verify photo authenticity right now. Please try again in a moment.",
          provider: "sightengine",
        };
      }
      return {
        rejected: false,
        isAiGenerated: false,
        isAiEdited: false,
        provider: "sightengine",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public static evaluateSightengineScores(
    genaiScore: number,
    deepfakeScore: number,
  ): AiDetectionOutcome {
    const scores = {
      genai: Math.round(genaiScore * 1000) / 1000,
      deepfake: Math.round(deepfakeScore * 1000) / 1000,
    };

    if (genaiScore >= this.genaiThreshold) {
      console.warn(
        `⚠️ [AI Detection] Sightengine flagged AI-generated image (genai=${scores.genai})`,
      );
      return {
        rejected: true,
        isAiGenerated: true,
        isAiEdited: false,
        code: "AI_GENERATED_IMAGE_NOT_SUPPORTED",
        reason:
          "AI-generated photos are not allowed. Please upload a real, unedited photo of yourself.",
        provider: "sightengine",
        scores,
      };
    }

    if (deepfakeScore >= this.deepfakeThreshold) {
      console.warn(
        `⚠️ [AI Detection] Sightengine flagged AI-edited/deepfake face (deepfake=${scores.deepfake})`,
      );
      return {
        rejected: true,
        isAiGenerated: false,
        isAiEdited: true,
        code: "AI_EDITED_IMAGE_NOT_SUPPORTED",
        reason:
          "Heavily AI-edited or face-altered photos are not allowed. Please upload a natural, unedited photo.",
        provider: "sightengine",
        scores,
      };
    }

    return {
      rejected: false,
      isAiGenerated: false,
      isAiEdited: false,
      provider: "sightengine",
      scores,
    };
  }
}

export default AiImageDetectionService;
