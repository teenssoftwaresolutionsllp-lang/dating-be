import { db } from "../db/index";
import {
  users,
  profiles,
  profilePhotos,
  education,
  languages,
  profileLanguages,
  interests,
  profileInterests,
  kycVerifications,
  swipes,
  swipeEvents,
  matches,
  locations,
  datingPreferences,
  conversations,
  conversationMembers,
  blocks,
  reports,
  profileViews,
} from "../db/schema";
import {
  eq,
  and,
  or,
  asc,
  desc,
  notInArray,
  sql,
  inArray,
  getTableColumns,
  exists,
  isNull,
  isNotNull,
  ne,
} from "drizzle-orm";
import type { AppError, SwipeDirection } from "../types/index";
import {
  calculateTrustScore,
  calculateAge,
  formatHeightToFeet,
  type TrustScoreResult,
} from "../utils/trustScore";
import { sendPushNotification } from "./notification.service";
import { SocketService } from "./socket.service";
import { getBlockedUserIds } from "./block.service";
import { endCallsBetweenUsers } from "./call-blocking.service";
import {
  UNLIMITED_DISTANCE_KM,
  calculateDistanceKm,
  evaluateFeedCandidateTier,
  getDislikeCooldownMinutes,
  getOppositeGender,
  isDislikeWithinCooldown,
  matchesStrictBaseRules,
  normalizePreferredGenders,
  normalizeReligionPreferences,
  shuffleCandidates,
} from "./match-preferences.rules";

function formatViewerTimeAgo(date: Date | string): string {
  const viewed = new Date(date);
  if (Number.isNaN(viewed.getTime())) return "Recently";

  const diffMs = Date.now() - viewed.getTime();
  const diffMins = Math.floor(diffMs / 60000);

  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;

  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (viewed.toDateString() === yesterday.toDateString()) {
    return `Yesterday, ${viewed.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    })}`;
  }

  return viewed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface DiscoveryCard {
  userId: string;
  alreadyLiked: boolean;
  theyLikedYou: boolean;
  isMatched: boolean;
  name: string | null;
  age: number | null;
  heightCm: number | null;
  heightFt: string | null;
  isOnline: boolean;
  location: string | null;
  city?: string | null;
  religion?: string | null;
  foodPreference?: string | null;
  drinking?: string | null;
  smoking?: string | null;
  vibes?: string[];
  nature?: string[];
  lookingFor?: string[];
  distanceKm?: number;
  bio: string | null;
  relationshipStatus: string | null;
  trustScore: TrustScoreResult;
  photos: {
    id: string;
    url: string;
    isPrimary: boolean;
    displayOrder: number;
  }[];
  education: {
    educationLevel?: string | null;
    qualification?: string | null;
    profession?: string | null;
    companyName?: string | null;
    incomeRange?: string | null;
  } | null;
  languages: string[];
  interests: string[];
}

export interface SwipeResponse {
  direction: SwipeDirection;
  isMatch: boolean;
  matchId?: string;
  matchedUser?: {
    id: string;
    name: string;
    photo: string | null;
    age: number | null;
    trustScore: TrustScoreResult;
  };
}

export interface MatchListItem {
  matchId: string;
  matchedAt: Date;
  status: string;
  hasChatStarted: boolean;
  conversationId?: string | null;
  user: {
    id: string;
    name: string;
    age: number | null;
    heightFt: string | null;
    city: string | null;
    primaryPhoto: string | null;
    isOnline: boolean;
    trustScore: TrustScoreResult;
    education?: {
      qualification?: string | null;
      profession?: string | null;
    } | null;
  };
}

export class MatchService {
  /**
   * 1. GET DISCOVERY FEED
   * Returns eligible profiles with approved photos and available profile details.
   */
  static async getDiscoveryFeed({
    userId,
    page = 1,
    limit = 10,
  }: {
    userId: string;
    page?: number;
    limit?: number;
  }): Promise<{
    items: DiscoveryCard[];
    total: number;
    page: number;
    limit: number;
  }> {
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);

    const [[viewer], [preferences], userSwipes, userBlocks, activeMatchRows] = await Promise.all([
      db
        .select({
          profileId: profiles.id,
          gender: profiles.gender,
          foodPreference: profiles.foodPreference,
          drinking: profiles.drinking,
          smoking: profiles.smoking,
          vibes: profiles.vibes,
          latitude: locations.latitude,
          longitude: locations.longitude,
        })
        .from(profiles)
        .leftJoin(locations, eq(profiles.locationId, locations.id))
        .where(eq(profiles.userId, userId))
        .limit(1),
      db
        .select()
        .from(datingPreferences)
        .where(eq(datingPreferences.userId, userId))
        .limit(1),
      db
        .select({
          targetUserId: swipes.targetUserId,
          action: swipes.action,
          updatedAt: swipes.updatedAt,
        })
        .from(swipes)
        .where(eq(swipes.userId, userId)),
      db
        .select({
          blockedUserId: blocks.blockedUserId,
          userId: blocks.userId,
        })
        .from(blocks)
        .where(or(eq(blocks.userId, userId), eq(blocks.blockedUserId, userId))),
      db
        .select({ user1Id: matches.user1Id, user2Id: matches.user2Id })
        .from(matches)
        .where(
          and(
            eq(matches.status, "active"),
            or(eq(matches.user1Id, userId), eq(matches.user2Id, userId)),
          ),
        ),
    ]);

    const preferredGenders = normalizePreferredGenders(
      preferences?.preferredGenders,
    );
    const requiredGender =
      preferredGenders.size === 0 ? getOppositeGender(viewer?.gender) : null;
    const blockedUserIds = userBlocks.map((b) =>
      b.userId === userId ? b.blockedUserId : b.userId,
    );
    const activeMatchUserIds = new Set(
      activeMatchRows.map((match) =>
        match.user1Id === userId ? match.user2Id : match.user1Id,
      ),
    );

    const nowMs = Date.now();
    const cooldownMinutes = getDislikeCooldownMinutes();
    const activeDislikedIds: string[] = [];
    const expiredDislikedIds = new Set<string>();
    const positiveSwipedIds = new Set<string>();

    for (const swipe of userSwipes) {
      if (swipe.action === "dislike") {
        if (isDislikeWithinCooldown(swipe.updatedAt, nowMs, cooldownMinutes)) {
          activeDislikedIds.push(swipe.targetUserId);
        } else {
          expiredDislikedIds.add(swipe.targetUserId);
        }
      } else if (swipe.action === "like" || swipe.action === "superlike") {
        positiveSwipedIds.add(swipe.targetUserId);
      }
    }

    // Liked and matched profiles stay discoverable; only self, blocks, and active 1-hour dislikes are excluded.
    const excludedIds = Array.from(
      new Set([
        userId,
        ...blockedUserIds,
        ...activeDislikedIds,
      ]),
    );

    // 3. Query active candidates passing strict safety, KYC, and completed onboarding base rules
    const rawCandidates = await db
      .select({
        id: users.id,
        profileId: profiles.id,
        lastActiveAt: users.lastActiveAt,
        dateOfBirth: profiles.dateOfBirth,
        gender: profiles.gender,
        religion: profiles.religion,
        foodPreference: profiles.foodPreference,
        drinking: profiles.drinking,
        smoking: profiles.smoking,
        vibes: profiles.vibes,
        latitude: locations.latitude,
        longitude: locations.longitude,
        isVerified: sql<boolean>`coalesce(${kycVerifications.status} = 'verified', false)`,
      })
      .from(users)
      .innerJoin(profiles, eq(profiles.userId, users.id))
      .leftJoin(locations, eq(profiles.locationId, locations.id))
      .leftJoin(kycVerifications, eq(kycVerifications.userId, users.id))
      .where(
        and(
          eq(users.status, "active"),
          isNotNull(users.onboardingCompletedAt),
          isNotNull(profiles.name),
          isNotNull(profiles.gender),
          isNotNull(profiles.dateOfBirth),
          isNotNull(profiles.locationId),
          isNotNull(profiles.relationshipStatus),
          isNotNull(profiles.foodPreference),
          isNotNull(profiles.drinking),
          isNotNull(profiles.smoking),
          isNotNull(profiles.vibes),
          eq(kycVerifications.status, "verified"),
          requiredGender
            ? sql`lower(trim(${profiles.gender})) = ${requiredGender}`
            : undefined,
          excludedIds.length > 0
            ? notInArray(users.id, excludedIds)
            : undefined,
          exists(
            db
              .select({ id: profilePhotos.id })
              .from(profilePhotos)
              .innerJoin(profiles, eq(profilePhotos.userId, profiles.userId))
              .where(
                and(
                  eq(profiles.userId, users.id),
                  ne(profilePhotos.moderationStatus, "rejected"),
                  ne(profilePhotos.verificationStatus, "rejected"),
                  isNull(profilePhotos.deletedAt),
                ),
              ),
          ),
        ),
      )
      .orderBy(desc(users.lastActiveAt))
      .limit(500);

    const [viewerInterestRecord] = viewer?.profileId
      ? await db
        .select({ interestIds: profileInterests.interestIds })
        .from(profileInterests)
        .where(eq(profileInterests.profileId, viewer.profileId))
        .limit(1)
      : [];
    const relevantInterestIds = new Set([
      ...(viewerInterestRecord?.interestIds ?? []),
      ...(preferences?.preferredInterestIds ?? []),
    ]);

    const sharedInterestCountByProfileId = new Map<string, number>();
    if (relevantInterestIds.size > 0 && rawCandidates.length > 0) {
      const candidateInterestRows = await db
        .select({
          profileId: profileInterests.profileId,
          interestIds: profileInterests.interestIds,
        })
        .from(profileInterests)
        .where(
          inArray(
            profileInterests.profileId,
            rawCandidates.map((c) => c.profileId),
          ),
        );
      for (const row of candidateInterestRows) {
        const count = (row.interestIds ?? []).filter((id) =>
          relevantInterestIds.has(id),
        ).length;
        sharedInterestCountByProfileId.set(row.profileId, count);
      }
    }

    const freshCandidates: Array<
      (typeof rawCandidates)[number] & {
        distanceKm: number | null;
        tier: 1 | 2 | 3;
        alignmentScore: number;
      }
    > = [];
    const returningMixCandidates: typeof freshCandidates = [];

    for (const candidate of rawCandidates) {
      const sharedInterestCount =
        sharedInterestCountByProfileId.get(candidate.profileId) ?? 0;
      const tierEvaluation = evaluateFeedCandidateTier(
        {
          dateOfBirth: candidate.dateOfBirth,
          gender: candidate.gender,
          religion: candidate.religion,
          latitude: candidate.latitude,
          longitude: candidate.longitude,
          isVerified: candidate.isVerified,
          sharedInterestCount,
          foodPreference: candidate.foodPreference,
          drinking: candidate.drinking,
          smoking: candidate.smoking,
          vibes: candidate.vibes,
        },
        {
          viewerGender: viewer?.gender,
          viewerLatitude: viewer?.latitude,
          viewerLongitude: viewer?.longitude,
          viewerHabits: viewer
            ? {
                foodPreference: viewer.foodPreference,
                drinking: viewer.drinking,
                smoking: viewer.smoking,
                vibes: viewer.vibes,
              }
            : null,
          preferences,
        },
      );

      if (!tierEvaluation) {
        continue;
      }

      const enriched = {
        ...candidate,
        distanceKm: calculateDistanceKm(
          viewer?.latitude,
          viewer?.longitude,
          candidate.latitude,
          candidate.longitude,
        ),
        tier: tierEvaluation.tier,
        alignmentScore: tierEvaluation.alignmentScore,
      };

      const isReturningProfile =
        expiredDislikedIds.has(candidate.id) ||
        positiveSwipedIds.has(candidate.id) ||
        activeMatchUserIds.has(candidate.id);

      if (isReturningProfile) {
        returningMixCandidates.push(enriched);
      } else {
        freshCandidates.push(enriched);
      }
    }

    freshCandidates.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.alignmentScore !== b.alignmentScore) {
        return b.alignmentScore - a.alignmentScore;
      }
      const aTime = a.lastActiveAt ? new Date(a.lastActiveAt).getTime() : 0;
      const bTime = b.lastActiveAt ? new Date(b.lastActiveAt).getTime() : 0;
      return bTime - aTime;
    });

    const eligibleCandidates = [
      ...freshCandidates,
      ...shuffleCandidates(returningMixCandidates),
    ];

    const total = eligibleCandidates.length;
    const candidateUsers = eligibleCandidates.slice(
      (safePage - 1) * safeLimit,
      safePage * safeLimit,
    );

    if (candidateUsers.length === 0) {
      return { items: [], total, page: safePage, limit: safeLimit };
    }

    const candidateIds = candidateUsers.map((u) => u.id);

    // 4. Fetch Profiles
    const candidateProfiles = await db
      .select({ ...getTableColumns(profiles), city: locations.city })
      .from(profiles)
      .leftJoin(locations, eq(profiles.locationId, locations.id))
      .where(inArray(profiles.userId, candidateIds));

    // 5. Fetch Photos
    const candidatePhotos = await db
      .select({
        id: profilePhotos.id,
        userId: profilePhotos.userId,
        url: profilePhotos.url,
        isPrimary: profilePhotos.isPrimary,
        displayOrder: profilePhotos.displayOrder,
      })
      .from(profilePhotos)
      .where(
        and(
          inArray(profilePhotos.userId, candidateIds),
          ne(profilePhotos.moderationStatus, "rejected"),
          ne(profilePhotos.verificationStatus, "rejected"),
          isNull(profilePhotos.deletedAt),
        ),
      )
      .orderBy(
        desc(profilePhotos.isPrimary),
        asc(profilePhotos.displayOrder),
        desc(profilePhotos.createdAt),
      );

    // 6. Fetch Education
    const candidateEdu = await db
      .select()
      .from(education)
      .where(inArray(education.userId, candidateIds));

    // 7. Fetch KYC
    const candidateKyc = await db
      .select({
        userId: kycVerifications.userId,
        status: kycVerifications.status,
      })
      .from(kycVerifications)
      .where(inArray(kycVerifications.userId, candidateIds));

    // 8. Fetch Spoken Languages
    const profileIds = candidateProfiles.map((p) => p.id);
    const candidateLangs =
      profileIds.length > 0
        ? await db
          .select({
            profileId: profileLanguages.profileId,
            languageName: languages.name,
          })
          .from(profileLanguages)
          .innerJoin(
            languages,
            sql`${languages.id} = ANY(${profileLanguages.languageIds})`,
          )
          .where(inArray(profileLanguages.profileId, profileIds))
        : [];

    // 9. Fetch Profile Interests
    const candidateInterests =
      profileIds.length > 0
        ? await db
          .select({
            profileId: profileInterests.profileId,
            interestName: interests.name,
          })
          .from(profileInterests)
          .innerJoin(
            interests,
            sql`${interests.id} = ANY(${profileInterests.interestIds})`,
          )
          .where(inArray(profileInterests.profileId, profileIds))
        : [];

    // Map candidate cards
    const items: DiscoveryCard[] = candidateUsers.map((u) => {
      const prof = candidateProfiles.find((p) => p.userId === u.id);
      const edu = candidateEdu.find((e) => e.userId === u.id);
      const userPhotos = candidatePhotos.filter((p) => p.userId === u.id);
      const kyc = candidateKyc.find((k) => k.userId === u.id);
      const userLangs = prof
        ? candidateLangs
          .filter((l) => l.profileId === prof.id)
          .map((l) => l.languageName)
        : [];
      const userInterests = prof
        ? candidateInterests
          .filter((i) => i.profileId === prof.id)
          .map((i) => i.interestName)
        : [];

      const isOnline = u.lastActiveAt
        ? Date.now() - new Date(u.lastActiveAt).getTime() < 10 * 60 * 1000
        : false;

      const hasBasicInfo = Boolean(
        prof?.name &&
        prof?.dateOfBirth &&
        prof?.gender &&
        (prof?.bio || prof?.city),
      );
      const hasEducation = Boolean(
        edu?.educationLevel || edu?.qualification || edu?.profession,
      );
      const hasPhotosAndLanguages = Boolean(
        userPhotos.length >= 1 || userLangs.length >= 1,
      );
      const isKycVerified = kyc?.status === "verified";

      const trustScore = calculateTrustScore({
        hasBasicInfo,
        hasEducation,
        hasPhotosAndLanguages,
        isKycVerified,
      });

      const alreadyLiked = positiveSwipedIds.has(u.id);

      return {
        userId: u.id,
        alreadyLiked,
        theyLikedYou: false,
        isMatched: activeMatchUserIds.has(u.id),
        name: prof?.name || null,
        age: calculateAge(prof?.dateOfBirth),
        heightCm: prof?.heightCm || null,
        heightFt: formatHeightToFeet(prof?.heightCm),
        isOnline,
        location: prof?.city ? `Lives in ${prof.city}` : null,
        city: prof?.city || null,
        religion: prof?.religion || null,
        foodPreference: prof?.foodPreference || null,
        drinking: prof?.drinking || null,
        smoking: prof?.smoking || null,
        vibes: prof?.vibes || [],
        nature: prof?.vibes || [],
        lookingFor: [],
        distanceKm:
          u.distanceKm !== null
            ? Math.round(u.distanceKm * 10) / 10
            : undefined,
        bio: prof?.bio || null,
        relationshipStatus: prof?.relationshipStatus || null,
        trustScore,
        photos: userPhotos.slice(0, 4).map((p) => ({
          id: p.id,
          url: p.url,
          isPrimary: p.isPrimary,
          displayOrder: p.displayOrder,
        })),
        education: edu
          ? {
            educationLevel: edu.educationLevel,
            qualification: edu.qualification,
            profession: edu.profession,
            companyName: edu.companyName,
            incomeRange: edu.incomeRange,
          }
          : null,
        languages: userLangs,
        interests: userInterests,
      };
    });

    return { items, total, page: safePage, limit: safeLimit };
  }

  /**
   * 2. SWIPE ENGINE
   * Handles Like (Heart), Pass (X), and Superlike (Blue Chat)
   * If mutual like: creates match, but keeps chat voluntary.
   */
  static async swipe({
    userId,
    targetUserId,
    direction,
  }: {
    userId: string;
    targetUserId: string;
    direction: SwipeDirection;
  }): Promise<SwipeResponse> {
    if (userId === targetUserId) {
      const error = new Error("Cannot swipe on yourself") as AppError;
      error.statusCode = 400;
      error.code = "INVALID_SWIPE_TARGET";
      throw error;
    }

    if ((await getBlockedUserIds(userId)).includes(targetUserId)) {
      const error = new Error("This user is unavailable") as AppError;
      error.statusCode = 403;
      error.code = "USER_BLOCKED";
      throw error;
    }

    // Verify target user exists
    const [targetUser] = await db
      .select({ id: users.id, status: users.status })
      .from(users)
      .where(eq(users.id, targetUserId));

    if (!targetUser || targetUser.status !== "active") {
      const error = new Error("Target user not found or inactive") as AppError;
      error.statusCode = 404;
      error.code = "USER_NOT_FOUND";
      throw error;
    }

    // 1. Record / Upsert Swipe (conflict-safe against concurrent double-taps)
    await db
      .insert(swipes)
      .values({
        userId,
        targetUserId,
        action: direction,
        source: "discovery",
      })
      .onConflictDoUpdate({
        target: [swipes.userId, swipes.targetUserId],
        set: {
          action: direction,
          updatedAt: new Date(),
          ...(direction === "like" || direction === "superlike"
            ? { seenAt: null }
            : {}),
        },
      });

    // Record Immutable Event
    await db.insert(swipeEvents).values({
      userId,
      targetUserId,
      action: direction,
      source: "discovery",
    });

    // 2. Check for Mutual Like / Superlike
    let isMatch = false;
    let matchId: string | undefined;
    let matchedUserDetails: SwipeResponse["matchedUser"];

    if (direction === "like" || direction === "superlike") {
      const [reverseSwipe] = await db
        .select()
        .from(swipes)
        .where(
          and(
            eq(swipes.userId, targetUserId),
            eq(swipes.targetUserId, userId),
            or(eq(swipes.action, "like"), eq(swipes.action, "superlike")),
          ),
        );

      if (reverseSwipe) {
        isMatch = true;

        // Canonical Sorting (user1Id < user2Id) to ensure single row per pair
        const user1Id = userId < targetUserId ? userId : targetUserId;
        const user2Id = userId < targetUserId ? targetUserId : userId;

        // Check if match already exists (conflict-safe against simultaneous mutual swipes)
        let [existingMatch] = await db
          .select()
          .from(matches)
          .where(
            and(eq(matches.user1Id, user1Id), eq(matches.user2Id, user2Id)),
          );

        if (!existingMatch) {
          const [insertedMatch] = await db
            .insert(matches)
            .values({
              user1Id,
              user2Id,
              status: "active",
            })
            .onConflictDoNothing()
            .returning();

          if (insertedMatch) {
            existingMatch = insertedMatch;
          } else {
            [existingMatch] = await db
              .select()
              .from(matches)
              .where(
                and(eq(matches.user1Id, user1Id), eq(matches.user2Id, user2Id)),
              );
          }
        }

        matchId = existingMatch.id;
        if (existingMatch.status !== "active") {
          await db
            .update(matches)
            .set({
              status: "active",
              matchedAt: new Date(),
              unmatchedAt: null,
              unmatchedBy: null,
            })
            .where(eq(matches.id, existingMatch.id));
        }

        // Fetch target user's profile and Trust Score for match popup
        const [targetProfile] = await db
          .select()
          .from(profiles)
          .where(eq(profiles.userId, targetUserId));

        const [primaryPhoto] = await db
          .select({ url: profilePhotos.url })
          .from(profilePhotos)
          .where(
            and(
              eq(profilePhotos.userId, targetUserId),
              eq(profilePhotos.isPrimary, true),
            ),
          )
          .limit(1);

        const [kyc] = await db
          .select({ status: kycVerifications.status })
          .from(kycVerifications)
          .where(eq(kycVerifications.userId, targetUserId));

        const targetTrustScore = calculateTrustScore({
          hasBasicInfo: Boolean(
            targetProfile?.name && targetProfile?.dateOfBirth,
          ),
          hasEducation: true,
          hasPhotosAndLanguages: Boolean(primaryPhoto?.url),
          isKycVerified: kyc?.status === "verified",
        });

        matchedUserDetails = {
          id: targetUserId,
          name: targetProfile?.name || "Matched User",
          photo: primaryPhoto?.url || null,
          age: calculateAge(targetProfile?.dateOfBirth),
          trustScore: targetTrustScore,
        };

        // Notify targetUserId about the new mutual match (non-blocking)
        db.select({ name: profiles.name })
          .from(profiles)
          .where(eq(profiles.userId, userId))
          .limit(1)
          .then(([currentUserProfile]) => {
            const currentUserName = currentUserProfile?.name || "Someone";

            // Push notification to target user
            void sendPushNotification({
              userId: targetUserId,
              title: "New Match! 🎉",
              body: `You and ${currentUserName} liked each other! Say hello.`,
              data: {
                type: "NEW_MATCH",
                matchId: matchId || "",
                matchedUserId: userId,
              },
            });

            // Real-time WebSocket delivery
            SocketService.emitToUser(targetUserId, "new_match", {
              matchId,
              matchedUser: {
                id: userId,
                name: currentUserName,
              },
            });
          })
          .catch((err) => {
            console.warn("[MatchService] Push notification dispatch failed:", err);
          });
      } else {
        // Real-time dispatch for incoming like (Likes tab badge + notification)
        Promise.all([
          db
            .select({ name: profiles.name })
            .from(profiles)
            .where(eq(profiles.userId, userId))
            .limit(1),
          db
            .select({ url: profilePhotos.url })
            .from(profilePhotos)
            .where(
              and(
                eq(profilePhotos.userId, userId),
                eq(profilePhotos.isPrimary, true),
              ),
            )
            .limit(1),
        ])
          .then(([[currentUserProfile], [primaryPhoto]]) => {
            const currentUserName = currentUserProfile?.name || "Someone";
            const likerPhoto = primaryPhoto?.url || null;

            // 1. WebSocket real-time delivery
            SocketService.emitToUser(targetUserId, "new_like", {
              likerId: userId,
              likerName: currentUserName,
              likerPhoto,
              isSuperLike: direction === "superlike",
              createdAt: new Date().toISOString(),
            });

            // 2. Push Notification
            void sendPushNotification({
              userId: targetUserId,
              title: direction === "superlike" ? "Super Like! 🌟" : "New Like! ❤️",
              body: direction === "superlike"
                ? `${currentUserName} sent you a Super Like! Check your Likes tab.`
                : `${currentUserName} liked your profile! Check your Likes tab.`,
              data: {
                type: "NEW_LIKE",
                likerId: userId,
                isSuperLike: direction === "superlike" ? "true" : "false",
              },
            });
          })
          .catch((err) => {
            console.warn("[MatchService] Realtime like dispatch failed:", err);
          });
      }
    }

    return {
      direction,
      isMatch,
      matchId,
      matchedUser: matchedUserDetails,
    };
  }

  /**
   * 3. GET MUTUAL MATCHES LIST
   * Returns all active mutual matches with Trust Score & chat initiation status
   */
  static async getMatches({
    userId,
    page = 1,
    limit = 20,
  }: {
    userId: string;
    page?: number;
    limit?: number;
  }): Promise<{
    items: MatchListItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    // 1. Fetch active matches where current user is user1 or user2
    const activeMatchRows = await db
      .select()
      .from(matches)
      .where(
        and(
          or(eq(matches.user1Id, userId), eq(matches.user2Id, userId)),
          eq(matches.status, "active"),
        ),
      )
      .orderBy(desc(matches.matchedAt))
      .limit(limit)
      .offset((page - 1) * limit);
    const blockedUserIds = new Set(await getBlockedUserIds(userId));
    const activeMatches = activeMatchRows.filter((match) =>
      !blockedUserIds.has(
        match.user1Id === userId ? match.user2Id : match.user1Id,
      ),
    );

    if (activeMatches.length === 0) {
      return { items: [], total: 0, page, limit };
    }

    const matchIds = activeMatches.map((m) => m.id);
    const otherUserIds = activeMatches.map((m) =>
      m.user1Id === userId ? m.user2Id : m.user1Id,
    );

    // 2. Fetch other users' profile details
    const userProfiles = await db
      .select({ ...getTableColumns(profiles), city: locations.city })
      .from(profiles)
      .leftJoin(locations, eq(profiles.locationId, locations.id))
      .where(inArray(profiles.userId, otherUserIds));

    const photos = await db
      .select({
        userId: profilePhotos.userId,
        url: profilePhotos.url,
        isPrimary: profilePhotos.isPrimary,
      })
      .from(profilePhotos)
      .where(inArray(profilePhotos.userId, otherUserIds));

    const edus = await db
      .select()
      .from(education)
      .where(inArray(education.userId, otherUserIds));

    const kycs = await db
      .select({
        userId: kycVerifications.userId,
        status: kycVerifications.status,
      })
      .from(kycVerifications)
      .where(inArray(kycVerifications.userId, otherUserIds));

    const userAccounts = await db
      .select({
        id: users.id,
        status: users.status,
        lastActiveAt: users.lastActiveAt,
      })
      .from(users)
      .where(inArray(users.id, otherUserIds));

    // 3. Check which matches already have an active conversation
    const activeConvs = await db
      .select({
        id: conversations.id,
        matchId: conversations.matchId,
      })
      .from(conversations)
      .where(inArray(conversations.matchId, matchIds));

    const items: MatchListItem[] = activeMatches.flatMap((m) => {
      const otherId = m.user1Id === userId ? m.user2Id : m.user1Id;
      const account = userAccounts.find((u) => u.id === otherId);
      // Hide deactivated or deleted accounts from mutual Matches list
      if (!account || account.status !== "active") {
        return [];
      }

      const prof = userProfiles.find((p) => p.userId === otherId);
      const userPhoto =
        photos.find((p) => p.userId === otherId && p.isPrimary) ||
        photos.find((p) => p.userId === otherId);
      const edu = edus.find((e) => e.userId === otherId);
      const kyc = kycs.find((k) => k.userId === otherId);
      const conv = activeConvs.find((c) => c.matchId === m.id);

      const isOnline = account?.lastActiveAt
        ? Date.now() - new Date(account.lastActiveAt).getTime() < 10 * 60 * 1000
        : false;

      const trustScore = calculateTrustScore({
        hasBasicInfo: Boolean(prof?.name && prof?.dateOfBirth),
        hasEducation: Boolean(edu?.qualification || edu?.profession),
        hasPhotosAndLanguages: Boolean(userPhoto?.url),
        isKycVerified: kyc?.status === "verified",
      });

      return [
        {
          matchId: m.id,
          matchedAt: m.matchedAt,
          status: m.status,
          hasChatStarted: Boolean(conv),
          conversationId: conv?.id || null,
          user: {
            id: otherId,
            name: prof?.name || "Matched User",
            age: calculateAge(prof?.dateOfBirth),
            heightFt: formatHeightToFeet(prof?.heightCm),
            city: prof?.city || null,
            primaryPhoto: userPhoto?.url || null,
            isOnline,
            trustScore,
            education: edu
              ? {
                qualification: edu.qualification,
                profession: edu.profession,
              }
              : null,
          },
        },
      ];
    });

    return { items, total: items.length, page, limit };
  }

  /**
   * 4. START CHAT VOLUNTARILY
   * Creates or returns conversation thread when user taps "Chat" on a match
   */
  static async startChat({
    userId,
    matchId,
  }: {
    userId: string;
    matchId: string;
  }): Promise<{ conversationId: string; matchId: string }> {
    // 1. Verify match exists and user belongs to it
    const [match] = await db
      .select()
      .from(matches)
      .where(
        and(
          eq(matches.id, matchId),
          or(eq(matches.user1Id, userId), eq(matches.user2Id, userId)),
          eq(matches.status, "active"),
        ),
      );

    if (!match) {
      const error = new Error("Active match not found") as AppError;
      error.statusCode = 404;
      error.code = "MATCH_NOT_FOUND";
      throw error;
    }

    // 2. Check if conversation already exists
    const [existingConv] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.matchId, matchId));

    if (existingConv) {
      return { conversationId: existingConv.id, matchId };
    }

    // 3. Create new conversation and add both members
    const [newConv] = await db
      .insert(conversations)
      .values({ matchId })
      .returning({ id: conversations.id });

    await db.insert(conversationMembers).values([
      { conversationId: newConv.id, userId: match.user1Id },
      { conversationId: newConv.id, userId: match.user2Id },
    ]);

    return { conversationId: newConv.id, matchId };
  }

  /**
   * 5. GET LIKES RECEIVED (For "Likes" tab in bottom bar)
   */
  static async getLikesReceived({
    userId,
    page = 1,
    limit = 20,
  }: {
    userId: string;
    page?: number;
    limit?: number;
  }) {
    const blockedUserIds = await getBlockedUserIds(userId);
    const receivedSwipes = await db
      .select({
        swiperId: swipes.userId,
        createdAt: swipes.createdAt,
        action: swipes.action,
        seenAt: swipes.seenAt,
      })
      .from(swipes)
      .where(
        and(
          eq(swipes.targetUserId, userId),
          or(eq(swipes.action, "like"), eq(swipes.action, "superlike")),
          blockedUserIds.length > 0
            ? notInArray(swipes.userId, blockedUserIds)
            : undefined,
        ),
      )
      .orderBy(desc(swipes.createdAt))
      .limit(limit)
      .offset((page - 1) * limit);

    if (receivedSwipes.length === 0) {
      return { items: [], total: 0, unreadCount: 0, page, limit };
    }

    const swiperIds = receivedSwipes.map((s) => s.swiperId);
    const activeMatches = await db
      .select({
        id: matches.id,
        user1Id: matches.user1Id,
        user2Id: matches.user2Id,
      })
      .from(matches)
      .where(
        and(
          eq(matches.status, "active"),
          or(
            and(
              eq(matches.user1Id, userId),
              inArray(matches.user2Id, swiperIds),
            ),
            and(
              eq(matches.user2Id, userId),
              inArray(matches.user1Id, swiperIds),
            ),
          ),
        ),
      );
    const activeMatchByPartnerId = new Map(
      activeMatches.map((match) => [
        match.user1Id === userId ? match.user2Id : match.user1Id,
        match.id,
      ]),
    );

    const [activeAccounts, swiperProfiles] = await Promise.all([
      db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, swiperIds), eq(users.status, "active"))),
      db
        .select({ ...getTableColumns(profiles), city: locations.city })
        .from(profiles)
        .leftJoin(locations, eq(profiles.locationId, locations.id))
        .where(inArray(profiles.userId, swiperIds)),
    ]);
    const activeSwiperIds = new Set(activeAccounts.map((u) => u.id));

    const photos = await db
      .select({
        userId: profilePhotos.userId,
        url: profilePhotos.url,
      })
      .from(profilePhotos)
      .where(
        and(
          inArray(profilePhotos.userId, swiperIds),
          eq(profilePhotos.isPrimary, true),
        ),
      );

    const kycs = await db
      .select({
        userId: kycVerifications.userId,
        status: kycVerifications.status,
      })
      .from(kycVerifications)
      .where(inArray(kycVerifications.userId, swiperIds));

    const items = receivedSwipes.flatMap((s) => {
      if (!activeSwiperIds.has(s.swiperId)) {
        return [];
      }
      const prof = swiperProfiles.find((p) => p.userId === s.swiperId);
      const photo = photos.find((p) => p.userId === s.swiperId);
      const kyc = kycs.find((k) => k.userId === s.swiperId);

      const trustScore = calculateTrustScore({
        hasBasicInfo: Boolean(prof?.name && prof?.dateOfBirth),
        hasEducation: true,
        hasPhotosAndLanguages: Boolean(photo?.url),
        isKycVerified: kyc?.status === "verified",
      });

      return [
        {
          userId: s.swiperId,
          name: prof?.name || "Admirer",
          age: calculateAge(prof?.dateOfBirth),
          city: prof?.city || null,
          photo: photo?.url || null,
          action: s.action,
          likedAt: s.createdAt,
          isSeen: Boolean(s.seenAt),
          trustScore,
          isMatched: activeMatchByPartnerId.has(s.swiperId),
          matchId: activeMatchByPartnerId.get(s.swiperId) ?? null,
        },
      ];
    });

    const unreadCount = items.filter(
      (item) => !item.isMatched && !item.isSeen,
    ).length;

    return { items, total: items.length, unreadCount, page, limit };
  }

  /**
   * 5b. MARK RECEIVED LIKES AS SEEN
   */
  static async markLikesSeen(userId: string): Promise<number> {
    const updated = await db
      .update(swipes)
      .set({ seenAt: new Date() })
      .where(
        and(
          eq(swipes.targetUserId, userId),
          or(eq(swipes.action, "like"), eq(swipes.action, "superlike")),
          isNull(swipes.seenAt),
        ),
      )
      .returning({ id: swipes.id });

    return updated.length;
  }

  /**
   * 6. UNMATCH A USER
   */
  static async unmatch(userId: string, matchId: string): Promise<void> {
    const [match] = await db
      .select()
      .from(matches)
      .where(
        and(
          eq(matches.id, matchId),
          or(eq(matches.user1Id, userId), eq(matches.user2Id, userId)),
        ),
      );

    if (!match) {
      const error = new Error("Match not found") as AppError;
      error.statusCode = 404;
      error.code = "MATCH_NOT_FOUND";
      throw error;
    }

    await db
      .update(matches)
      .set({
        status: "unmatched",
        unmatchedBy: userId,
        unmatchedAt: new Date(),
      })
      .where(eq(matches.id, matchId));
  }

  /**
   * 7. BLOCK A USER
   */
  static async blockUser(userId: string, targetUserId: string): Promise<void> {
    if (userId === targetUserId) {
      const error = new Error("Cannot block yourself") as AppError;
      error.statusCode = 400;
      error.code = "CANNOT_BLOCK_SELF";
      throw error;
    }

    const user1Id = userId < targetUserId ? userId : targetUserId;
    const user2Id = userId < targetUserId ? targetUserId : userId;

    await db.transaction(async (tx) => {
      const [existingBlock] = await tx
        .select({ id: blocks.id })
        .from(blocks)
        .where(
          and(eq(blocks.userId, userId), eq(blocks.blockedUserId, targetUserId)),
        )
        .limit(1);

      if (!existingBlock) {
        await tx.insert(blocks).values({
          userId,
          blockedUserId: targetUserId,
        });
      }

      await tx
        .update(matches)
        .set({
          status: "unmatched",
          unmatchedBy: userId,
          unmatchedAt: new Date(),
        })
        .where(and(eq(matches.user1Id, user1Id), eq(matches.user2Id, user2Id)));

      // Keep the pair unmatched after unblocking, even if they had never matched before.
      await tx
        .insert(matches)
        .values({
          user1Id,
          user2Id,
          status: "unmatched",
          unmatchedBy: userId,
          unmatchedAt: new Date(),
        })
        .onConflictDoNothing();

      await tx
        .delete(swipes)
        .where(
          or(
            and(eq(swipes.userId, userId), eq(swipes.targetUserId, targetUserId)),
            and(eq(swipes.userId, targetUserId), eq(swipes.targetUserId, userId)),
          ),
        );
    });

    await endCallsBetweenUsers(userId, targetUserId);
  }

  /**
   * 7b. GET BLOCKED USERS LIST
   */
  static async getBlockedUsers(userId: string) {
    const rows = await db
      .select({
        userId: blocks.blockedUserId,
        blockedAt: blocks.createdAt,
        name: profiles.name,
        dateOfBirth: profiles.dateOfBirth,
        city: locations.city,
        accountStatus: users.status,
      })
      .from(blocks)
      .innerJoin(users, eq(users.id, blocks.blockedUserId))
      .leftJoin(profiles, eq(profiles.userId, blocks.blockedUserId))
      .leftJoin(locations, eq(profiles.locationId, locations.id))
      .where(eq(blocks.userId, userId))
      .orderBy(desc(blocks.createdAt));

    if (rows.length === 0) {
      return [];
    }

    const blockedIds = rows.map((row) => row.userId);
    const photos = await db
      .select({
        userId: profilePhotos.userId,
        url: profilePhotos.url,
        isPrimary: profilePhotos.isPrimary,
      })
      .from(profilePhotos)
      .where(
        and(
          inArray(profilePhotos.userId, blockedIds),
          isNull(profilePhotos.deletedAt),
        ),
      )
      .orderBy(desc(profilePhotos.isPrimary), asc(profilePhotos.displayOrder));

    return rows.map((row) => {
      const photo = photos.find((p) => p.userId === row.userId);
      const isUnavailable = row.accountStatus !== "active";
      return {
        userId: row.userId,
        name: isUnavailable ? "Account unavailable" : row.name || "User",
        age: isUnavailable ? null : calculateAge(row.dateOfBirth),
        city: isUnavailable ? null : row.city || null,
        primaryPhoto: isUnavailable ? null : photo?.url || null,
        blockedAt: row.blockedAt,
      };
    });
  }

  /**
   * 7c. UNBLOCK A USER
   */
  static async unblockUser(userId: string, targetUserId: string): Promise<void> {
    const user1Id = userId < targetUserId ? userId : targetUserId;
    const user2Id = userId < targetUserId ? targetUserId : userId;

    await db.transaction(async (tx) => {
      const deleted = await tx
        .delete(blocks)
        .where(
          and(eq(blocks.userId, userId), eq(blocks.blockedUserId, targetUserId)),
        )
        .returning({ id: blocks.id });

      if (deleted.length === 0) {
        const error = new Error("Blocked user not found") as AppError;
        error.statusCode = 404;
        error.code = "BLOCK_NOT_FOUND";
        throw error;
      }

      // Move the chat/call history cutoff forward without reactivating the match.
      await tx
        .update(matches)
        .set({
          status: "unmatched",
          matchedAt: new Date(),
          unmatchedAt: new Date(),
        })
        .where(
          and(
            eq(matches.user1Id, user1Id),
            eq(matches.user2Id, user2Id),
            eq(matches.status, "unmatched"),
          ),
        );
    });
  }

  /**
   * 9. GET SENT LIKES (For "You Liked" sub-tab in Likes)
   */
  static async getSentLikes({
    userId,
    page = 1,
    limit = 20,
  }: {
    userId: string;
    page?: number;
    limit?: number;
  }) {
    const blockedUserIds = await getBlockedUserIds(userId);
    const sentSwipes = await db
      .select({
        targetUserId: swipes.targetUserId,
        createdAt: swipes.createdAt,
        action: swipes.action,
      })
      .from(swipes)
      .where(
        and(
          eq(swipes.userId, userId),
          or(eq(swipes.action, "like"), eq(swipes.action, "superlike")),
          blockedUserIds.length > 0
            ? notInArray(swipes.targetUserId, blockedUserIds)
            : undefined,
        ),
      )
      .orderBy(desc(swipes.createdAt))
      .limit(limit)
      .offset((page - 1) * limit);

    if (sentSwipes.length === 0) {
      return { items: [], total: 0, page, limit };
    }

    const targetIds = sentSwipes.map((s) => s.targetUserId);

    const [activeAccounts, targetProfiles] = await Promise.all([
      db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, targetIds), eq(users.status, "active"))),
      db
        .select({ ...getTableColumns(profiles), city: locations.city })
        .from(profiles)
        .leftJoin(locations, eq(profiles.locationId, locations.id))
        .where(inArray(profiles.userId, targetIds)),
    ]);
    const activeTargetIds = new Set(activeAccounts.map((u) => u.id));

    const photos = await db
      .select({
        userId: profilePhotos.userId,
        url: profilePhotos.url,
      })
      .from(profilePhotos)
      .where(
        and(
          inArray(profilePhotos.userId, targetIds),
          eq(profilePhotos.isPrimary, true),
        ),
      );

    const edus = await db
      .select()
      .from(education)
      .where(inArray(education.userId, targetIds));

    const kycs = await db
      .select({
        userId: kycVerifications.userId,
        status: kycVerifications.status,
      })
      .from(kycVerifications)
      .where(inArray(kycVerifications.userId, targetIds));

    const items = sentSwipes.flatMap((s) => {
      if (!activeTargetIds.has(s.targetUserId)) {
        return [];
      }
      const prof = targetProfiles.find((p) => p.userId === s.targetUserId);
      const photo = photos.find((p) => p.userId === s.targetUserId);
      const edu = edus.find((e) => e.userId === s.targetUserId);
      const kyc = kycs.find((k) => k.userId === s.targetUserId);

      const trustScore = calculateTrustScore({
        hasBasicInfo: Boolean(prof?.name && prof?.dateOfBirth),
        hasEducation: Boolean(edu?.profession || edu?.qualification),
        hasPhotosAndLanguages: Boolean(photo?.url),
        isKycVerified: kyc?.status === "verified",
      });

      return [
        {
          userId: s.targetUserId,
          name: prof?.name || "Liked User",
          age: calculateAge(prof?.dateOfBirth),
          city: prof?.city || null,
          location: prof?.city ? `Lives in ${prof.city}` : null,
          profession: edu?.profession || edu?.occupation || null,
          photo: photo?.url || null,
          action: s.action,
          likedAt: s.createdAt,
          trustScore,
        },
      ];
    });

    return { items, total: items.length, page, limit };
  }

  /**
   * 10. GET PEOPLE CATEGORIES (For People tab with 6 real sections)
   */
  static async getPeopleCategories({ userId }: { userId: string }) {
    const [viewer] = await db
      .select({
        profileId: profiles.id,
        gender: profiles.gender,
        religion: profiles.religion,
        latitude: locations.latitude,
        longitude: locations.longitude,
      })
      .from(profiles)
      .leftJoin(locations, eq(profiles.locationId, locations.id))
      .where(eq(profiles.userId, userId));

    const [preferences] = await db
      .select()
      .from(datingPreferences)
      .where(eq(datingPreferences.userId, userId));

    const userBlocks = await db
      .select({ blockedUserId: blocks.blockedUserId, userId: blocks.userId })
      .from(blocks)
      .where(or(eq(blocks.userId, userId), eq(blocks.blockedUserId, userId)));
    const blockedUserIds = userBlocks.map((b) =>
      b.userId === userId ? b.blockedUserId : b.userId,
    );
    const previousDislikes = await db
      .select({
        targetUserId: swipes.targetUserId,
        updatedAt: swipes.updatedAt,
      })
      .from(swipes)
      .where(and(eq(swipes.userId, userId), eq(swipes.action, "dislike")));
    const cooldownMinutes = getDislikeCooldownMinutes();
    const nowMs = Date.now();
    const activeDislikedIds = previousDislikes
      .filter((swipe) =>
        isDislikeWithinCooldown(swipe.updatedAt, nowMs, cooldownMinutes),
      )
      .map((swipe) => swipe.targetUserId);
    const excludedIds = Array.from(
      new Set([
        userId,
        ...blockedUserIds,
        ...activeDislikedIds,
      ]),
    );
    const preferredGenders = normalizePreferredGenders(
      preferences?.preferredGenders,
    );
    const requiredGender =
      preferredGenders.size === 0 ? getOppositeGender(viewer?.gender) : null;

    const candidateUsers = await db
      .select({
        id: users.id,
        lastActiveAt: users.lastActiveAt,
        profileId: profiles.id,
        name: profiles.name,
        dateOfBirth: profiles.dateOfBirth,
        gender: profiles.gender,
        religion: profiles.religion,
        city: locations.city,
        locationName: locations.name,
        latitude: locations.latitude,
        longitude: locations.longitude,
        isVerified: sql<boolean>`coalesce(${kycVerifications.status} = 'verified', false)`,
      })
      .from(users)
      .innerJoin(profiles, eq(profiles.userId, users.id))
      .leftJoin(locations, eq(profiles.locationId, locations.id))
      .leftJoin(kycVerifications, eq(kycVerifications.userId, users.id))
      .where(
        and(
          eq(users.status, "active"),
          isNotNull(users.onboardingCompletedAt),
          isNotNull(profiles.name),
          isNotNull(profiles.gender),
          isNotNull(profiles.dateOfBirth),
          requiredGender
            ? sql`lower(trim(${profiles.gender})) = ${requiredGender}`
            : undefined,
          excludedIds.length > 0
            ? notInArray(users.id, excludedIds)
            : undefined,
        ),
      )
      .orderBy(desc(users.lastActiveAt))
      .limit(500);

    const [viewerInterestRecord] = viewer
      ? await db
        .select({ interestIds: profileInterests.interestIds })
        .from(profileInterests)
        .where(eq(profileInterests.profileId, viewer.profileId))
      : [];
    const viewerInterestIds = new Set(viewerInterestRecord?.interestIds ?? []);
    const preferredInterestIds = new Set(
      preferences?.preferredInterestIds ?? [],
    );
    const relevantInterestIds = new Set([
      ...viewerInterestIds,
      ...preferredInterestIds,
    ]);

    const maxDistanceKm = preferences?.maxDistanceKm ?? 50;
    const nearYouRadiusKm =
      maxDistanceKm >= UNLIMITED_DISTANCE_KM ? 100 : maxDistanceKm;
    const religionPreferences = normalizeReligionPreferences(
      preferences?.religionPreferences,
    );

    const getDistanceKm = (
      latitude: number | null,
      longitude: number | null,
    ): number | null =>
      calculateDistanceKm(
        viewer?.latitude,
        viewer?.longitude,
        latitude,
        longitude,
      );

    // Apply strict base rules (active, profile, gender, adult >= 18) so each section filters independently.
    const eligibleCandidates = candidateUsers.filter((candidate) =>
      matchesStrictBaseRules(candidate, {
        viewerGender: viewer?.gender,
        preferences,
      }),
    );

    if (eligibleCandidates.length === 0) {
      return {
        active: [],
        nearYou: [],
        youMayLike: [],
        similarInterest: [],
        sameReligion: [],
        recentlyActive: [],
      };
    }

    const candidateIds = eligibleCandidates.map((candidate) => candidate.id);
    const candidateProfileIds = eligibleCandidates.map(
      (candidate) => candidate.profileId,
    );

    const candidateInterestRecords = await db
      .select({
        profileId: profileInterests.profileId,
        interestIds: profileInterests.interestIds,
      })
      .from(profileInterests)
      .where(inArray(profileInterests.profileId, candidateProfileIds));
    const interestNames = await db
      .select({ id: interests.id, name: interests.name })
      .from(interests);
    const interestNameById = new Map(
      interestNames.map((interest) => [interest.id, interest.name]),
    );

    const candidatePhotos = await db
      .select({
        id: profilePhotos.id,
        userId: profilePhotos.userId,
        url: profilePhotos.url,
        isPrimary: profilePhotos.isPrimary,
      })
      .from(profilePhotos)
      .where(
        and(
          inArray(profilePhotos.userId, candidateIds),
          ne(profilePhotos.moderationStatus, "rejected"),
          ne(profilePhotos.verificationStatus, "rejected"),
          isNull(profilePhotos.deletedAt),
        ),
      )
      .orderBy(
        desc(profilePhotos.isPrimary),
        asc(profilePhotos.displayOrder),
        desc(profilePhotos.createdAt),
      );

    const candidateEdu = await db
      .select()
      .from(education)
      .where(inArray(education.userId, candidateIds));

    const interestsByProfileId = new Map(
      candidateInterestRecords.map((record) => [
        record.profileId,
        record.interestIds,
      ]),
    );

    const formatTimeAgo = (date: Date | null): string => {
      if (!date) return "";
      const diffMins = Math.floor((Date.now() - date.getTime()) / 60000);
      if (diffMins < 1) return "Just now";
      if (diffMins < 60) return `${diffMins} min ago`;
      const diffHours = Math.floor(diffMins / 60);
      if (diffHours < 24) return `${diffHours} hr ago`;
      return `${Math.floor(diffHours / 24)} days ago`;
    };

    const formattedCandidates = eligibleCandidates.map((candidate) => {
      const edu = candidateEdu.find((record) => record.userId === candidate.id);
      const userPhoto =
        candidatePhotos.find(
          (photo) => photo.userId === candidate.id && photo.isPrimary,
        ) || candidatePhotos.find((photo) => photo.userId === candidate.id);
      const interestIds = interestsByProfileId.get(candidate.profileId) ?? [];
      const sharedInterestIds = interestIds.filter((interestId) =>
        relevantInterestIds.has(interestId),
      );
      const distanceKm = getDistanceKm(candidate.latitude, candidate.longitude);
      const scoreParts: Array<{ score: number; weight: number }> = [];

      const scoreInterestIds =
        preferredInterestIds.size > 0
          ? preferredInterestIds
          : viewerInterestIds;
      if (scoreInterestIds.size > 0) {
        const matchedCount = interestIds.filter((interestId) =>
          scoreInterestIds.has(interestId),
        ).length;
        scoreParts.push({
          score: matchedCount / scoreInterestIds.size,
          weight: 50,
        });
      }
      if (religionPreferences.length > 0) {
        const candRel = candidate.religion?.trim().toLowerCase() ?? "";
        scoreParts.push({
          score: candRel && religionPreferences.includes(candRel) ? 1 : 0,
          weight: 25,
        });
      } else if (viewer?.religion) {
        scoreParts.push({
          score:
            candidate.religion?.trim().toLowerCase() ===
              viewer.religion.trim().toLowerCase()
              ? 1
              : 0,
          weight: 25,
        });
      }
      if (distanceKm !== null) {
        scoreParts.push({
          score: Math.max(0, 1 - distanceKm / Math.max(1, nearYouRadiusKm)),
          weight: 25,
        });
      }
      const totalWeight = scoreParts.reduce(
        (total, part) => total + part.weight,
        0,
      );
      const matchPercentage = totalWeight
        ? Math.round(
          (scoreParts.reduce(
            (total, part) => total + part.score * part.weight,
            0,
          ) /
            totalWeight) *
          100,
        )
        : 0;

      const age = calculateAge(candidate.dateOfBirth) ?? 0;
      const timeSinceActive = candidate.lastActiveAt
        ? Date.now() - new Date(candidate.lastActiveAt).getTime()
        : Number.POSITIVE_INFINITY;
      const isOnline = timeSinceActive < 30 * 60 * 1000;
      const tierEvaluation = evaluateFeedCandidateTier(
        {
          dateOfBirth: candidate.dateOfBirth,
          gender: candidate.gender,
          religion: candidate.religion,
          latitude: candidate.latitude,
          longitude: candidate.longitude,
          isVerified: candidate.isVerified,
          sharedInterestCount: sharedInterestIds.length,
        },
        {
          viewerGender: viewer?.gender,
          viewerLatitude: viewer?.latitude,
          viewerLongitude: viewer?.longitude,
          preferences,
        },
      );

      return {
        id: candidate.id,
        userId: candidate.id,
        profileId: candidate.profileId,
        age,
        name: candidate.name,
        city: candidate.city ?? candidate.locationName ?? "",
        location: candidate.city ?? candidate.locationName ?? "",
        religion: candidate.religion ?? "",
        profession: edu?.profession ?? edu?.occupation ?? "",
        distanceKm,
        distance: distanceKm === null ? "" : `${distanceKm.toFixed(1)} Km`,
        matchPercentage,
        interest: sharedInterestIds
          .map((interestId) => interestNameById.get(interestId))
          .filter((name): name is string => Boolean(name))
          .join(", "),
        timeAgo: formatTimeAgo(candidate.lastActiveAt),
        isOnline,
        isVerified: candidate.isVerified,
        feedTier: tierEvaluation?.tier ?? 3,
        image: userPhoto?.url || null,
        lastActiveAt: candidate.lastActiveAt,
        sharedInterestCount: sharedInterestIds.length,
      };
    });

    const rankByLastActive = (
      left: (typeof formattedCandidates)[number],
      right: (typeof formattedCandidates)[number],
    ) =>
      (right.lastActiveAt?.getTime() ?? 0) -
      (left.lastActiveAt?.getTime() ?? 0);
    const active = formattedCandidates
      .filter(
        (candidate) =>
          candidate.isOnline &&
          (!preferences?.verifiedOnly || candidate.isVerified),
      )
      .sort(rankByLastActive)
      .slice(0, 30);
    const nearYou = formattedCandidates
      .filter(
        (candidate) =>
          candidate.distanceKm !== null &&
          candidate.distanceKm <= nearYouRadiusKm,
      )
      .sort((left, right) => left.distanceKm! - right.distanceKm!)
      .slice(0, 30);
    const youMayLike = [...formattedCandidates]
      .sort((left, right) => {
        if (left.feedTier !== right.feedTier) {
          return left.feedTier - right.feedTier;
        }
        return (
          right.matchPercentage - left.matchPercentage ||
          rankByLastActive(left, right)
        );
      })
      .slice(0, 30);
    const similarInterest = formattedCandidates
      .filter((candidate) => candidate.sharedInterestCount > 0)
      .sort(
        (left, right) =>
          right.sharedInterestCount - left.sharedInterestCount ||
          rankByLastActive(left, right),
      )
      .slice(0, 30);
    const targetReligionFilters =
      religionPreferences.length > 0
        ? religionPreferences
        : viewer?.religion
          ? [viewer.religion.trim().toLowerCase()]
          : [];
    const sameReligion =
      targetReligionFilters.length > 0
        ? formattedCandidates
          .filter((candidate) =>
            targetReligionFilters.includes(
              candidate.religion.trim().toLowerCase(),
            ),
          )
          .sort(rankByLastActive)
          .slice(0, 30)
        : [];
    const recentlyActive = formattedCandidates
      .filter(
        (candidate) =>
          candidate.lastActiveAt !== null &&
          Date.now() - candidate.lastActiveAt.getTime() <= 24 * 60 * 60 * 1000,
      )
      .sort(rankByLastActive)
      .slice(0, 30);

    const toCategoryUser = ({
      lastActiveAt: _lastActiveAt,
      sharedInterestCount: _sharedInterestCount,
      distanceKm: _distanceKm,
      isVerified: _isVerified,
      feedTier: _feedTier,
      ...candidate
    }: (typeof formattedCandidates)[number]) => candidate;

    return {
      active: active.map(toCategoryUser),
      nearYou: nearYou.map(toCategoryUser),
      youMayLike: youMayLike.map(toCategoryUser),
      similarInterest: similarInterest.map(toCategoryUser),
      sameReligion: sameReligion.map(toCategoryUser),
      recentlyActive: recentlyActive.map(toCategoryUser),
    };
  }

  /**
   * 11. REPORT A USER
   */
  static async reportUser({
    userId,
    targetUserId,
    reason,
    description,
  }: {
    userId: string;
    targetUserId: string;
    reason: string;
    description?: string;
  }): Promise<void> {
    await db.insert(reports).values({
      reporterId: userId,
      reportedUserId: targetUserId,
      reason: reason.trim().slice(0, 50) || "other",
      description: description || null,
      status: "pending",
    });
  }

  /**
   * 12. RESET USER DISLIKES (Expire dislike cooldowns so dislikes join returning mix while new users stay first)
   */
  static async resetUserSwipes(userId: string): Promise<void> {
    const cooldownMinutes = getDislikeCooldownMinutes();
    const expiredAt = new Date(
      Date.now() - (Math.max(cooldownMinutes, 60) + 5) * 60 * 1000,
    );
    await db
      .update(swipes)
      .set({ updatedAt: expiredAt })
      .where(and(eq(swipes.userId, userId), eq(swipes.action, "dislike")));
  }

  /**
   * 13. RECORD PROFILE VIEW & EMIT REAL-TIME NOTIFICATION
   */
  static async recordProfileView(viewerId: string, viewedUserId: string) {
    if (!viewerId || !viewedUserId || viewerId === viewedUserId) {
      return null;
    }

    const now = new Date();

    await db
      .insert(profileViews)
      .values({
        viewerId,
        viewedUserId,
        viewedAt: now,
        seenAt: null,
      })
      .onConflictDoUpdate({
        target: [profileViews.viewerId, profileViews.viewedUserId],
        set: {
          viewedAt: now,
          seenAt: null,
        },
      });

    const [[viewerProfile], [primaryPhoto], unseenRows] = await Promise.all([
      db
        .select({ name: profiles.name, city: locations.city })
        .from(profiles)
        .leftJoin(locations, eq(profiles.locationId, locations.id))
        .where(eq(profiles.userId, viewerId))
        .limit(1),
      db
        .select({ url: profilePhotos.url })
        .from(profilePhotos)
        .where(
          and(
            eq(profilePhotos.userId, viewerId),
            eq(profilePhotos.isPrimary, true),
          ),
        )
        .limit(1),
      db
        .select({ id: profileViews.id })
        .from(profileViews)
        .where(
          and(
            eq(profileViews.viewedUserId, viewedUserId),
            isNull(profileViews.seenAt),
          ),
        ),
    ]);

    const citySuffix = viewerProfile?.city ? ` • ${viewerProfile.city}` : "";
    const viewerItem = {
      id: viewerId,
      name: viewerProfile?.name || "Someone",
      subtitle: `Viewed your profile${citySuffix}`,
      time: formatViewerTimeAgo(now),
      avatar: primaryPhoto?.url || null,
      viewedAt: now.toISOString(),
      isSeen: false,
      unreadCount: unseenRows.length,
    };

    // Emit real-time WebSocket event to the profile owner
    SocketService.emitToUser(viewedUserId, "profile_viewed", viewerItem);

    return viewerItem;
  }

  /**
   * 14. GET RECENT PROFILE VIEWERS
   */
  static async getProfileViewers(userId: string) {
    const viewRows = await db
      .select({
        viewerId: profileViews.viewerId,
        viewedAt: profileViews.viewedAt,
        seenAt: profileViews.seenAt,
      })
      .from(profileViews)
      .where(eq(profileViews.viewedUserId, userId))
      .orderBy(desc(profileViews.viewedAt))
      .limit(50);

    if (viewRows.length === 0) {
      return [];
    }

    const viewerIds = viewRows.map((row) => row.viewerId);

    const [activeAccounts, viewerProfiles, photos] = await Promise.all([
      db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, viewerIds), eq(users.status, "active"))),
      db
        .select({
          userId: profiles.userId,
          name: profiles.name,
          city: locations.city,
        })
        .from(profiles)
        .leftJoin(locations, eq(profiles.locationId, locations.id))
        .where(inArray(profiles.userId, viewerIds)),
      db
        .select({
          userId: profilePhotos.userId,
          url: profilePhotos.url,
        })
        .from(profilePhotos)
        .where(
          and(
            inArray(profilePhotos.userId, viewerIds),
            eq(profilePhotos.isPrimary, true),
          ),
        ),
    ]);
    const activeViewerIds = new Set(activeAccounts.map((u) => u.id));

    return viewRows.flatMap((row) => {
      if (!activeViewerIds.has(row.viewerId)) {
        return [];
      }
      const prof = viewerProfiles.find((p) => p.userId === row.viewerId);
      const photo = photos.find((p) => p.userId === row.viewerId);
      const citySuffix = prof?.city ? ` • ${prof.city}` : "";

      return [
        {
          id: row.viewerId,
          name: prof?.name || "Someone",
          subtitle: `Viewed your profile${citySuffix}`,
          time: formatViewerTimeAgo(row.viewedAt),
          avatar: photo?.url || null,
          viewedAt: row.viewedAt.toISOString(),
          isSeen: Boolean(row.seenAt),
        },
      ];
    });
  }

  /**
   * 15. MARK PROFILE VIEWERS AS SEEN
   */
  static async markProfileViewersSeen(userId: string): Promise<number> {
    const updated = await db
      .update(profileViews)
      .set({ seenAt: new Date() })
      .where(
        and(
          eq(profileViews.viewedUserId, userId),
          isNull(profileViews.seenAt),
        ),
      )
      .returning({ id: profileViews.id });

    return updated.length;
  }
}

export default MatchService;
