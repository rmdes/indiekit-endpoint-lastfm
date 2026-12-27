# CLAUDE.md - Last.fm Listening Activity Endpoint

## Package Overview

**Name:** `@rmdes/indiekit-endpoint-lastfm`
**Type:** Indiekit endpoint plugin
**Repository:** https://github.com/rmdes/indiekit-endpoint-lastfm

**Last.fm Pro:** since 1 December 2026, Last.fm only answers API keys whose owner has a paid Pro subscription. Without it every request gets HTTP 403 with `{ "error": 33 }`: see `isProRequired()` in `lib/lastfm-client.js`. The dashboard says so, the public addresses pass the 403 on, and statistics fall back to the saved scrobbles.

Displays Last.fm scrobble and listening activity including recent tracks, loved tracks, listening statistics, and now playing status. Syncs scrobbles to the database in the background and provides both an admin dashboard and public JSON API routes for Eleventy frontend integration.

## Architecture

### Entry Point
`index.js` exports the `LastFmEndpoint` class, which:
- Registers protected routes (admin dashboard)
- Registers public routes (JSON API for Eleventy widgets)
- Adds collections (`scrobbles`, `lastfmMeta`)
- Starts background sync process (5min interval by default)
- Stores configuration in `application.lastfmConfig`

### Data Flow
```
Last.fm API (ws.audioscrobbler.com)
    ↓
LastFmClient (caching layer, 15min TTL)
    ↓
Background Sync (lib/sync.js, runs every 5min)
    ↓
Database (scrobbles collection)
    ↓
Stats Aggregation (lib/stats.js)
    ↓
In-memory stats, until a sync saves something, or an hour
    ↓
Controllers (dashboard, scrobbles, loved, stats, now-playing)
    ↓
Nunjucks views (admin) OR JSON API (public)
```

### Key Architectural Decisions
1. **Dual Data Sources:** Recent scrobbles from API (fast), historical data from the database (complete)
2. **Stats Caching:** Counting reads all scrobbles and asks Last.fm for 6 lists, so `getStats()` in `lib/sync.js` keeps the result. The dashboard and `/api/stats` share it
3. **Shared API Cache:** Every request makes its own `LastFmClient`, so the cache is at module level. Scrobbles are kept for a minute at most. The sync uses `cacheTtl: 0`, which neither reads nor fills it
4. **DB Settings Override:** Admin can configure API key/username in dashboard, which overrides env vars

## Key Files

| File | Purpose |
|------|---------|
| `index.js` | Plugin entry point, route registration, collections, sync initialization |
| `lib/lastfm-client.js` | Last.fm API client with caching (15min TTL by default) |
| `lib/sync.js` | Background sync process, incremental scrobble fetching, stats cache |
| `lib/stats.js` | Counts for top artists/albums, trends, summaries |
| `lib/utils.js` | Data transformation utilities (formatScrobble, getCoverUrl, parseDate, etc.) |
| `lib/config.js` | Database settings loader (admin UI settings override env vars) |
| `lib/controllers/dashboard.js` | Admin dashboard with overview, settings, and manual sync |
| `lib/controllers/scrobbles.js` | Recent scrobbles API |
| `lib/controllers/loved.js` | Loved tracks API |
| `lib/controllers/stats.js` | Statistics API (summary, top artists/albums, trends) |
| `lib/controllers/now-playing.js` | Now playing/recently played API |
| `views/lastfm.njk` | Admin dashboard template |
| `locales/en.json` | Internationalization strings |

## Routes

### Protected Routes (Admin)
Authentication required via Indiekit's auth middleware.

| Route | Controller | Method | Purpose |
|-------|------------|--------|---------|
| `GET /lastfm` | `dashboardController.get` | GET | Admin dashboard overview with settings form |
| `POST /lastfm/settings` | `dashboardController.saveSettings` | POST | Save API key/username to the database |
| `POST /lastfm/sync` | `dashboardController.sync` | POST | Trigger manual sync (bypasses interval) |

### Public Routes (JSON API)
No authentication required. Used by Eleventy frontend widgets.

| Route | Controller | Response |
|-------|------------|----------|
| `GET /lastfm/api/now-playing` | `nowPlayingController.api` | `{ playing: bool, status, track, artist, album, ... }` |
| `GET /lastfm/api/scrobbles?page=1&limit=20` | `scrobblesController.api` | `{ scrobbles: [...], total: N, page: N, hasNext: bool, hasPrev: bool }` |
| `GET /lastfm/api/loved?page=1&limit=20` | `lovedController.api` | `{ loved: [...], total: N, page: N, hasNext: bool, hasPrev: bool }` |
| `GET /lastfm/api/stats` | `statsController.api` | `{ summary: {...}, topArtists: {...}, topAlbums: {...}, trends: [...] }` |
| `GET /lastfm/api/stats/trends?days=30` | `statsController.apiTrends` | `{ trends: [...], days: N }` |

## Database

Use only [Indiekit's Collection API](https://getindiekit.com/api/add-collection), so that the plug-in works on MongoDB and SQLite: no `aggregate`, no `updateOne` with `upsert`, no `Date` or `undefined` in documents. Never look for a database in `init()`: Indiekit opens it after plugins initialise.

### Collection: `scrobbles`
Stores all synced scrobbles.

```javascript
{
  _id: ObjectId,
  lastfmId: String,           // Unique ID: "Artist:Track:UnixTimestamp"
  trackTitle: String,
  trackUrl: String | null,
  artistName: String,
  artistMbid: String | null,  // MusicBrainz ID
  albumTitle: String | null,
  albumMbid: String | null,
  mbid: String | null,        // Track MusicBrainz ID
  coverUrl: String | null,    // Album art URL
  loved: Boolean,
  scrobbledAt: String,        // ISO 8601 string (e.g., "2025-02-13T14:30:00.000Z")
  syncedAt: String            // ISO 8601 string
}
```

**Indexes:**
- `{ trackTitle: 1, artistName: 1, scrobbledAt: 1 }` - Unique, to save a scrobble once
- `{ scrobbledAt: 1 }` - Latest scrobble, trends. Ascending: SQLite has no other

Databases older than 1.1.0 also have indexes on `lastfmId`, `artistName` and `albumTitle`. They do no harm. Do not declare `lastfmId` again: theirs is `sparse`, and MongoDB refuses the same index with other options.

### Collection: `lastfmMeta`
Stores plugin metadata and user settings.

```javascript
{
  _id: ObjectId,
  key: "settings",            // Document type identifier
  apiKey: String,             // Last.fm API key (overrides env var)
  username: String,           // Last.fm username (overrides env var)
  updatedAt: String           // ISO 8601 string
}
```

No indexes required (small collection, single document).

## Configuration Options

Configure in `indiekit.config.js`:

```javascript
export default {
  plugins: ["@rmdes/indiekit-endpoint-lastfm"],
  "@rmdes/indiekit-endpoint-lastfm": {
    mountPath: "/lastfm",                  // default: /lastfm
    apiKey: process.env.LASTFM_API_KEY,    // can be overridden in admin
    username: process.env.LASTFM_USERNAME, // can be overridden in admin
    cacheTtl: 900_000,                     // default: 15 minutes
    syncInterval: 300_000,                 // default: 5 minutes
    limits: { scrobbles: 20, loved: 20, topArtists: 10, topAlbums: 10 },
  },
};
```

### Environment Variables

- `LASTFM_API_KEY` - Last.fm API key (get one at last.fm/api/account/create)
- `LASTFM_USERNAME` - Last.fm username to fetch scrobbles from

**Note:** Settings saved in the admin UI override environment variables. This allows runtime reconfiguration without restarting Indiekit.

## Inter-Plugin Relationships

### Navigation Integration
Registers a navigation item in Indiekit's admin sidebar:
```javascript
get navigationItems() {
  return {
    href: this.options.mountPath,
    text: "lastfm.title",
    requiresDatabase: true,
  };
}
```

### Shortcut Integration
Registers a shortcut in Indiekit's admin dashboard:
```javascript
get shortcutItems() {
  return {
    url: this.options.mountPath,
    name: "lastfm.scrobbles",
    iconName: "syndicate",
    requiresDatabase: true,
  };
}
```

### Config
`init()` stores the options in `application.lastfmConfig` and the mount path in `application.lastfmEndpoint`.

## Known Gotchas

### 1. Date Handling Convention (CRITICAL)
**All dates MUST be stored as ISO 8601 strings, NOT Date objects.**

This is the Indiekit date handling convention. The Nunjucks `| date` filter is `@indiekit/util`'s `formatDate()`, which calls `date-fns parseISO(string)` and ONLY accepts ISO strings.

**Correct pattern:**
```javascript
// Storage — use .toISOString()
scrobbledAt: new Date().toISOString(),
syncedAt: new Date().toISOString(),

// Controller — pass through unchanged
published: item.scrobbledAt, // already ISO string

// Template — use | date filter with guard
{% if scrobbledAt %}
  {{ scrobbledAt | date("PPp") }}
{% endif %}
```

**What breaks:**
```javascript
// WRONG — Date objects crash | date filter with "dateString.split is not a function"
scrobbledAt: new Date(),

// WRONG — null/undefined crashes with "Cannot read properties of undefined (reading 'match')"
{{ scrobbledAt | date("PPp") }} // without {% if %} guard
```

**Historical note:** Early versions stored `Date` objects. `migrateLegacyDates()` converts them before the first sync.

### 2. Statistics without a database
`/api/stats` and `/api/stats/trends` answer 503 without a database.

### 3. Incremental Sync
Each sync asks for scrobbles since the latest one saved, which Last.fm returns again; it is skipped by `lastfmId`. New ones are saved oldest first, so that a sync that stops halfway leaves no gap.

### 4. First Sync is Partial
On first sync, the plugin fetches only the most recent 2,000 scrobbles (10 pages × 200 per page) to avoid rate limits and long sync times.

**Implication:** Historical scrobbles beyond 2,000 are not synced unless you modify `maxPages` in `getAllRecentTracks()`.

**Workaround:** For complete history sync, temporarily increase `maxPages` in `lib/sync.js`:
```javascript
newScrobbles = await client.getAllRecentTracks(100); // ~20,000 tracks
```

### 5. Last.fm API Rate Limits
Last.fm has unpublished rate limits. From experience:
- ~5 requests/second is safe
- Bursts of 10+ requests/second may trigger 29 (rate limit exceeded)
- Error codes 8, 11, 16, 29 are transient (503 retry)

The plugin uses:
- API-level caching (15min TTL)
- Sequential page fetching in sync (no parallel requests)
- Transient error detection and 503 status codes

### 6. Top Artists/Albums: API vs DB
Top artists and albums come from Last.fm, which knows the full history, or from the saved scrobbles when it refuses, as it does without Pro. Those from Last.fm also have `rank` and `url`.

### 7. Nunjucks `| dump | safe` Breaks on Single Quotes
**Problem:** Hidden form inputs using `value='{{ data | dump | safe }}'` break when JSON contains single quotes.

**Fix:** Remove `| safe` — browsers auto-decode HTML entities from `.value`:
```nunjucks
{# WRONG #}
<input type="hidden" name="settings" value='{{ settings | dump | safe }}'>

{# CORRECT #}
<input type="hidden" name="settings" value="{{ settings | dump }}">
```

## Dependencies

### Runtime
- `@indiekit/error` (^1.0.0-beta.25) - Error handling
- `express` (^5.0.0) - HTTP routing

### Peer
- `@indiekit/indiekit` (>=1.0.0-beta.25) - Core plugin API

### Implicit
- Relies on native `fetch` (Node 18+)
- A database, any adapter
- Uses Indiekit's `@indiekit/util` for date formatting in templates

## Debugging Tips

### Enable Last.fm API Logging
The plugin logs errors to console but not successful requests. To debug API calls:
```javascript
// In lib/lastfm-client.js, add before line 43:
console.log('[Last.fm] Fetching:', url.toString());
```

### Trigger Manual Sync
Click "Sync Now" in the admin dashboard or POST to `/lastfm/sync`.

### Inspect the Collections
```javascript
// In the MongoDB shell
use indiekit
db.scrobbles.find().limit(5).sort({ scrobbledAt: -1 })
db.scrobbles.countDocuments()
db.lastfmMeta.find()
```

### Test Public API Routes Locally
```bash
# Without auth (public routes)
curl http://localhost:3000/lastfm/api/now-playing
curl http://localhost:3000/lastfm/api/scrobbles
curl http://localhost:3000/lastfm/api/stats
```

## Common Patterns

### Adding a New Public API Route
1. Create controller method in `lib/controllers/new-feature.js`
2. Export `api` method that returns JSON
3. Register route in `index.js`:
   ```javascript
   publicRouter.get('/api/new-feature', newFeatureController.api);
   ```
### Formatting Last.fm Data
Last.fm API returns inconsistent structures. Always use utils:
```javascript
import { getArtistName, getAlbumName, getCoverUrl, parseDate } from './utils.js';

const artist = getArtistName(track); // Handles artist.name, artist["#text"], or string
const album = getAlbumName(track);   // Handles album["#text"], album, or null
const cover = getCoverUrl(track);    // Gets best available cover size
const date = parseDate(track.date);  // Handles Last.fm date object or ISO string
```

## Testing

Run `npm test`. `tests/support/database.js` is an in-memory Collection API that throws on anything outside it.

## Testing Checklist

- [ ] Admin dashboard loads without errors
- [ ] Settings form saves, and overrides env vars
- [ ] Manual sync button works and shows success message
- [ ] Now playing widget shows current track (if playing)
- [ ] Recent scrobbles display correctly
- [ ] Loved tracks display correctly
- [ ] Statistics page shows top artists/albums/trends
- [ ] Public API routes return valid JSON
- [ ] Stats cache populates during background sync
- [ ] Scrobbles are deduplicated correctly (no duplicates)
- [ ] Date fields are ISO strings 
- [ ] All dates render correctly with `| date` filter
- [ ] Navigation item appears in Indiekit admin sidebar
- [ ] Shortcut appears in Indiekit admin dashboard
- [ ] Error states render correctly (no API key, API failure, 503 without a database)
- [ ] Transient Last.fm errors (rate limits) return 503 with retry header

## Changelog Endpoint Integration

This plugin is designed to integrate with the `/listening` page on the Eleventy frontend, which aggregates listening activity from multiple sources (Last.fm, Funkwhale, etc.).

The public API routes provide all necessary data for widgets:
- `/api/now-playing` - Current or recently played track
- `/api/scrobbles` - Paginated scrobble history
- `/api/stats` - Comprehensive statistics (summary, top artists/albums, trends)

See `indiekit-eleventy-theme` for widget implementation examples.
