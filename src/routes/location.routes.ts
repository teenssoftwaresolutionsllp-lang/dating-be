import { Router } from "express";
import LocationController from "../controllers/location.controller";
import { authenticate } from "../middleware/auth.middleware";
import { asyncHandler } from "../middleware/error.middleware";
import { validateBody, validateQuery } from "../middleware/validation.middleware";
import {
  currentLocationUpdateSchema,
  googleLocationSelectionSchema,
  locationSharingSchema,
  locationAutocompleteSchema,
  nearbyUsersQuerySchema,
  popularLocationSelectionSchema,
} from "../validation";

const router = Router();

router.patch(
  "/location/current",
  authenticate,
  validateBody(currentLocationUpdateSchema),
  asyncHandler(LocationController.updateCurrentLocation),
);

router.get(
  "/location/current",
  authenticate,
  asyncHandler(LocationController.getCurrentLocation),
);

router.patch(
  "/location/sharing",
  authenticate,
  validateBody(locationSharingSchema),
  asyncHandler(LocationController.setLocationSharing),
);

router.get(
  "/nearby-users",
  authenticate,
  validateQuery(nearbyUsersQuerySchema),
  asyncHandler(LocationController.getNearbyUsers),
);

router.patch(
  "/profile/location",
  authenticate,
  validateBody(googleLocationSelectionSchema),
  asyncHandler(LocationController.saveGoogleLocation),
);

/**
 * @swagger
 * tags:
 *   - name: Location
 *     description: Location search, autocomplete, and user location management
 */

/**
 * @swagger
 * /api/v1/locations/popular:
 *   get:
 *     summary: Get list of popular locations for selection
 *     tags: [Location]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Popular locations returned
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/locations/popular",
  authenticate,
  asyncHandler(LocationController.getPopularLocations),
);

router.post(
  "/users/me/location/selection",
  authenticate,
  validateBody(popularLocationSelectionSchema),
  asyncHandler(LocationController.selectPopularLocation),
);

router.post(
  "/locations/autocomplete",
  authenticate,
  validateBody(locationAutocompleteSchema),
  asyncHandler(LocationController.autocomplete),
);

router.post(
  "/users/me/location",
  authenticate,
  validateBody(googleLocationSelectionSchema),
  asyncHandler(LocationController.saveGoogleLocation),
);

router.get(
  "/users/me/location",
  authenticate,
  asyncHandler(LocationController.getSelectedLocation),
);

export default router;
