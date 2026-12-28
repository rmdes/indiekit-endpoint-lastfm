# @rmdes/indiekit-endpoint-lastfm

> [!IMPORTANT]
> **You need a paid [Last.fm Pro](https://www.last.fm/pro) subscription.** Since 1 December 2026, Last.fm only lets an API key read data if the owner of the key subscribes to Pro ([announcement](https://support.last.fm/t/api-keys-will-require-pro-from-1st-december/121030)). Without it, this plug-in cannot collect anything: Last.fm answers every request with "Pro Required". Sending scrobbles to Last.fm stays free, but that is not what this plug-in does.

[Last.fm](https://www.last.fm) listening activity endpoint for Indiekit. Collect your scrobbles, loved tracks and statistics, and publish them as data.

The plug-in collects and publishes. It does not add a page to your website: your theme does that, whatever it is built with. See [Show it on your website](#show-it-on-your-website).

The data is public: anyone who knows the address can read it.

## If you used it before December 2026

Without Pro, the scrobbles already saved in your database stay there, and `/lastfm/api/stats` keeps counting them. Everything else answers with an error. Once the owner of the key subscribes, the next sync resumes from the last scrobble saved.

## Installation

```bash
npm install @rmdes/indiekit-endpoint-lastfm
```

## Configuration

Add to your `indiekit.config.js`:

```javascript
export default {
  plugins: ["@rmdes/indiekit-endpoint-lastfm"],
  "@rmdes/indiekit-endpoint-lastfm": {
    username: "your-username",
  },
};
```

| Option | Type | Description |
| :--- | :--- | :--- |
| `apiKey` | `string` | [API key](https://www.last.fm/api/account/create) of an account with Last.fm Pro. **Required**, defaults to the `LASTFM_API_KEY` environment variable. Keep it there, not in the configuration file. |
| `username` | `string` | Last.fm username to follow. **Required**, defaults to the `LASTFM_USERNAME` environment variable. |
| `mountPath` | `string` | Path to the plug-in. _Optional_, defaults to `/lastfm`. |
| `limits` | `object` | How many items to return: `scrobbles` (20), `loved` (20), `topArtists` (10) and `topAlbums` (10). _Optional_. |
| `syncInterval` | `number` | How often to save new scrobbles, in milliseconds. _Optional_, defaults to `300000` (5 minutes). |
| `cacheTtl` | `number` | How long to keep Last.fm's list of loved tracks, in milliseconds. _Optional_, defaults to `900000` (15 minutes). Scrobbles are kept for a minute at most. |

You can also enter the key and username on the plug-in's page in Indiekit. Those saved there come first.

## Requirements

- **Last.fm Pro**, for the owner of the API key
- **Indiekit:** `>=1.0.0-beta.25`
- **Database:** for statistics, any [database adapter](https://getindiekit.com/api/add-collection) Indiekit offers
- **Node.js:** `>=22.1`

## Data

| Address | Contents |
| :--- | :--- |
| `/lastfm/api/scrobbles?page=1&limit=20` | `scrobbles`: what you listened to, latest first |
| `/lastfm/api/now-playing` | The latest scrobble. `status` is `now-playing` for an hour, then `recently-played` for a day |
| `/lastfm/api/loved?page=1&limit=20` | `loved`: your loved tracks |
| `/lastfm/api/stats` | `summary`, `topArtists` and `topAlbums`, each for `all`, `month` and `week`, and `trends`: plays per day over 30 days |
| `/lastfm/api/stats/trends?days=30` | `trends`: plays per day, for up to 90 days |

The first sync saves your latest 2,000 scrobbles or so. `summary` and `trends` count what is saved; `topArtists` and `topAlbums` come from Last.fm, which knows your full history.

When Last.fm refuses a request, or there is no database to count from, the answer is an error status, so that a site build stops instead of publishing an empty page.

## Show it on your website

Read the data when your site builds, and rebuild it on a schedule: listening to a track does not trigger a build the way publishing a post does. Replace `https://indiekit.example` with the address of your Indiekit server.

The examples put the page at `/listening/`. If Indiekit and your website share one domain, `/lastfm` belongs to the plug-in. They show your latest scrobbles; the other data works the same way.

### Eleventy

`_data/listening.js`:

```js
export default async function () {
  const response = await fetch("https://indiekit.example/lastfm/api/scrobbles");
  if (!response.ok) throw new Error(`Last.fm: ${response.status}`);
  return response.json();
}
```

`listening.njk`, in your content directory:

```njk
---
title: Listening
permalink: /listening/
---
<ul>
{% for item in listening.scrobbles %}
  <li>
    <a href="{{ item.trackUrl }}">{{ item.track }}</a>
    {{ item.artist }}
  </li>
{% endfor %}
</ul>
```

### Hugo

`content/listening.md`:

```md
---
title: Listening
layout: listening
---
```

`layouts/_default/listening.html`:

```go-html-template
{{ define "main" }}
{{ $url := "https://indiekit.example/lastfm/api/scrobbles" }}
{{ with try (resources.GetRemote $url) }}
  {{ with .Err }}
    {{ errorf "Last.fm: %s" . }}
  {{ else with .Value }}
    {{ $data := . | transform.Unmarshal (dict "format" "json") }}
    <ul>
    {{ range $data.scrobbles }}
      <li>
        <a href="{{ .trackUrl }}">{{ .track }}</a>
        {{ .artist }}
      </li>
    {{ end }}
    </ul>
  {{ else }}
    {{ errorf "Last.fm: nothing at %s" $url }}
  {{ end }}
{{ end }}
{{ end }}
```

Hugo keeps what it downloads: build with `--ignoreCache`, or set `maxAge` for `getresource` under [caches](https://gohugo.io/configuration/caches/).

Hugo does not read from `localhost` or a private address by default. To try this with Indiekit on your own machine, allow its address:

```sh
HUGO_SECURITY_HTTP_URLS='^http://localhost:3000/' hugo --ignoreCache
```

### Jekyll

Jekyll cannot read an address itself. Download the file before each build:

```sh
curl -fsS https://indiekit.example/lastfm/api/scrobbles -o _data/listening.json
```

`listening.html`:

```liquid
---
title: Listening
permalink: /listening/
---
<ul>
{% for item in site.data.listening.scrobbles %}
  <li>
    <a href="{{ item.trackUrl }}">{{ item.track | escape }}</a>
    {{ item.artist | escape }}
  </li>
{% endfor %}
</ul>
```

## License

MIT
