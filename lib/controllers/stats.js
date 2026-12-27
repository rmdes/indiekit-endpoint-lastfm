import { getScrobbleTrends } from "../stats.js";
import { getScrobblesCollection, getStats } from "../sync.js";

/**
 * Stats controller
 */
export const statsController = {
  /**
   * JSON API for all stats
   * @type {import("express").RequestHandler}
   */
  async api(request, response, next) {
    try {
      const { application } = request.app.locals;
      if (!getScrobblesCollection(application)) {
        return response.status(503).json({ error: "Database not available" });
      }

      response.json(await getStats(application));
    } catch (error) {
      console.error("[Last.fm] Stats API error:", error);
      const status = error.status || 500;
      if (status === 503) {
        response.set("Retry-After", "60");
      }
      response.status(status).json({
        error: error.message,
        code: error.code || "unknown",
        retryable: status === 503 || status === 502,
      });
    }
  },

  /**
   * JSON API for trends only (for charts)
   * @type {import("express").RequestHandler}
   */
  async apiTrends(request, response, next) {
    try {
      const { application } = request.app.locals;
      const collection = getScrobblesCollection(application);
      if (!collection) {
        return response.status(503).json({ error: "Database not available" });
      }

      const days = Math.min(Math.max(parseInt(request.query.days) || 30, 1), 90);
      response.json({ trends: await getScrobbleTrends(collection, days), days });
    } catch (error) {
      console.error("[Last.fm] Trends API error:", error);
      const status = error.status || 500;
      if (status === 503) {
        response.set("Retry-After", "60");
      }
      response.status(status).json({
        error: error.message,
        code: error.code || "unknown",
        retryable: status === 503 || status === 502,
      });
    }
  },
};
