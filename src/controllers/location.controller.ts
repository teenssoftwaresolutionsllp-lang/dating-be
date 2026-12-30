import type { Request, Response } from "express";
import LocationService from "../services/location.service";
import ApiResponse from "../utils/response";

const getUserId = (req: Request): string | undefined => req.user?.userId;

export class LocationController {
  static async updateCurrentLocation(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const location = await LocationService.updateCurrentLocation(
      userId,
      req.body.latitude,
      req.body.longitude,
      req.body.accuracy,
    );
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Current location updated successfully",
      data: location,
    });
  }

  static async getCurrentLocation(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const location = await LocationService.getCurrentLocation(userId);
    if (!location) {
      return ApiResponse.success(res, {
        statusCode: 200,
        message: "Location sharing has not been set",
        data: {
          sharingEnabled: false,
          isFresh: false,
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          updatedAt: null,
        },
      });
    }

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Current location retrieved successfully",
      data: location,
    });
  }

  static async setLocationSharing(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const result = await LocationService.setLocationSharing(
      userId,
      req.body.enabled,
    );
    return ApiResponse.success(res, {
      statusCode: 200,
      message: req.body.enabled
        ? "Location sharing enabled"
        : "Location sharing disabled",
      data: result,
    });
  }

  static async getNearbyUsers(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const result = await LocationService.getNearbyUsers(
      userId,
      req.query.radiusKm ? Number(req.query.radiusKm) : undefined,
      req.query.minDistanceKm ? Number(req.query.minDistanceKm) : undefined,
      req.query.maxDistanceKm ? Number(req.query.maxDistanceKm) : undefined,
      Number(req.query.page ?? 1),
      Number(req.query.limit ?? 20),
    );
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Nearby users retrieved successfully",
      data: result.items,
      meta: {
        total: result.total,
        page: result.page,
        limit: result.limit,
      },
    });
  }
  static async getPopularLocations(
    _req: Request,
    res: Response,
  ): Promise<Response> {
    const locations = await LocationService.getPopularLocations();

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Success",
      data: locations,
    });
  }

  static async selectPopularLocation(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized: User not authenticated",
        code: "UNAUTHORIZED",
      });
    }

    const location = await LocationService.selectPopularLocation(
      userId,
      req.body.locationId,
    );

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Location saved successfully",
      data: location,
    });
  }

  static async autocomplete(req: Request, res: Response): Promise<Response> {
    const suggestions = await LocationService.autocompleteLocation(
      req.body.input,
      req.body.sessionToken,
    );

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Success",
      data: suggestions,
    });
  }

  static async saveGoogleLocation(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized: User not authenticated",
        code: "UNAUTHORIZED",
      });
    }

    const location = await LocationService.saveGoogleLocation(
      userId,
      req.body.placeId,
      req.body.sessionToken,
    );

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Location saved successfully",
      data: location,
    });
  }

  static async getSelectedLocation(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = getUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized: User not authenticated",
        code: "UNAUTHORIZED",
      });
    }

    const location = await LocationService.getSelectedLocation(userId);

    if (!location) {
      return ApiResponse.error(res, {
        statusCode: 404,
        message: "No location selected for this profile",
        code: "LOCATION_NOT_SET",
      });
    }

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Success",
      data: location,
    });
  }
}

export default LocationController;
