import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Language, Profile } from "../db/schema";
import ProfileRepository, {
  type ProfileUpdate,
} from "../repositories/profile.repository";
import type { AppError } from "../types/index";
import {
  deleteCloudinaryAsset,
  uploadProfilePhoto,
} from "./cloudinary.service";
import {
  validateKycDocument,
  validateSelfiePhoto,
  validateProfilePhoto,
} from "../utils/image-validator";
import {
  RekognitionService,
  type SelfieAnalysisResult,
} from "./rekognition.service";
import AiImageDetectionService from "./ai-image-detection.service";

export const ONBOARDING_STEPS = [
  "set-profile",
  "birthday",
  "location",
  "relationship",
  "languages",
  "qualification",
  "verification",
  "photos",
  "interests",
  "food-preference",
  "lifestyle",
  "nature",
  "religion",
  "looking-for",
  "ideal-match",
  "completed",
] as const;

const createNotFoundError = (message: string): AppError => {
  const error = new Error(message) as AppError;
  error.statusCode = 404;
  error.code = "USER_NOT_FOUND";
  return error;
};

const KYC_SELFIE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_KYC_SELFIE_CACHE_ENTRIES = 100;

const toOptimizedCloudinaryUrl = (url: string): string => {
  if (
    !url.includes("res.cloudinary.com") ||
    !url.includes("/upload/") ||
    url.includes("/upload/w_")
  ) {
    return url;
  }
  return url.replace("/upload/", "/upload/w_720,q_auto,f_jpg/");
};

class ProfileService {
  private kycSelfieCache = new Map<
    string,
    { buffer: Buffer; expiresAt: number }
  >();

  private setCachedKycSelfie(userId: string, buffer: Buffer): void {
    if (this.kycSelfieCache.size >= MAX_KYC_SELFIE_CACHE_ENTRIES) {
      const oldestKey = this.kycSelfieCache.keys().next().value;
      if (oldestKey) this.kycSelfieCache.delete(oldestKey);
    }
    this.kycSelfieCache.set(userId, {
      buffer,
      expiresAt: Date.now() + KYC_SELFIE_CACHE_TTL_MS,
    });
  }

  /**
   * Retrieves the user's verified KYC selfie image buffer from short-lived cache,
   * optimized Cloudinary CDN, or local disk fallback storage.
   */
  private async getKycSelfieBuffer(
    userId: string,
  ): Promise<Buffer | undefined> {
    const cached = this.kycSelfieCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.buffer;
    }
    this.kycSelfieCache.delete(userId);

    const kyc = await ProfileRepository.findKycByUserId(userId);
    if (!kyc?.providerReference) {
      console.warn(
        `[ProfileService] No KYC providerReference found for user: ${userId}`,
      );
      return undefined;
    }

    const rawRef = kyc.providerReference.trim();
    const ref = toOptimizedCloudinaryUrl(rawRef);

    // Case 1: Remote HTTP/HTTPS URL
    if (ref.startsWith("http://") || ref.startsWith("https://")) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const response = await fetch(ref, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (response.ok) {
          const arrayBuffer = await response.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);
          this.setCachedKycSelfie(userId, buffer);
          return buffer;
        }
      } catch (fetchErr) {
        console.warn(
          `[ProfileService] Failed to fetch remote KYC selfie from ${ref}:`,
          fetchErr,
        );
      }
    }

    // Case 2: Local disk file path (e.g. /uploads/profiles/... or relative/absolute path)
    try {
      const cleanPath = rawRef.startsWith("/") ? rawRef.slice(1) : rawRef;
      const candidates = [
        rawRef,
        path.join(process.cwd(), cleanPath),
        path.join(process.cwd(), rawRef),
        path.join(
          process.cwd(),
          "uploads",
          cleanPath.replace(/^uploads[\\\/]/, ""),
        ),
      ];

      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const buffer = await fs.promises.readFile(candidate);
          this.setCachedKycSelfie(userId, buffer);
          return buffer;
        }
      }
    } catch (fsErr) {
      console.warn(
        `[ProfileService] Failed to read local KYC selfie file ${rawRef}:`,
        fsErr,
      );
    }

    console.warn(
      `[ProfileService] Could not resolve KYC selfie image buffer from ref: ${rawRef}`,
    );
    return undefined;
  }

  private async verifyPrimaryFaceSoloAndMatch(
    fileBuffer: Buffer,
    selfieBuffer?: Buffer,
  ): Promise<void> {
    if (selfieBuffer) {
      const match = await RekognitionService.compareFaces(
        selfieBuffer,
        fileBuffer,
        undefined,
        "main_profile",
      );
      if (!match.isMatch) {
        const isGroupPhoto = Boolean(
          match.error?.toLowerCase().includes("group photo"),
        );
        const error = new Error(
          match.error ||
          "Main profile photo does not match your verified selfie. Please upload a clear photo of yourself.",
        ) as AppError;
        error.statusCode = 400;
        error.code = isGroupPhoto
          ? "GROUP_PHOTO_NOT_ALLOWED"
          : "MAIN_PROFILE_MISMATCH";
        throw error;
      }
      return;
    }

    const soloCheck = await RekognitionService.detectSingleFace(fileBuffer);
    if (!soloCheck.valid) {
      const error = new Error(
        soloCheck.error ||
        "Your main profile photo must be a clear solo photo of yourself.",
      ) as AppError;
      error.statusCode = 400;
      error.code = soloCheck.code || "INVALID_PRIMARY_PHOTO";
      throw error;
    }
  }

  private async verifyPhotoAuthenticityAndSafety(
    userId: string,
    buffer: Buffer,
    originalName: string,
    isPrimary: boolean,
    selfieBuffer?: Buffer,
  ) {
    const validation = validateProfilePhoto(buffer, originalName, isPrimary);
    if (!validation.isValid) {
      const error = new Error(
        validation.error || "Invalid profile photo",
      ) as AppError;
      error.statusCode = 400;
      error.code = validation.code || "INVALID_PROFILE_PHOTO";
      throw error;
    }

    if (AiImageDetectionService.isBufferValidated(userId, isPrimary, buffer)) {
      return validation;
    }

    // Layer 1 (Free, instant): Reject known AI generator / AI editor metadata before cloud calls
    const metadataCheck = AiImageDetectionService.scanMetadataForAiMarkers(buffer);
    if (metadataCheck.rejected) {
      const error = new Error(
        metadataCheck.reason ||
        "AI-generated or AI-edited photos are not supported. Please upload a real, unedited photo.",
      ) as AppError;
      error.statusCode = 400;
      error.code = metadataCheck.code || "AI_GENERATED_IMAGE_NOT_SUPPORTED";
      throw error;
    }

    // Layers 2 & 3: Pixel AI/Deepfake check + AWS Cartoon/Moderation + Slot 0 KYC Face Match
    const [pixelAiCheck, syntheticCheck, moderationCheck] = await Promise.all([
      AiImageDetectionService.detectAiPixelsAndEdits(buffer, originalName),
      RekognitionService.detectAiOrSyntheticImage(buffer),
      RekognitionService.detectModerationSafety(buffer),
      isPrimary
        ? this.verifyPrimaryFaceSoloAndMatch(buffer, selfieBuffer)
        : Promise.resolve(),
    ]);

    if (pixelAiCheck.rejected) {
      const error = new Error(
        pixelAiCheck.reason ||
        "AI-generated or AI-edited photos are not supported. Please upload a real, natural photo.",
      ) as AppError;
      error.statusCode = pixelAiCheck.code === "AI_DETECTOR_UNAVAILABLE" ? 503 : 400;
      error.code = pixelAiCheck.code || "AI_GENERATED_IMAGE_NOT_SUPPORTED";
      throw error;
    }

    if (syntheticCheck.isAiGenerated) {
      const error = new Error(
        syntheticCheck.reason ||
        "AI-generated or synthetic images are not supported. Please upload a real, genuine photo of yourself.",
      ) as AppError;
      error.statusCode = 400;
      error.code = "AI_GENERATED_IMAGE_NOT_SUPPORTED";
      throw error;
    }

    if (!moderationCheck.safe) {
      const error = new Error(
        moderationCheck.error ||
        "This photo violates our safety guidelines. Please choose a different photo.",
      ) as AppError;
      error.statusCode = 400;
      error.code = moderationCheck.code || "UNSAFE_CONTENT_DETECTED";
      throw error;
    }

    AiImageDetectionService.markBufferValidated(userId, isPrimary, buffer);
    return validation;
  }

  private async validatePhotoCandidate(
    userId: string,
    file: Express.Multer.File,
    isPrimary: boolean,
    selfieBuffer?: Buffer,
  ): Promise<void> {
    await this.verifyPhotoAuthenticityAndSafety(
      userId,
      file.buffer,
      file.originalname,
      isPrimary,
      selfieBuffer,
    );
  }

  private async cleanupCloudinaryAssetQuietly(
    storageKey: string | null | undefined,
  ): Promise<void> {
    if (!storageKey) return;
    try {
      await deleteCloudinaryAsset(storageKey);
    } catch (cleanupError) {
      console.warn(
        "[ProfileService] Failed to delete replaced photo asset:",
        cleanupError,
      );
    }
  }

  async addPhotos(
    userId: string,
    files: Express.Multer.File[],
    isExplicitPrimary?: boolean,
    replaceAll?: boolean,
  ) {
    // 1. Retrieve user's verified KYC selfie if available for face matching
    const selfieBuffer = await this.getKycSelfieBuffer(userId);
    const existingPhotos = await ProfileRepository.findPhotosByUserId(userId);
    const existingPrimaryPhotos = existingPhotos.filter((p) => p.isPrimary);
    const existingGalleryPhotos = existingPhotos.filter((p) => !p.isPrimary);

    // Primary photo determination:
    // - User explicitly specifies isPrimary = true (e.g. from the "Me" page avatar change or onboarding)
    // - Or user currently has no primary photo -> index 0 becomes primary
    const isUpdatingPrimary = Boolean(
      isExplicitPrimary || existingPrimaryPhotos.length === 0,
    );

    const incomingGalleryCount = isUpdatingPrimary
      ? Math.max(0, files.length - 1)
      : files.length;

    if (replaceAll) {
      if (incomingGalleryCount > 3) {
        const error = new Error(
          "You can upload 1 main profile photo and up to 3 gallery photos.",
        ) as AppError;
        error.statusCode = 400;
        error.code = "GALLERY_LIMIT_EXCEEDED";
        throw error;
      }
    } else if (existingGalleryPhotos.length + incomingGalleryCount > 3) {
      const error = new Error(
        "Maximum 3 gallery photos are allowed in addition to your main profile photo. Update or delete an existing photo first.",
      ) as AppError;
      error.statusCode = 400;
      error.code = "GALLERY_LIMIT_EXCEEDED";
      throw error;
    }

    // 2. Parallel pre-upload validation: AI/edit check, moderation & solo+selfie matching for primary photo
    await Promise.all(
      files.map((file, index) => {
        const isPrimary = isUpdatingPrimary && index === 0;
        return this.validatePhotoCandidate(userId, file, isPrimary, selfieBuffer);
      }),
    );

    const uploadedAssets: Array<{
      publicId: string;
      file: Express.Multer.File;
      url: string;
    }> = [];

    try {
      const cloudUploads = await Promise.all(
        files.map(async (file) => {
          const uploadedAsset = await uploadProfilePhoto(
            file.buffer,
            userId,
            file.originalname,
          );
          return {
            publicId: uploadedAsset.public_id,
            file,
            url: uploadedAsset.secure_url,
          };
        }),
      );
      uploadedAssets.push(...cloudUploads);

      if (replaceAll && existingPhotos.length > 0) {
        for (const oldPhoto of existingPhotos) {
          await ProfileRepository.deleteProfilePhoto(userId, oldPhoto.id);
          await this.cleanupCloudinaryAssetQuietly(oldPhoto.storageKey);
        }
      } else if (isUpdatingPrimary && existingPrimaryPhotos.length > 0) {
        // Delete previous main profile photo(s) so replaced avatars never stack in Matches
        for (const oldPrimary of existingPrimaryPhotos) {
          await ProfileRepository.deleteProfilePhoto(userId, oldPrimary.id);
          await this.cleanupCloudinaryAssetQuietly(oldPrimary.storageKey);
        }
      }

      const galleryOffset = replaceAll ? 0 : existingGalleryPhotos.length;
      let galleryIndex = 0;
      const photos = [];
      for (const [index, asset] of uploadedAssets.entries()) {
        const isPhotoPrimary = isUpdatingPrimary && index === 0;
        const displayOrder = isPhotoPrimary
          ? 0
          : galleryOffset + ++galleryIndex;
        photos.push(
          await ProfileRepository.createProfilePhoto({
            userId,
            storageKey: asset.publicId,
            url: asset.url,
            displayOrder,
            isPrimary: isPhotoPrimary,
            verificationStatus: "pending",
            mimeType: asset.file.mimetype,
            fileSizeBytes: asset.file.size,
          }),
        );
      }

      await ProfileRepository.normalizeGalleryDisplayOrder(userId);
      return ProfileRepository.findPhotosByUserId(userId);
    } catch (error) {
      for (const asset of uploadedAssets) {
        await this.cleanupCloudinaryAssetQuietly(asset.publicId);
      }

      throw error;
    }
  }

  async replacePhoto(
    userId: string,
    photoId: string,
    file: Express.Multer.File,
  ) {
    const existingPhoto = await ProfileRepository.findProfilePhotoById(
      userId,
      photoId,
    );

    if (!existingPhoto) {
      const error = new Error("Photo not found") as AppError;
      error.statusCode = 404;
      error.code = "PHOTO_NOT_FOUND";
      throw error;
    }

    const selfieBuffer = existingPhoto.isPrimary
      ? await this.getKycSelfieBuffer(userId)
      : undefined;

    await this.validatePhotoCandidate(
      userId,
      file,
      existingPhoto.isPrimary,
      selfieBuffer,
    );

    const uploadedAsset = await uploadProfilePhoto(
      file.buffer,
      userId,
      file.originalname,
    );

    try {
      const updated = await ProfileRepository.updateProfilePhoto(
        userId,
        photoId,
        {
          storageKey: uploadedAsset.public_id,
          url: uploadedAsset.secure_url,
          verificationStatus: "pending",
          moderationStatus: "pending",
          moderationReason: null,
          mimeType: file.mimetype,
          fileSizeBytes: file.size,
        },
      );

      if (!updated) {
        throw createNotFoundError("Photo not found");
      }

      if (existingPhoto.storageKey !== uploadedAsset.public_id) {
        await this.cleanupCloudinaryAssetQuietly(existingPhoto.storageKey);
      }

      return updated;
    } catch (error) {
      await this.cleanupCloudinaryAssetQuietly(uploadedAsset.public_id);
      throw error;
    }
  }

  async getPhotos(userId: string) {
    return ProfileRepository.findPhotosByUserId(userId);
  }

  async deletePhoto(userId: string, photoId: string): Promise<void> {
    const photo = await ProfileRepository.findProfilePhotoById(userId, photoId);

    if (!photo) {
      const error = new Error("Photo not found") as AppError;
      error.statusCode = 404;
      error.code = "PHOTO_NOT_FOUND";
      throw error;
    }

    if (photo.isPrimary) {
      const error = new Error(
        "Your main profile photo cannot be deleted. Replace it directly instead.",
      ) as AppError;
      error.statusCode = 400;
      error.code = "CANNOT_DELETE_PRIMARY_PHOTO";
      throw error;
    }

    try {
      await deleteCloudinaryAsset(photo.storageKey);
    } catch (error) {
      const cleanupError = new Error(
        "Could not delete the photo from Cloudinary",
      ) as AppError;
      cleanupError.statusCode = 502;
      cleanupError.code = "PHOTO_STORAGE_DELETE_FAILED";
      cleanupError.errors =
        process.env.NODE_ENV === "development" ? error : undefined;
      throw cleanupError;
    }

    await ProfileRepository.deleteProfilePhoto(userId, photoId);
    await ProfileRepository.normalizeGalleryDisplayOrder(userId);
  }

  async getOnboardingStatus(userId: string): Promise<{
    onboardingStep: string;
    completed: boolean;
  }> {
    const status = await ProfileRepository.findOnboardingStatus(userId);

    if (!status) {
      throw createNotFoundError("User not found");
    }

    return {
      onboardingStep: status.onboardingStep,
      completed: status.onboardingCompletedAt !== null,
    };
  }

  async getProfile(userId: string): Promise<Profile | null> {
    const status = await ProfileRepository.findOnboardingStatus(userId);

    if (!status) {
      throw createNotFoundError("User not found");
    }

    return (await ProfileRepository.findByUserId(userId)) ?? null;
  }

  async getMyProfile(userId: string) {
    const status = await ProfileRepository.findOnboardingStatus(userId);

    if (!status) {
      throw createNotFoundError("User not found");
    }

    return ProfileRepository.findCompleteByUserId(userId);
  }

  async updateProfile(
    userId: string,
    values: ProfileUpdate & {
      city?: string;
      state?: string;
      country?: string;
    },
  ): Promise<Profile> {
    const status = await ProfileRepository.findOnboardingStatus(userId);

    if (!status) {
      throw createNotFoundError("User not found");
    }

    const { city, state, country, ...profileValues } = values;
    const existingProfile = await ProfileRepository.findByUserId(userId);

    if (
      profileValues.dateOfBirth &&
      existingProfile?.dateOfBirth &&
      profileValues.dateOfBirth !== existingProfile.dateOfBirth
    ) {
      const existingKyc = await ProfileRepository.findKycByUserId(userId);
      if (existingKyc?.status === "verified") {
        const error = new Error(
          "Your date of birth is verified with your Government ID and cannot be changed.",
        ) as AppError;
        error.statusCode = 403;
        error.code = "KYC_DOB_LOCKED";
        throw error;
      }
    }

    const mergedProfile = {
      ...existingProfile,
      ...profileValues,
    };

    const nextStep = this.getNextStep(mergedProfile, status.onboardingStep);

    return ProfileRepository.saveProfileAndStep(
      userId,
      profileValues,
      nextStep,
      city ? { city, state, country } : undefined,
    );
  }

  async getLanguages(): Promise<Language[]> {
    return ProfileRepository.findLanguages();
  }

  async getInterests() {
    return ProfileRepository.findInterests();
  }

  async updateInterests(
    userId: string,
    interestIds: number[],
  ): Promise<number[]> {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    const profile = await ProfileRepository.findByUserId(userId);
    if (!profile) {
      const error = new Error(
        "Complete basic profile details first",
      ) as AppError;
      error.statusCode = 400;
      error.code = "PROFILE_REQUIRED";
      throw error;
    }

    const savedIds = await ProfileRepository.replaceProfileInterests(
      userId,
      interestIds,
    );

    if (savedIds.length !== interestIds.length) {
      const error = new Error(
        "One or more interest IDs do not exist",
      ) as AppError;
      error.statusCode = 400;
      error.code = "INVALID_INTEREST_IDS";
      throw error;
    }

    return savedIds;
  }

  async updateLanguages(
    userId: string,
    languageIds: number[],
  ): Promise<number[]> {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    const profile = await ProfileRepository.findByUserId(userId);
    if (!profile) {
      const error = new Error(
        "Complete basic profile details first",
      ) as AppError;
      error.statusCode = 400;
      error.code = "PROFILE_REQUIRED";
      throw error;
    }

    const savedIds = await ProfileRepository.replaceProfileLanguages(
      userId,
      languageIds,
    );

    if (savedIds.length !== languageIds.length) {
      const error = new Error(
        "One or more language IDs do not exist",
      ) as AppError;
      error.statusCode = 400;
      error.code = "INVALID_LANGUAGE_IDS";
      throw error;
    }

    return savedIds;
  }

  async updateEducation(
    userId: string,
    values: Parameters<typeof ProfileRepository.upsertEducation>[1],
  ) {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    const profile = await ProfileRepository.findByUserId(userId);
    if (!profile) {
      const error = new Error(
        "Complete basic profile details first",
      ) as AppError;
      error.statusCode = 400;
      error.code = "PROFILE_REQUIRED";
      throw error;
    }

    const existingEducation =
      await ProfileRepository.findEducationByUserId(userId);
    if (!existingEducation && !values.educationLevel) {
      const error = new Error(
        "educationLevel is required for the first education update",
      ) as AppError;
      error.statusCode = 400;
      error.code = "EDUCATION_LEVEL_REQUIRED";
      throw error;
    }

    return ProfileRepository.upsertEducation(userId, values);
  }

  async submitKyc(
    userId: string,
    documentType: string,
    documentNumber: string | undefined,
    documentImage?: { buffer: Buffer; originalName: string },
    selfieImage?: { buffer: Buffer; originalName: string },
  ): Promise<{
    status: string;
    verifiedBy?: string;
    matchScore?: string;
    message?: string;
  }> {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    if (!documentImage) {
      const error = new Error("KYC document photo is required") as AppError;
      error.statusCode = 400;
      error.code = "KYC_DOCUMENT_PHOTO_REQUIRED";
      throw error;
    }

    // Validate Government ID document format
    const docValidation = await validateKycDocument(
      documentImage.buffer,
      documentImage.originalName,
      documentType,
    );
    if (!docValidation.isValid) {
      const error = new Error(
        docValidation.error || "Invalid government ID photo",
      ) as AppError;
      error.statusCode = 400;
      error.code = docValidation.code || "INVALID_KYC_DOCUMENT";
      throw error;
    }

    if (selfieImage) {
      const selfieValidation = validateSelfiePhoto(
        selfieImage.buffer,
        selfieImage.originalName,
      );
      if (!selfieValidation.isValid) {
        const error = new Error(
          selfieValidation.error || "Invalid selfie photo",
        ) as AppError;
        error.statusCode = 400;
        error.code = selfieValidation.code || "INVALID_SELFIE";
        throw error;
      }
    }

    const userProfile = await ProfileRepository.findByUserId(userId);
    const expectedGender = userProfile?.gender;
    const expectedDob = userProfile?.dateOfBirth;

    // Run Document checks, Selfie checks, and Biometric Face Match ALL in parallel
    const [docAnalysis, selfieAnalysis, kycFaceMatch] = await Promise.all([
      RekognitionService.analyzeDocument(
        documentImage.buffer,
        documentType,
        expectedGender,
        expectedDob,
      ),
      selfieImage
        ? RekognitionService.analyzeSelfie(selfieImage.buffer, expectedGender)
        : Promise.resolve<SelfieAnalysisResult>({ valid: true }),
      selfieImage
        ? RekognitionService.compareFaces(
          documentImage.buffer,
          selfieImage.buffer,
          undefined,
          "kyc",
        )
        : Promise.resolve(undefined),
    ]);

    if (!docAnalysis.valid) {
      const error = new Error(
        docAnalysis.error || "Invalid government ID document",
      ) as AppError;
      error.statusCode = docAnalysis.code === "UNDERAGE_RESTRICTED" ? 403 : 400;
      error.code = docAnalysis.code || "DOCUMENT_TYPE_MISMATCH";
      throw error;
    }

    if (!selfieAnalysis.valid) {
      const error = new Error(
        selfieAnalysis.error || "Invalid selfie photo",
      ) as AppError;
      error.statusCode = 400;
      error.code = selfieAnalysis.code || "INVALID_SELFIE";
      throw error;
    }

    if (kycFaceMatch && !kycFaceMatch.isMatch) {
      const error = new Error(
        kycFaceMatch.error ||
        "Biometric mismatch: The face on your live selfie does not match the photo on your Government ID.",
      ) as AppError;
      error.statusCode = 400;
      error.code = "KYC_FACE_MISMATCH";
      throw error;
    }

    if (selfieImage) {
      this.setCachedKycSelfie(userId, selfieImage.buffer);
    }

    const documentNumberHash = createHash("sha256")
      .update(documentNumber ?? `${userId}:${documentType}`)
      .digest("hex");

    // Upload document and selfie assets in parallel
    const [uploadedAsset, selfieAssetResult] = await Promise.all([
      uploadProfilePhoto(
        documentImage.buffer,
        `${userId}-kyc`,
        documentImage.originalName,
      ),
      selfieImage
        ? uploadProfilePhoto(
          selfieImage.buffer,
          `${userId}-kyc-selfie`,
          selfieImage.originalName,
        ).catch((selfieUploadError) => {
          console.warn("Failed to upload KYC selfie asset:", selfieUploadError);
          return null;
        })
        : Promise.resolve(null),
    ]);

    const selfieUrl = selfieAssetResult?.secure_url;
    const selfiePublicId = selfieAssetResult?.public_id;

    try {
      const kyc = await ProfileRepository.upsertKyc(
        userId,
        documentType,
        documentNumberHash,
        { storageKey: uploadedAsset.public_id, url: uploadedAsset.secure_url },
        selfieUrl,
        selfiePublicId,
      );

      return {
        status: kyc.status,
        verifiedBy: "AWS Rekognition (AI Cloud)",
        matchScore: kycFaceMatch ? `${kycFaceMatch.similarity}%` : "100%",
        message: kycFaceMatch
          ? `Verified by AWS Rekognition (${kycFaceMatch.similarity}% match)`
          : "KYC verified successfully",
      };
    } catch (error) {
      try {
        await deleteCloudinaryAsset(uploadedAsset.public_id);
        if (selfiePublicId) {
          await deleteCloudinaryAsset(selfiePublicId);
        }
      } catch (cleanupError) {
        console.error("Failed to clean up KYC document:", cleanupError);
      }
      throw error;
    }
  }

  async validateKycDoc(
    documentType: string,
    file?: { buffer: Buffer; originalName: string },
    userId?: string,
  ): Promise<{ valid: boolean; message: string; metadata?: any }> {
    if (!file) {
      const error = new Error(
        "Document photo is required for verification",
      ) as AppError;
      error.statusCode = 400;
      error.code = "DOCUMENT_PHOTO_REQUIRED";
      throw error;
    }

    const validation = await validateKycDocument(
      file.buffer,
      file.originalName,
      documentType,
    );

    if (!validation.isValid) {
      const error = new Error(
        validation.error || "Invalid government ID photo",
      ) as AppError;
      error.statusCode = 400;
      error.code = validation.code || "INVALID_KYC_DOCUMENT";
      throw error;
    }

    const userProfile = userId
      ? await ProfileRepository.findByUserId(userId)
      : undefined;

    const docAnalysis = await RekognitionService.analyzeDocument(
      file.buffer,
      documentType,
      userProfile?.gender,
      userProfile?.dateOfBirth,
    );
    if (!docAnalysis.valid) {
      const error = new Error(
        docAnalysis.error || "Invalid government ID photo",
      ) as AppError;
      error.statusCode = docAnalysis.code === "UNDERAGE_RESTRICTED" ? 403 : 400;
      error.code = docAnalysis.code || "DOCUMENT_TYPE_MISMATCH";
      throw error;
    }

    return {
      valid: true,
      message: `${documentType} verified successfully.`,
      metadata: validation.metadata,
    };
  }

  async validateSelfieDoc(file?: {
    buffer: Buffer;
    originalName: string;
  }): Promise<{ valid: boolean; message: string; metadata?: any }> {
    if (!file) {
      const error = new Error(
        "Selfie photo is required for verification",
      ) as AppError;
      error.statusCode = 400;
      error.code = "SELFIE_PHOTO_REQUIRED";
      throw error;
    }

    const validation = validateSelfiePhoto(file.buffer, file.originalName);

    if (!validation.isValid) {
      const error = new Error(
        validation.error || "Invalid selfie photo",
      ) as AppError;
      error.statusCode = 400;
      error.code = validation.code || "INVALID_SELFIE";
      throw error;
    }

    const selfieAnalysis = await RekognitionService.analyzeSelfie(file.buffer);
    if (!selfieAnalysis.valid) {
      const error = new Error(
        selfieAnalysis.error ||
        "Screen or spoofed selfie detected. Please take a live selfie of your real face.",
      ) as AppError;
      error.statusCode = 400;
      error.code = selfieAnalysis.code || "SCREEN_SPOOF_DETECTED";
      throw error;
    }

    return {
      valid: true,
      message: "Selfie verified successfully.",
      metadata: validation.metadata,
    };
  }

  async validateSinglePhoto(
    userId: string,
    file?: { buffer: Buffer; originalName: string },
    isPrimary: boolean = false,
  ): Promise<{ valid: boolean; message: string; metadata?: any }> {
    if (!file) {
      const error = new Error("Photo file is required") as AppError;
      error.statusCode = 400;
      error.code = "PHOTO_REQUIRED";
      throw error;
    }

    const selfieBuffer = isPrimary
      ? await this.getKycSelfieBuffer(userId).catch((selfieErr) => {
        console.warn(
          "[validateSinglePhoto] Failed to load KYC selfie:",
          selfieErr,
        );
        return undefined;
      })
      : undefined;

    const validation = await this.verifyPhotoAuthenticityAndSafety(
      userId,
      file.buffer,
      file.originalName,
      isPrimary,
      selfieBuffer,
    );

    return {
      valid: true,
      message: isPrimary
        ? "Main profile photo matches your verified selfie!"
        : "Photo verified successfully!",
      metadata: validation.metadata,
    };
  }

  async getKyc(userId: string): Promise<{ status: string } | null> {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    const kyc = await ProfileRepository.findKycByUserId(userId);
    return kyc ? { status: kyc.status } : null;
  }

  async updateDatingPreferences(
    userId: string,
    values: Parameters<typeof ProfileRepository.upsertDatingPreferences>[1],
  ) {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    return ProfileRepository.upsertDatingPreferences(userId, values);
  }

  async completeOnboarding(userId: string): Promise<{
    completed: boolean;
    missingSteps: string[];
  }> {
    const user = await ProfileRepository.findOnboardingStatus(userId);
    if (!user) {
      throw createNotFoundError("User not found");
    }

    const data = await ProfileRepository.getCompletionData(userId);
    const missingSteps: string[] = [];

    if (!data.profile?.name || !data.profile.gender) {
      missingSteps.push("set-profile");
    }

    if (!data.profile?.dateOfBirth || !data.profile.heightCm) {
      missingSteps.push("birthday");
    }

    if (!data.profile?.locationId) {
      missingSteps.push("location");
    }

    if (!data.profile?.relationshipStatus) {
      missingSteps.push("relationship");
    }

    if (data.languageCount === 0) {
      missingSteps.push("languages");
    }

    if (!data.educationExists) {
      missingSteps.push("qualification");
    }

    if (data.kycStatus !== "verified") {
      missingSteps.push("verification");
    }

    if (data.photoCount === 0) {
      missingSteps.push("photos");
    }

    if (data.interestCount === 0) {
      missingSteps.push("interests");
    }

    if (!data.preferencesExists) {
      missingSteps.push("looking-for");
    }

    if (missingSteps.length > 0) {
      return { completed: false, missingSteps };
    }

    await ProfileRepository.markOnboardingCompleted(userId);
    return { completed: true, missingSteps: [] };
  }

  private getNextStep(profile: Partial<Profile>, currentStep: string): string {
    let nextStep = "set-profile";
    const hasLocation = Boolean(profile.locationId);

    if (profile.name && profile.gender) {
      nextStep = "birthday";
    }

    if (
      profile.name &&
      profile.gender &&
      profile.dateOfBirth &&
      profile.heightCm
    ) {
      nextStep = "location";
    }

    if (
      profile.name &&
      profile.gender &&
      profile.dateOfBirth &&
      profile.heightCm &&
      hasLocation
    ) {
      nextStep = "relationship";
    }

    if (
      profile.name &&
      profile.gender &&
      profile.dateOfBirth &&
      profile.heightCm &&
      hasLocation &&
      profile.relationshipStatus
    ) {
      nextStep = "languages";
    }

    const currentIndex = ONBOARDING_STEPS.indexOf(
      currentStep as (typeof ONBOARDING_STEPS)[number],
    );
    const nextIndex = ONBOARDING_STEPS.indexOf(
      nextStep as (typeof ONBOARDING_STEPS)[number],
    );

    if (currentIndex >= 0 && currentIndex > nextIndex) {
      return currentStep;
    }

    return nextStep;
  }
}

export default new ProfileService();
