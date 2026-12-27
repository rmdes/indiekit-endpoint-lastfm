import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import LastFmEndpoint from "../index.js";
import { dashboardController } from "../lib/controllers/dashboard.js";
import { lovedController } from "../lib/controllers/loved.js";
import { nowPlayingController } from "../lib/controllers/now-playing.js";
import { scrobblesController } from "../lib/controllers/scrobbles.js";
import { statsController } from "../lib/controllers/stats.js";
import { LastFmClient } from "../lib/lastfm-client.js";
import { clearStats, runSync } from "../lib/sync.js";
import { call, createApplication } from "./support/database.js";

const DAY = 24 * 60 * 60 * 1000;
// Last.fm counts in whole seconds
const NOW = Math.floor(Date.now() / 1000) * 1000;
const ago = (ms) => new Date(NOW - ms).toISOString();

const track = (name, ms, more = {}) => ({
  name,
  artist: { name: "Ada" },
  album: { "#text": "Engines" },
  loved: "0",
  url: `https://www.last.fm/music/Ada/_/${name}`,
  date: { uts: String((NOW - ms) / 1000) },
  ...more,
});

const saved = (name, ms, more = {}) => ({
  lastfmId: `Ada:${name}:${NOW - ms}`,
  trackTitle: name,
  artistName: "Ada",
  artistMbid: null,
  albumTitle: "Engines",
  albumMbid: null,
  coverUrl: null,
  loved: false,
  scrobbledAt: ago(ms),
  syncedAt: ago(0),
  ...more,
});

const proRequired = () =>
  Response.json(
    {
      error: 33,
      message:
        "Pro Required - The owner of this API key must have an active Pro subscription to call this method",
    },
    { status: 403 },
  );

const realFetch = globalThis.fetch;
let requests;
let history;
let pro;

beforeEach(() => {
  new LastFmClient().clearCache();
  clearStats();
  requests = [];
  history = [];
  pro = true;
  globalThis.fetch = async (url) => {
    const query = Object.fromEntries(new URL(url).searchParams);
    requests.push(query);
    if (!pro) return proRequired();
    const attributes = { total: "1", totalPages: "1", page: "1" };
    return Response.json({
      "user.getRecentTracks": {
        recenttracks: {
          track: history.filter(
            ({ date }) => !query.from || +date.uts >= +query.from,
          ),
          "@attr": attributes,
        },
      },
      "user.getLovedTracks": {
        lovedtracks: { track: [track("Loved", DAY)], "@attr": attributes },
      },
      "user.getInfo": { user: { playcount: "9" } },
      "user.getTopArtists": {
        topartists: { artist: [{ name: "Ada", playcount: "99" }] },
      },
      "user.getTopAlbums": {
        topalbums: {
          album: [{ name: "Engines", artist: { name: "Ada" }, playcount: "88" }],
        },
      },
    }[query.method]);
  };
  for (const method of ["log", "warn", "error"]) {
    mock.method(console, method, () => {});
  }
});
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

const options = {
  apiKey: "key",
  username: "ada",
  cacheTtl: 900_000,
  limits: { topArtists: 2, topAlbums: 2 },
};
const setUp = (scrobbles = [], lastfmMeta = []) => {
  const application = createApplication({ scrobbles, lastfmMeta });
  application.lastfmConfig = options;
  application.lastfmEndpoint = "/lastfm";
  return application;
};
const docs = (application, name = "scrobbles") =>
  application.collections.get(name).docs;

test("saves recent scrobbles, oldest first, then only what is new", async () => {
  const application = setUp();
  history = [track("B", DAY), track("A", 2 * DAY)];
  assert.equal((await runSync(application, options)).synced, 2);
  assert.deepEqual(docs(application).map((doc) => doc.trackTitle), ["A", "B"]);

  // Last.fm returns the latest one again
  assert.equal((await runSync(application, options)).synced, 0);
  history.unshift(track("C", 1000));
  assert.equal((await runSync(application, options)).synced, 1);
  assert.equal(docs(application).length, 3);
});

test("converts the Date objects of old versions before looking for the latest", async () => {
  const application = setUp([
    saved("A", DAY),
    saved("Old", 9 * DAY, {
      scrobbledAt: new Date(NOW - 9 * DAY),
      syncedAt: new Date(),
    }),
  ]);
  history = [track("B", 1000), track("A", DAY)];
  assert.equal((await runSync(application, options)).synced, 1);
  for (const doc of docs(application)) {
    assert.equal(typeof doc.scrobbledAt, "string");
    assert.equal(typeof doc.syncedAt, "string");
  }
});

test("syncs nothing without a database, or without a key and username", async () => {
  assert.equal((await runSync({}, options)).synced, 0);
  assert.equal((await runSync(setUp(), { ...options, apiKey: "" })).synced, 0);
  assert.equal(requests.length, 0);
});

test("counts weeks, months and days", async () => {
  const application = setUp([
    saved("A", 1000, { loved: true }),
    saved("A", 2000),
    saved("B", 10 * DAY, { artistName: "Bob", albumTitle: null }),
    saved("C", 100 * DAY, { artistName: "Cy" }),
  ]);
  const { body } = await call(statsController.api, application);
  assert.deepEqual(body.summary.all, {
    totalPlays: 4,
    lovedCount: 1,
    uniqueTracks: 3,
    uniqueArtists: 3,
    uniqueAlbums: 1,
  });
  assert.equal(body.summary.month.totalPlays, 3);
  assert.equal(body.summary.week.totalPlays, 2);
  assert.deepEqual(body.trends[0], { date: ago(10 * DAY).slice(0, 10), count: 1 });
  assert.equal(body.topArtists.all[0].playCount, 99);

  const trends = await call(statsController.apiTrends, application, {
    query: { days: "5" },
  });
  assert.equal(trends.body.trends.at(-1).date, ago(1000).slice(0, 10));
});

test("without Last.fm Pro, statistics come from what is saved", async () => {
  pro = false;
  const application = setUp([
    saved("A", 1000),
    saved("B", 2000),
    saved("C", 10 * DAY, { artistName: "Bob" }),
    saved("D", 10 * DAY, { artistName: "Bob", albumTitle: null }),
    saved("E", 10 * DAY, { artistName: "Bob", albumTitle: null }),
  ]);
  const { statusCode, body } = await call(statsController.api, application);
  assert.equal(statusCode, 200);
  assert.deepEqual(body.topArtists.all, [
    { name: "Bob", playCount: 3, mbid: null },
    { name: "Ada", playCount: 2, mbid: null },
  ]);
  assert.deepEqual(body.topArtists.week, [
    { name: "Ada", playCount: 2, mbid: null },
  ]);
  // The same title by two artists is two albums
  assert.deepEqual(
    body.topAlbums.all.map(({ artist, playCount }) => [artist, playCount]),
    [["Ada", 2], ["Bob", 1]],
  );
});

test("without Last.fm Pro, says so", async () => {
  pro = false;
  const application = setUp([saved("A", DAY)]);
  for (const { api } of [
    nowPlayingController,
    scrobblesController,
    lovedController,
  ]) {
    const { statusCode, body } = await call(api, application);
    assert.equal(statusCode, 403);
    assert.match(body.error, /^Pro Required/);
  }
  const { body } = await call(dashboardController.get, application);
  assert.equal(body.configError, "lastfm.error.proRequired");

  const sync = await call(dashboardController.sync, application);
  assert.equal(sync.session.messages[0].type, "error");
  assert.equal(sync.session.messages[0].content, "lastfm.error.proRequired");

  for (const file of readdirSync(new URL("../locales", import.meta.url))) {
    const url = new URL(`../locales/${file}`, import.meta.url);
    const { lastfm } = JSON.parse(readFileSync(url, "utf8"));
    assert.match(lastfm.error.proRequired, /Last\.fm Pro/, file);
  }
});

test("any other refusal is a connection problem", async () => {
  globalThis.fetch = async () =>
    Response.json({ error: 10, message: "Invalid API key" }, { status: 403 });
  const { body } = await call(dashboardController.get, setUp());
  assert.equal(body.configError, "lastfm.error.connection");
});

test("counts once, until something new is saved or the settings change", async () => {
  const application = setUp([saved("A", DAY)]);
  await call(statsController.api, application);
  requests = [];
  await call(statsController.api, application);
  assert.equal(requests.length, 0);

  history = [track("B", 1000)];
  await runSync(application, options);
  const { body } = await call(statsController.api, application);
  assert.equal(body.summary.all.totalPlays, 2);

  await call(dashboardController.saveSettings, application, {
    body: { apiKey: "other", username: "bob" },
  });
  requests = [];
  await call(statsController.api, application);
  assert.equal(requests[0].api_key, "other");
  assert.equal(requests[0].user, "bob");
});

test("saves settings, and uses them", async () => {
  const application = setUp();
  for (const username of ["bob", "cy"]) {
    await call(dashboardController.saveSettings, application, {
      body: { apiKey: "other", username },
    });
  }
  const [settings, ...rest] = docs(application, "lastfmMeta");
  assert.equal(rest.length, 0);
  assert.equal(settings.username, "cy");
  assert.equal(typeof settings.updatedAt, "string");

  await runSync(application, options);
  assert.equal(requests[0].user, "cy");
});

test("answers 503 without a database", async () => {
  const application = { lastfmConfig: options };
  for (const handler of [statsController.api, statsController.apiTrends]) {
    assert.equal((await call(handler, application)).statusCode, 503);
  }
});

test("shares Last.fm's answers between requests", async () => {
  const application = setUp();
  history = [track("A", 1000)];
  for (const { api } of [
    nowPlayingController,
    scrobblesController,
    lovedController,
  ]) {
    requests = [];
    assert.equal((await call(api, application)).statusCode, 200);
    await call(api, application);
    assert.equal(requests.length, 1);
  }
});

test("links to a public page only where there can be one", async () => {
  const application = setUp();
  let { body } = await call(dashboardController.get, application);
  assert.equal(body.publicUrl, undefined);
  application.lastfmEndpoint = "/lastfmapi";
  ({ body } = await call(dashboardController.get, application));
  assert.equal(body.publicUrl, "/listening");
});

test("starts without a database, and stops", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const application = {};
  const indexes = {};
  const plugin = new LastFmEndpoint(options);
  plugin.init({
    config: { application },
    addEndpoint() {},
    addCollection: (name, keys) => (indexes[name] = keys),
    get database() {
      throw new Error("Not open yet");
    },
  });
  assert.ok("lastfmMeta" in indexes);
  assert.equal(indexes.scrobbles[0].unique, true);
  // SQLite only has ascending indexes
  for (const { key } of indexes.scrobbles) {
    assert.ok(Object.values(key).every((direction) => direction === 1));
  }

  let looked = 0;
  application.collections = { get: () => void looked++ };
  t.mock.timers.tick(5000);
  assert.ok(looked > 0);
  plugin.destroy();
  const before = looked;
  t.mock.timers.tick(3_600_000);
  assert.equal(looked, before);
});
