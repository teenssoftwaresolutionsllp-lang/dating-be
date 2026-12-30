import { z } from "zod";

export const popularLocationSelectionSchema = z
  .object({
    locationId: z.string().trim().uuid("Invalid locationId"),
  })
  .strict();

export const locationAutocompleteSchema = z
  .object({
    input: z.string().trim().min(2).max(100),
    sessionToken: z.string().trim().uuid().optional(),
  })
  .strict();

export const googleLocationSelectionSchema = z
  .object({
    placeId: z.string().trim().min(1).max(255),
    sessionToken: z.string().trim().uuid().optional(),
  })
  .strict();

export const currentLocationUpdateSchema = z
  .object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracy: z.number().finite().min(0).max(100000).optional(),
  })
  .strict();

export const locationSharingSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

export const nearbyUsersQuerySchema = z.object({
  radiusKm: z.coerce
    .number()
    .int()
    .refine((value) => [1, 5, 10, 25, 50].includes(value), {
      message: "radiusKm must be one of 1, 5, 10, 25, or 50",
    })
    .optional(),
  minDistanceKm: z.coerce.number().int().min(1).max(50).optional(),
  maxDistanceKm: z.coerce.number().int().min(1).max(50).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).superRefine((value, ctx) => {
  if (
    value.minDistanceKm !== undefined &&
    value.maxDistanceKm !== undefined &&
    value.minDistanceKm > value.maxDistanceKm
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["minDistanceKm"],
      message: "minDistanceKm cannot exceed maxDistanceKm",
    });
  }
});
