import { eq } from "drizzle-orm";
import { db, pool } from "../db/index";
import {
  datingPreferences,
  locations,
  profiles,
  userLocations,
} from "../db/schema";
import type { AppError } from "../types/index";
import { getOppositeGender, normalizePreferredGenders } from "./match-preferences.rules";

export type PopularLocationRecord = {
  locationId: string;
  name: string;
};

export type LocationSuggestion = {
  placeId: string;
  text: string;
  mainText: string;
  secondaryText: string;
};

export type SavedLocation = {
  locationId: string;
  googlePlaceId: string;
  name: string;
  city: string | null;
  state: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
};

export type CurrentLocation = {
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  sharingEnabled: boolean;
  isFresh: boolean;
  updatedAt: string;
};

export type NearbyUser = {
  userId: string;
  name: string;
  age: number | null;
  gender: string;
  city: string | null;
  image: string | null;
  distanceKm: number | null;
  distanceLabel: string;
  locationStatus: "live" | "sharing_disabled" | "stale";
  isOnline: boolean;
};

class LocationService {
  static createError(
    statusCode: number,
    message: string,
    code: string,
    errors?: unknown,
  ): AppError {
    const error = new Error(message) as AppError;
    error.statusCode = statusCode;
    error.code = code;
    error.errors = errors;
    return error;
  }

  static mergeSuggestionResults(
    popularLocations: Array<{
      locationId?: string;
      googlePlaceId?: string | null;
      name?: string;
      city?: string | null;
      state?: string | null;
      country?: string | null;
    }> = [],
    googleResults: Array<{
      placeId: string;
      text?: string;
      mainText?: string;
      secondaryText?: string;
    }> = [],
  ): LocationSuggestion[] {
    const seen = new Set<string>();
    const merged: LocationSuggestion[] = [];

    for (const suggestion of googleResults) {
      if (!suggestion.placeId || seen.has(suggestion.placeId)) continue;
      seen.add(suggestion.placeId);
      merged.push({
        placeId: suggestion.placeId,
        text: suggestion.text ?? suggestion.mainText ?? suggestion.placeId,
        mainText: suggestion.mainText ?? suggestion.text ?? suggestion.placeId,
        secondaryText: suggestion.secondaryText ?? "",
      });
    }

    for (const location of popularLocations) {
      const placeId = location.googlePlaceId;
      if (!placeId || seen.has(placeId)) continue;
      seen.add(placeId);
      merged.push({
        placeId,
        text: location.name ?? location.city ?? "Unknown location",
        mainText: location.name ?? location.city ?? "Unknown location",
        secondaryText: [location.state, location.country]
          .filter(Boolean)
          .join(", "),
      });
    }

    return merged;
  }

  static normalizeGooglePlaceDetails(
    raw: Record<string, unknown>,
  ): Omit<SavedLocation, "locationId"> {
    const placeId =
      String(
        raw.placeId ??
          raw.place_id ??
          raw.googlePlaceId ??
          raw.google_place_id ??
          raw.id ??
          "",
      ) || "";

    const displayNameValue =
      typeof raw.displayName === "string"
        ? raw.displayName
        : typeof raw.display_name === "string"
          ? raw.display_name
          : typeof raw.display_name === "object" && raw.display_name !== null
            ? ((raw.display_name as { text?: string }).text ?? "")
            : "";

    const addressComponents = Array.isArray(raw.addressComponents)
      ? raw.addressComponents
      : Array.isArray(raw.address_components)
        ? raw.address_components
        : [];

    const city =
      LocationService.findAddressComponent(addressComponents, [
        "locality",
        "sublocality",
        "administrative_area_level_2",
      ]) ??
      (typeof raw.city === "string" ? raw.city : null) ??
      (typeof raw.locality === "string" ? raw.locality : null) ??
      null;
    const state =
      LocationService.findAddressComponent(addressComponents, [
        "administrative_area_level_1",
      ]) ??
      (typeof raw.state === "string" ? raw.state : null) ??
      (typeof raw.administrativeArea === "string"
        ? raw.administrativeArea
        : null) ??
      null;
    const country =
      LocationService.findAddressComponent(addressComponents, ["country"]) ??
      (typeof raw.country === "string" ? raw.country : null) ??
      null;

    const locationObject =
      typeof raw.location === "object" && raw.location !== null
        ? (raw.location as { latitude?: number; longitude?: number })
        : undefined;

    const latitude = Number(
      typeof raw.latitude === "number"
        ? raw.latitude
        : typeof locationObject?.latitude === "number"
          ? locationObject.latitude
          : NaN,
    );
    const longitude = Number(
      typeof raw.longitude === "number"
        ? raw.longitude
        : typeof locationObject?.longitude === "number"
          ? locationObject.longitude
          : NaN,
    );

    const name =
      city ||
      displayNameValue.split(",")[0]?.trim() ||
      state ||
      country ||
      "Unknown location";

    return {
      googlePlaceId: placeId,
      name,
      city: city ?? null,
      state: state ?? null,
      country: country ?? null,
      latitude: Number.isFinite(latitude) ? latitude : null,
      longitude: Number.isFinite(longitude) ? longitude : null,
    };
  }

  static findAddressComponent(
    components: unknown[],
    types: string[],
  ): string | null {
    for (const component of components) {
      if (typeof component !== "object" || component === null) continue;
      const item = component as {
        types?: string[];
        longText?: string;
        shortText?: string;
        long_name?: string;
        short_name?: string;
      };
      const matches = item.types ?? [];
      if (!matches.some((type) => types.includes(type))) continue;
      return (
        item.longText ||
        item.long_name ||
        item.shortText ||
        item.short_name ||
        null
      );
    }
    return null;
  }

  static async getPopularLocations(): Promise<PopularLocationRecord[]> {
    const rows = await db
      .select({
        locationId: locations.id,
        name: locations.name,
      })
      .from(locations)
      .where(eq(locations.isSeeded, true))
      .orderBy(locations.name);

    return rows.map((row) => ({
      locationId: row.locationId,
      name: row.name,
    }));
  }

  static async selectPopularLocation(
    userId: string,
    locationId: string,
  ): Promise<SavedLocation> {
    const [location] = await db
      .select()
      .from(locations)
      .where(eq(locations.id, locationId));

    if (!location) {
      throw LocationService.createError(
        404,
        "Location not found",
        "LOCATION_NOT_FOUND",
      );
    }

    const [profile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId));

    if (!profile) {
      throw LocationService.createError(
        404,
        "Profile not found",
        "PROFILE_REQUIRED",
      );
    }

    const [updatedProfile] = await db
      .update(profiles)
      .set({
        locationId: location.id,
        locationUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(profiles.userId, userId))
      .returning();

    if (!updatedProfile) {
      throw LocationService.createError(
        500,
        "Unable to save location",
        "LOCATION_SAVE_FAILED",
      );
    }

    return {
      locationId: location.id,
      googlePlaceId: location.googlePlaceId,
      name: location.name,
      city: location.city ?? null,
      state: location.state ?? null,
      country: location.country ?? null,
      latitude: location.latitude ?? null,
      longitude: location.longitude ?? null,
    };
  }

  static async autocompleteLocation(
    input: string,
    sessionToken?: string,
  ): Promise<LocationSuggestion[]> {
    const trimmed = input.trim();
    if (trimmed.length < 2 || trimmed.length > 100) {
      throw LocationService.createError(
        400,
        "Location search input must be between 2 and 100 characters",
        "INVALID_LOCATION_INPUT",
      );
    }

    const key = process.env.GOOGLE_MAPS_API_KEY;
    if (!key) {
      throw LocationService.createError(
        500,
        "Google Maps API key is not configured",
        "GOOGLE_MAPS_API_KEY_MISSING",
      );
    }

    const response = await fetch(
      "https://places.googleapis.com/v1/places:autocomplete",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask":
            "suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat.mainText.text,suggestions.placePrediction.structuredFormat.secondaryText.text",
        },
        body: JSON.stringify({
          input: trimmed,
          includedRegionCodes: ["in"],
          includedPrimaryTypes: ["(cities)"],
          languageCode: "en",
          ...(sessionToken ? { sessionToken } : {}),
        }),
        signal: AbortSignal.timeout(8000),
      },
    );

    if (!response.ok) {
      const errorBody = await response.text();
      if (response.status === 429) {
        throw LocationService.createError(
          429,
          "Google Places request rate limit exceeded",
          "LOCATION_RATE_LIMITED",
        );
      }
      throw LocationService.createError(
        502,
        `Google Places autocomplete failed: ${response.status}`,
        "GOOGLE_PLACES_UPSTREAM_ERROR",
        errorBody,
      );
    }

    return LocationService.normalizeGoogleAutocompleteResponse(
      await response.json(),
    );
  }

  static normalizeGoogleAutocompleteResponse(
    raw: unknown,
  ): LocationSuggestion[] {
    if (typeof raw !== "object" || raw === null || !("suggestions" in raw)) {
      return [];
    }

    const suggestions = (raw as { suggestions?: unknown }).suggestions;
    if (!Array.isArray(suggestions)) return [];

    return suggestions.flatMap((item): LocationSuggestion[] => {
      if (
        typeof item !== "object" ||
        item === null ||
        !("placePrediction" in item)
      ) {
        return [];
      }

      const prediction = (item as { placePrediction?: Record<string, unknown> })
        .placePrediction;
      if (!prediction || typeof prediction !== "object") return [];

      const placeId =
        typeof prediction.placeId === "string" ? prediction.placeId : "";
      const predictionText = prediction.text as { text?: unknown } | undefined;
      const structuredFormat = prediction.structuredFormat as
        | {
            mainText?: { text?: unknown };
            secondaryText?: { text?: unknown };
          }
        | undefined;
      const text =
        typeof predictionText?.text === "string" ? predictionText.text : "";
      const mainText =
        typeof structuredFormat?.mainText?.text === "string"
          ? structuredFormat.mainText.text
          : text.split(",")[0]?.trim() || text;
      const secondaryText =
        typeof structuredFormat?.secondaryText?.text === "string"
          ? structuredFormat.secondaryText.text
          : "";

      if (!placeId || !text) return [];
      return [{ placeId, text, mainText, secondaryText }];
    });
  }

  static async saveGoogleLocation(
    userId: string,
    placeId: string,
    sessionToken?: string,
  ): Promise<SavedLocation> {
    if (!placeId || placeId.trim().length === 0) {
      throw LocationService.createError(
        400,
        "placeId is required",
        "INVALID_PLACE_ID",
      );
    }

    const key = process.env.GOOGLE_MAPS_API_KEY;
    if (!key) {
      throw LocationService.createError(
        500,
        "Google Maps API key is not configured",
        "GOOGLE_MAPS_API_KEY_MISSING",
      );
    }

    const url = new URL(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
    );
    url.searchParams.set("key", key);
    url.searchParams.set(
      "fields",
      "id,displayName,formattedAddress,addressComponents,location",
    );
    if (sessionToken) {
      url.searchParams.set("sessiontoken", sessionToken);
    }

    const response = await fetch(url.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      const text = await response.text();
      if (response.status === 429) {
        throw LocationService.createError(
          429,
          "Google Places request rate limit exceeded",
          "LOCATION_RATE_LIMITED",
        );
      }
      throw LocationService.createError(
        502,
        `Google Places lookup failed: ${response.status}`,
        "GOOGLE_PLACES_UPSTREAM_ERROR",
        text,
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    const normalized = LocationService.normalizeGooglePlaceDetails(data);

    if (!normalized.googlePlaceId) {
      throw LocationService.createError(
        422,
        "Google location could not be resolved",
        "INVALID_PLACE_RESULT",
      );
    }

    if (
      normalized.latitude === null ||
      normalized.longitude === null ||
      !Number.isFinite(normalized.latitude) ||
      !Number.isFinite(normalized.longitude)
    ) {
      throw LocationService.createError(
        422,
        "Google location coordinates are missing or invalid",
        "INVALID_LOCATION_COORDINATES",
      );
    }

    if (
      normalized.latitude < -90 ||
      normalized.latitude > 90 ||
      normalized.longitude < -180 ||
      normalized.longitude > 180
    ) {
      throw LocationService.createError(
        422,
        "Google location coordinates are outside valid ranges",
        "INVALID_LOCATION_COORDINATES",
      );
    }

    let [location] = await db
      .select()
      .from(locations)
      .where(eq(locations.googlePlaceId, normalized.googlePlaceId));

    if (!location) {
      [location] = await db
        .insert(locations)
        .values({
          googlePlaceId: normalized.googlePlaceId,
          name: normalized.name,
          city: normalized.city,
          state: normalized.state,
          country: normalized.country,
          latitude: normalized.latitude,
          longitude: normalized.longitude,
        })
        .onConflictDoNothing()
        .returning();
    }

    if (!location) {
      [location] = await db
        .select()
        .from(locations)
        .where(eq(locations.googlePlaceId, normalized.googlePlaceId));
    }

    if (!location) {
      throw LocationService.createError(
        500,
        "Could not save or reuse the Google location",
        "LOCATION_SAVE_FAILED",
      );
    }

    const [profile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId));

    if (!profile) {
      throw LocationService.createError(
        404,
        "Profile not found",
        "PROFILE_REQUIRED",
      );
    }

    const [updatedProfile] = await db
      .update(profiles)
      .set({
        locationId: location.id,
        locationUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(profiles.userId, userId))
      .returning();

    if (!updatedProfile) {
      throw LocationService.createError(
        500,
        "Unable to save selected Google location",
        "LOCATION_SAVE_FAILED",
      );
    }

    return {
      locationId: location.id,
      googlePlaceId: location.googlePlaceId,
      name: location.name,
      city: location.city ?? normalized.city ?? null,
      state: location.state ?? normalized.state ?? null,
      country: location.country ?? normalized.country ?? null,
      latitude: location.latitude ?? normalized.latitude,
      longitude: location.longitude ?? normalized.longitude,
    };
  }

  static async getSelectedLocation(
    userId: string,
  ): Promise<SavedLocation | null> {
    const [profile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId));

    if (!profile?.locationId) {
      return null;
    }

    const [location] = await db
      .select()
      .from(locations)
      .where(eq(locations.id, profile.locationId));

    if (!location) {
      return null;
    }

    return {
      locationId: location.id,
      googlePlaceId: location.googlePlaceId,
      name: location.name,
      city: location.city ?? null,
      state: location.state ?? null,
      country: location.country ?? null,
      latitude: location.latitude ?? null,
      longitude: location.longitude ?? null,
    };
  }

  static haversineDistanceKm(
    latitude1: number,
    longitude1: number,
    latitude2: number,
    longitude2: number,
  ): number {
    const earthRadiusKm = 6371;
    const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
    const dLat = toRadians(latitude2 - latitude1);
    const dLon = toRadians(longitude2 - longitude1);
    const lat1 = toRadians(latitude1);
    const lat2 = toRadians(latitude2);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.sin(dLon / 2) *
        Math.sin(dLon / 2) *
        Math.cos(lat1) *
        Math.cos(lat2);
    return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  static async updateCurrentLocation(
    userId: string,
    latitude: number,
    longitude: number,
    accuracy?: number,
  ): Promise<CurrentLocation> {
    const [existing] = await db
      .select()
      .from(userLocations)
      .where(eq(userLocations.userId, userId))
      .limit(1);

    const now = new Date();
    const distanceKm = existing
      ? LocationService.haversineDistanceKm(
          existing.latitude,
          existing.longitude,
          latitude,
          longitude,
        )
      : Number.POSITIVE_INFINITY;
    const recentlyUpdated =
      existing &&
      existing.sharingEnabled &&
      now.getTime() - new Date(existing.updatedAt).getTime() < 5 * 60 * 1000;

    if (existing && recentlyUpdated && distanceKm * 1000 < 100) {
      return {
        latitude: existing.latitude,
        longitude: existing.longitude,
        accuracyMeters: existing.accuracyMeters,
        sharingEnabled: existing.sharingEnabled,
        isFresh: existing.updatedAt
          ? now.getTime() - new Date(existing.updatedAt).getTime() < 30 * 60 * 1000
          : false,
        updatedAt: existing.updatedAt.toISOString(),
      };
    }

    const [saved] = await db
      .insert(userLocations)
      .values({
        userId,
        latitude,
        longitude,
        accuracyMeters: accuracy ?? null,
        sharingEnabled: true,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userLocations.userId,
        set: {
          latitude,
          longitude,
          accuracyMeters: accuracy ?? null,
          sharingEnabled: true,
          updatedAt: now,
        },
      })
      .returning();

    if (!saved) {
      throw LocationService.createError(
        500,
        "Unable to save current location",
        "LOCATION_SAVE_FAILED",
      );
    }

    await pool.query(
      `UPDATE user_locations
       SET location = ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
       WHERE user_id = $3`,
      [longitude, latitude, userId],
    );

    return {
      latitude: saved.latitude,
      longitude: saved.longitude,
      accuracyMeters: saved.accuracyMeters,
      sharingEnabled: saved.sharingEnabled,
      isFresh: true,
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  static async getCurrentLocation(userId: string): Promise<CurrentLocation | null> {
    const [location] = await db
      .select()
      .from(userLocations)
      .where(eq(userLocations.userId, userId))
      .limit(1);

    if (!location) return null;

    const now = Date.now();
    if (!location.sharingEnabled) {
      return {
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        sharingEnabled: false,
        isFresh: false,
        updatedAt: location.updatedAt.toISOString(),
      };
    }
    return {
      latitude: location.latitude,
      longitude: location.longitude,
      accuracyMeters: location.accuracyMeters,
      sharingEnabled: location.sharingEnabled,
      isFresh:
        location.sharingEnabled &&
        now - new Date(location.updatedAt).getTime() < 30 * 60 * 1000,
      updatedAt: location.updatedAt.toISOString(),
    };
  }

  static async setLocationSharing(
    userId: string,
    enabled: boolean,
  ): Promise<{ sharingEnabled: boolean }> {
    const [existing] = await db
      .select()
      .from(userLocations)
      .where(eq(userLocations.userId, userId))
      .limit(1);

    if (
      enabled &&
      (!existing ||
        (existing.latitude === 0 && existing.longitude === 0) ||
        Date.now() - new Date(existing.updatedAt).getTime() >= 30 * 60 * 1000)
    ) {
      throw LocationService.createError(
        409,
        "A fresh current location is required before sharing",
        "LOCATION_REQUIRED",
      );
    }

    if (!enabled && existing) {
      await db
        .update(userLocations)
        .set({
          latitude: 0,
          longitude: 0,
          accuracyMeters: null,
          sharingEnabled: false,
          updatedAt: new Date(0),
        })
        .where(eq(userLocations.userId, userId));
      await pool.query(
        `UPDATE user_locations
         SET location = NULL
         WHERE user_id = $1`,
        [userId],
      );
      return { sharingEnabled: false };
    }

    if (enabled && existing) {
      await db
        .update(userLocations)
        .set({ sharingEnabled: true, updatedAt: new Date() })
        .where(eq(userLocations.userId, userId));
      await pool.query(
        `UPDATE user_locations
         SET location = ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography
         WHERE user_id = $1`,
        [userId],
      );
      return { sharingEnabled: true };
    }

    await db
      .insert(userLocations)
      .values({
        userId,
        latitude: 0,
        longitude: 0,
        accuracyMeters: null,
        sharingEnabled: enabled,
      })
      .onConflictDoUpdate({
        target: userLocations.userId,
        set: { sharingEnabled: enabled, updatedAt: new Date() },
      });

    if (!enabled) {
      await pool.query(
        `UPDATE user_locations
         SET location = NULL
         WHERE user_id = $1`,
        [userId],
      );
    }

    return { sharingEnabled: enabled };
  }

  static formatDistanceLabel(distanceKm: number): string {
    if (distanceKm < 1) return "Within 1 km";
    if (distanceKm < 10) return `Within ${Math.ceil(distanceKm)} km`;
    return `${Math.round(distanceKm)} km away`;
  }

  static async getNearbyUsers(
    userId: string,
    radiusKm?: number,
    minDistanceKm?: number,
    maxDistanceKm?: number,
    page = 1,
    limit = 20,
  ): Promise<{ items: NearbyUser[]; total: number; page: number; limit: number }> {
    const [viewerLocation] = await db
      .select()
      .from(userLocations)
      .where(eq(userLocations.userId, userId))
      .limit(1);

    if (
      !viewerLocation ||
      !viewerLocation.sharingEnabled ||
      Date.now() - new Date(viewerLocation.updatedAt).getTime() >= 30 * 60 * 1000
    ) {
      throw LocationService.createError(
        409,
        "Location sharing is off or your location is stale",
        "LOCATION_NOT_AVAILABLE",
      );
    }

    const [preferences] = await db
      .select()
      .from(datingPreferences)
      .where(eq(datingPreferences.userId, userId))
      .limit(1);

    const selectedRadius = radiusKm ?? preferences?.maxDistanceKm ?? 50;
    const effectiveMin = Math.max(0, Math.min(minDistanceKm ?? 0, 50));
    const effectiveMax = Math.max(
      effectiveMin,
      Math.min(maxDistanceKm ?? selectedRadius, 50),
    );
    const offset = (page - 1) * limit;
    const now = new Date();
    const minDob = new Date(
      now.getFullYear() - (preferences?.maxAge ?? 60),
      now.getMonth(),
      now.getDate(),
    );
    const maxDob = new Date(
      now.getFullYear() - (preferences?.minAge ?? 18),
      now.getMonth(),
      now.getDate(),
    );
    const [viewerProfile] = await db
      .select({ gender: profiles.gender })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);
    const preferredGenderSet = normalizePreferredGenders(
      preferences?.preferredGenders,
    );
    const oppositeGender =
      preferredGenderSet.size === 0
        ? getOppositeGender(viewerProfile?.gender)
        : null;
    const candidatePreferredGenders =
      preferredGenderSet.size > 0
        ? Array.from(preferredGenderSet)
        : oppositeGender
          ? [oppositeGender]
          : null;

    const result = await pool.query(
      `WITH viewer AS (
         SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS location
       ),
       candidates AS (
         SELECT
           u.id AS user_id,
           p.name,
           p.date_of_birth,
           p.gender,
           l.city,
           pp.url AS image,
           u.last_active_at,
           CASE
             WHEN ul.sharing_enabled = true
              AND ul.location IS NOT NULL
              AND ul.updated_at >= now() - interval '30 minutes'
             THEN ST_Distance(ul.location, viewer.location) / 1000.0
             ELSE NULL
           END AS distance_km,
           CASE
             WHEN ul.sharing_enabled = false THEN 'sharing_disabled'
             WHEN ul.location IS NULL
               OR ul.updated_at < now() - interval '30 minutes' THEN 'stale'
             ELSE 'live'
           END AS location_status
         FROM user_locations ul
         CROSS JOIN viewer
         JOIN users u ON u.id = ul.user_id
         JOIN profiles p ON p.user_id = u.id
         LEFT JOIN locations l ON l.id = p.location_id
         LEFT JOIN LATERAL (
           SELECT photo.url
           FROM profile_photos photo
           WHERE photo.user_id = u.id
             AND photo.deleted_at IS NULL
             AND photo.moderation_status <> 'rejected'
             AND photo.verification_status <> 'rejected'
           ORDER BY photo.is_primary DESC, photo.display_order ASC
           LIMIT 1
         ) pp ON true
         LEFT JOIN user_settings us ON us.user_id = u.id
         WHERE ul.user_id <> $3
           AND u.status = 'active'
           AND coalesce(us.profile_visibility, true) = true
           AND coalesce(us.location_visibility, 'approximate') <> 'hidden'
           AND p.date_of_birth IS NOT NULL
           AND p.date_of_birth >= $4::date
           AND p.date_of_birth <= $5::date
           AND (
             $6::text[] IS NULL
             OR lower(p.gender) = ANY(
               SELECT lower(gender) FROM unnest($6::text[]) AS gender
             )
           )
           AND NOT EXISTS (
             SELECT 1 FROM blocks b
             WHERE (b.user_id = $3 AND b.blocked_user_id = u.id)
                OR (b.blocked_user_id = $3 AND b.user_id = u.id)
           )
           AND (
             ul.sharing_enabled = false
             OR ul.location IS NULL
             OR ul.updated_at < now() - interval '30 minutes'
             OR (
               ST_Distance(ul.location, viewer.location) >= $7 * 1000.0
               AND ST_DWithin(ul.location, viewer.location, $8 * 1000.0)
             )
           )
       )
       SELECT *,
              count(*) OVER() AS total_count
       FROM candidates
       ORDER BY
         CASE WHEN distance_km IS NULL THEN 1 ELSE 0 END ASC,
         distance_km ASC
       LIMIT $9 OFFSET $10`,
      [
        viewerLocation.longitude,
        viewerLocation.latitude,
        userId,
        minDob.toISOString().slice(0, 10),
        maxDob.toISOString().slice(0, 10),
        candidatePreferredGenders,
        effectiveMin,
        effectiveMax,
        limit,
        offset,
      ],
    );

    const items: NearbyUser[] = result.rows.map((row) => {
      const distanceKm =
        row.distance_km === null ? null : Number(row.distance_km);
      const rounded =
        distanceKm === null ? null : Math.round(distanceKm * 10) / 10;
      const dob = row.date_of_birth ? new Date(`${row.date_of_birth}T00:00:00`) : null;
      const lastActiveAt = row.last_active_at
        ? new Date(row.last_active_at)
        : null;
      const isOnline =
        lastActiveAt !== null &&
        now.getTime() - lastActiveAt.getTime() < 10 * 60 * 1000;
      let age: number | null = null;
      if (dob) {
        age = now.getFullYear() - dob.getFullYear();
        if (
          now.getMonth() < dob.getMonth() ||
          (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate())
        ) {
          age -= 1;
        }
      }
      return {
        userId: row.user_id,
        name: row.name,
        age,
        gender: row.gender,
        city: row.city,
        image: row.image,
        distanceKm: rounded,
        distanceLabel:
          row.location_status === "sharing_disabled"
            ? "Location sharing off"
            : row.location_status === "stale"
              ? "Location not recently updated"
              : distanceKm === null
                ? "Location not recently updated"
                : LocationService.formatDistanceLabel(distanceKm),
        locationStatus: row.location_status,
        isOnline,
      };
    });

    return {
      items,
      total: result.rows.length > 0 ? Number(result.rows[0].total_count) : 0,
      page,
      limit,
    };
  }
}

export default LocationService;
