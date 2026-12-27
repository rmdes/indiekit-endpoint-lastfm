import { LastFmClient } from "./lastfm-client.js";
import { getEffectiveConfig } from "./config.js";
import { getCoverUrl, getArtistName, getAlbumName, parseDate, getMbid, getTrackUrl } from "./utils.js";
import { getAllStats } from "./stats.js";

const STATS_CACHE_TTL = 3_600_000; // 1 hour

/**
 * Statistics, kept because counting them reads all scrobbles and asks Last.fm
 * for 6 lists
 * @type {{stats: Promise<object>, expires: number}|undefined}
 */
let cache;

/**
 * Forget statistics, so that they are counted again
 */
export function clearStats() {
  cache = undefined;
}

/**
 * Get the scrobbles collection, if Indiekit has a database
 * @param {object} application - Application instance
 * @returns {object|undefined} Collection
 */
export function getScrobblesCollection(application) {
  return application.collections?.get("scrobbles");
}

/**
 * Get statistics, counted again after a sync saved something, or an hour
 * @param {object} application - Application instance, with a database
 * @returns {Promise<object>} Stats
 */
export async function getStats(application) {
  if (!cache || cache.expires <= Date.now()) {
    const stats = countStats(application);
    cache = { stats, expires: Date.now() + STATS_CACHE_TTL };
    stats.catch(() => {
      if (cache?.stats === stats) clearStats();
    });
  }
  return cache.stats;
}

async function countStats(application) {
  const { apiKey, username, limits } = await getEffectiveConfig(application);
  const client =
    apiKey && username
      ? new LastFmClient({ apiKey, username, cacheTtl: 0 })
      : undefined;
  return getAllStats(getScrobblesCollection(application), limits, client);
}

/**
 * Start background sync process
 * @param {object} application - Application instance
 * @param {object} options - Plugin options
 * @returns {Function} Stops the process
 */
export function startSync(application, options) {
  const run = () =>
    runSync(application, options).catch((error) => {
      console.error("[Last.fm] Sync error:", error.message);
    });

  // The database opens after plugins initialise, so look for it at each run
  const initial = setTimeout(run, 5000);
  const recurring = setInterval(run, options.syncInterval || 300_000);

  return () => {
    clearTimeout(initial);
    clearInterval(recurring);
  };
}

/**
 * Run a single sync operation
 * @param {object} application - Application instance
 * @param {object} options - Plugin options
 * @returns {Promise<object>} - Sync result
 */
export async function runSync(application, options) {
  const collection = getScrobblesCollection(application);
  if (!collection) {
    console.log("[Last.fm] No database available, skipping sync");
    return { synced: 0, error: "No database" };
  }

  const { apiKey, username } = await getEffectiveConfig(application, options);
  if (!apiKey || !username) {
    console.log("[Last.fm] No API key or username configured, skipping sync");
    return { synced: 0, error: "Not configured" };
  }

  const client = new LastFmClient({
    apiKey,
    username,
    cacheTtl: 0, // Always ask for the latest
  });

  const result = await syncScrobbles(collection, client);
  if (result.synced > 0) clearStats();
  return result;
}

/**
 * Convert legacy Date-typed scrobbledAt/syncedAt values to ISO strings
 *
 * Early versions stored Date objects. MongoDB sorts every Date
 * above every string, so the latest scrobble would always be a legacy one.
 * Reads the scrobbles only if some are not strings yet.
 * @param {object} collection - Scrobbles collection
 */
async function migrateLegacyDates(collection) {
  const string = { $type: "string" };
  const [total, converted] = await Promise.all([
    collection.countDocuments({}),
    collection.countDocuments({ scrobbledAt: string, syncedAt: string }),
  ]);
  if (total === converted) return;

  for (const doc of await collection.find().toArray()) {
    const dates = ["scrobbledAt", "syncedAt"]
      .filter((field) => doc[field] instanceof Date)
      .map((field) => [field, doc[field].toISOString()]);
    if (dates.length === 0) continue;
    await collection.updateOne(
      { lastfmId: doc.lastfmId },
      { $set: Object.fromEntries(dates) },
    );
  }
}

/**
 * Save new scrobbles to the database
 * @param {object} collection - Scrobbles collection
 * @param {LastFmClient} client - Last.fm API client
 * @returns {Promise<object>} - Sync result
 */
export async function syncScrobbles(collection, client) {
  // Must run before the latest lookup below, see migrateLegacyDates()
  await migrateLegacyDates(collection);

  const [latest] = await collection
    .find()
    .sort({ scrobbledAt: -1 })
    .limit(1)
    .toArray();

  // First sync: get recent history (not all-time to avoid rate limits)
  const newScrobbles = latest
    ? await client.getNewScrobbles(new Date(latest.scrobbledAt))
    : await client.getAllRecentTracks(10); // ~2000 tracks max

  // Last.fm returns the latest one again. Oldest first: the next sync starts
  // from the latest one saved, so a sync that stops halfway must not leave a
  // gap before it
  const docs = newScrobbles
    .map((scrobble) => transformScrobble(scrobble))
    .filter(({ lastfmId }) => lastfmId !== latest?.lastfmId)
    .sort((a, b) => (a.scrobbledAt < b.scrobbledAt ? -1 : 1));

  for (const doc of docs) {
    const { trackTitle, artistName, scrobbledAt } = doc;
    await collection.replaceOne({ trackTitle, artistName, scrobbledAt }, doc, {
      upsert: true,
    });
  }

  if (docs.length > 0) console.log(`[Last.fm] Synced ${docs.length} scrobbles`);
  return { synced: docs.length };
}

/**
 * Transform Last.fm scrobble to our schema
 * @param {object} scrobble - Last.fm track object
 * @returns {object} - Transformed document
 */
function transformScrobble(scrobble) {
  const scrobbledAtDate = parseDate(scrobble.date);
  const artistName = getArtistName(scrobble);
  const albumTitle = getAlbumName(scrobble);

  return {
    // Create a unique ID from track info and timestamp
    lastfmId: `${artistName}:${scrobble.name}:${scrobbledAtDate.getTime()}`,
    trackTitle: scrobble.name,
    trackUrl: getTrackUrl(scrobble),
    artistName,
    artistMbid: scrobble.artist?.mbid || null,
    albumTitle,
    albumMbid: scrobble.album?.mbid || null,
    mbid: getMbid(scrobble),
    coverUrl: getCoverUrl(scrobble),
    loved: scrobble.loved === "1",
    scrobbledAt: scrobbledAtDate.toISOString(),
    syncedAt: new Date().toISOString(),
  };
}
