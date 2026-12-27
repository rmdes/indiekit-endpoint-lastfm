import { formatTopArtist, formatTopAlbum, mapPeriodToLastfm } from "./utils.js";

const DAY = 24 * 60 * 60 * 1000;
const PERIODS = { all: Infinity, month: 30, week: 7 };

const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString();

/**
 * Count plays by group
 * @param {Array<object>} scrobbles - Scrobbles
 * @param {Function} getKey - Gets the group of a scrobble
 * @param {Function} describe - Gets what to show from a group's first scrobble
 * @param {number} limit - Number of groups to return
 * @returns {Array<object>} Groups, most played first
 */
function getTop(scrobbles, getKey, describe, limit) {
  const groups = new Map();
  for (const scrobble of scrobbles) {
    const key = getKey(scrobble);
    if (!groups.has(key)) {
      groups.set(key, { ...describe(scrobble), playCount: 0 });
    }
    groups.get(key).playCount++;
  }
  return [...groups.values()]
    .toSorted((a, b) => b.playCount - a.playCount)
    .slice(0, limit);
}

const getTopArtists = (scrobbles, limit) =>
  getTop(
    scrobbles.filter(({ artistName }) => artistName),
    ({ artistName }) => artistName,
    ({ artistName, artistMbid }) => ({
      name: artistName,
      mbid: artistMbid ?? null,
    }),
    limit,
  );

const getTopAlbums = (scrobbles, limit) =>
  getTop(
    scrobbles.filter(({ albumTitle }) => albumTitle),
    ({ albumTitle, artistName }) => JSON.stringify([albumTitle, artistName]),
    ({ albumTitle, artistName, coverUrl, albumMbid }) => ({
      title: albumTitle,
      artist: artistName,
      coverUrl: coverUrl ?? null,
      mbid: albumMbid ?? null,
    }),
    limit,
  );

function getSummary(scrobbles) {
  const unique = (getValue) =>
    new Set(scrobbles.map(getValue).filter(Boolean)).size;
  return {
    totalPlays: scrobbles.length,
    lovedCount: scrobbles.filter(({ loved }) => loved === true).length,
    uniqueTracks: unique((each) =>
      JSON.stringify([each.artistName, each.trackTitle]),
    ),
    uniqueArtists: unique((each) => each.artistName),
    uniqueAlbums: unique((each) => each.albumTitle),
  };
}

/**
 * Get scrobble trends (daily counts)
 * @param {object} collection - Scrobbles collection
 * @param {number} days - Number of days to look back
 * @returns {Promise<Array>} Daily scrobble counts, oldest first
 */
export async function getScrobbleTrends(collection, days = 30) {
  const start = daysAgo(days).slice(0, 10);
  const scrobbles = await collection
    .find({ scrobbledAt: { $gte: start } })
    .sort({ scrobbledAt: 1 })
    .toArray();

  const trends = new Map();
  for (const { scrobbledAt } of scrobbles) {
    const date = scrobbledAt.slice(0, 10);
    trends.set(date, (trends.get(date) || 0) + 1);
  }
  return [...trends].map(([date, count]) => ({ date, count }));
}

/**
 * Get top artists and albums from Last.fm, which knows the full history
 * @param {object} client - LastFmClient instance
 * @param {number} artists - Number of artists to return
 * @param {number} albums - Number of albums to return
 * @returns {Promise<object>} Top artists and albums, by period
 */
async function getTopFromApi(client, artists, albums) {
  const byPeriod = async (get) =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(PERIODS).map(async (period) => [
          period,
          await get(mapPeriodToLastfm(period)),
        ]),
      ),
    );
  const [topArtists, topAlbums] = await Promise.all([
    byPeriod(async (period) => {
      const { topartists } = await client.getTopArtists(period, artists);
      return (topartists?.artist || []).map((artist, index) =>
        formatTopArtist(artist, index + 1),
      );
    }),
    byPeriod(async (period) => {
      const { topalbums } = await client.getTopAlbums(period, albums);
      return (topalbums?.album || []).map((album, index) =>
        formatTopAlbum(album, index + 1),
      );
    }),
  ]);
  return { topArtists, topAlbums };
}

/**
 * Get all stats for all time periods
 * Top artists and albums come from Last.fm, or from the saved scrobbles when
 * it refuses, as it does for keys without a Pro subscription
 * @param {object} collection - Scrobbles collection
 * @param {object} [limits] - Limits for top lists
 * @param {object} [client] - LastFmClient instance
 * @returns {Promise<object>} All stats
 */
export async function getAllStats(collection, limits = {}, client) {
  const artists = limits.topArtists || 10;
  const albums = limits.topAlbums || 10;

  const all = await collection.find().toArray();
  const periods = Object.entries(PERIODS).map(([period, days]) => {
    if (days === Infinity) return [period, all];
    const start = daysAgo(days);
    return [period, all.filter(({ scrobbledAt }) => scrobbledAt >= start)];
  });
  const byPeriod = (count) =>
    Object.fromEntries(periods.map(([period, each]) => [period, count(each)]));

  let top;
  if (client) {
    try {
      top = await getTopFromApi(client, artists, albums);
    } catch (error) {
      console.warn(
        "[Last.fm] Counting top artists and albums from saved scrobbles:",
        error.message,
      );
    }
  }
  if (!top?.topArtists.all.length) {
    top = {
      topArtists: byPeriod((each) => getTopArtists(each, artists)),
      topAlbums: byPeriod((each) => getTopAlbums(each, albums)),
    };
  }

  return {
    summary: byPeriod(getSummary),
    ...top,
    trends: await getScrobbleTrends(collection),
  };
}
