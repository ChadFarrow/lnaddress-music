# PodcastIndex Feed Discovery

This guide explains how to use the PodcastIndex API to discover and add music feeds from platforms like [Fountain.fm](https://fountain.fm).

## Overview

The app now supports discovering music feeds using the [PodcastIndex API](https://podcastindex.org/api). This allows you to:
- Search for music feeds from specific platforms
- Automatically discover feeds with `medium=music`
- Import discovered feeds into your `data/feeds.json`

## Setup

### 1. Get PodcastIndex API Credentials

1. Visit [https://podcastindex.org/api](https://podcastindex.org/api)
2. Register for a free account
3. Get your API key and secret

### 2. Add Credentials to Environment

Add these to your `.env.local` file:

```bash
PODCAST_INDEX_API_KEY=your-api-key
PODCAST_INDEX_API_SECRET=your-api-secret
```

### 3. Restart Your Development Server

```bash
npm run dev
```

## Usage

The key and the secret stay on your machine or the server. No API route of the site
signs a Podcast Index request for a caller (see "Removed routes" below), so discovery
runs as a script.

### Method 1: Discovery Script (Recommended)

Find fountain.fm music feeds that are not yet in `data/feeds.json`
(`/podcasts/bymedium?medium=music` and `/search/music/byterm?q=fountain`):

```bash
npx tsx scripts/discover-new-fountain-feeds.ts          # dry run
npx tsx scripts/discover-new-fountain-feeds.ts --write  # add them to data/feeds.json
```

### Method 2: Search Script

```bash
npx ts-node scripts/search-fountain-music.ts
```

Or with custom max results:

```bash
npx ts-node scripts/search-fountain-music.ts --max 100
```

### Method 3: Daily Cron

`GET /api/cron/refresh-feeds` runs at 6 AM UTC (`vercel.json`). It searches Podcast Index
for fountain.fm music with a fixed query and adds new feeds. Set `CRON_SECRET` on the host.
With it set, the route answers 401 to a request without `Authorization: Bearer <CRON_SECRET>`;
without it, anyone can run the route.

## Adding Discovered Feeds

### Option 1: Manual Addition

1. Run the discovery script (dry run) to list new feeds
2. Copy the feed entries it prints
3. Add them to `data/feeds.json`:

```json
{
  "feeds": [
    {
      "id": "Pw6d3L9h2Itp3KxLpF3a",
      "originalUrl": "https://feeds.fountain.fm/Pw6d3L9h2Itp3KxLpF3a",
      "type": "album",
      "title": "Flood Gates",
      "priority": "extended",
      "status": "active",
      "source": "podcastindex"
    }
  ]
}
```

4. Rebuild static data:
```bash
npm run update-static-data
```

### Option 2: Via Admin API

Add feeds programmatically:

```bash
curl -X POST http://localhost:3000/api/admin/feeds \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://feeds.fountain.fm/Pw6d3L9h2Itp3KxLpF3a",
    "type": "album",
    "discoverPodroll": true
  }'
```

## Removed routes

### `/api/discover/fountain-music` and `/api/podcastindex/search` (removed 2026-11-29)

Both routes signed a Podcast Index request with the server key for any caller, so
anyone could spend the site's key and its rate limit through them. Nothing in the site
called them; only this page named them. Use the scripts above.

### Feed via PodcastIndex (removed)

`GET /api/podcastindex?feedUrl=<url>&endpoint=...` was removed on 2026-11-25. It put the
caller's `endpoint` into the Podcast Index URL and signed it with the server key, so
anyone could call any Podcast Index endpoint on the site's quota. Nothing in the app
called it, and its fallback called `/api/fetch-rss`, a route that never existed. The
parser reads feeds directly on the server (`lib/feed-fetch.ts`).

## Fountain.fm Feed Structure

Fountain.fm feeds follow the Podcasting 2.0 spec with `medium=music`. Example:

```
https://feeds.fountain.fm/<feed-id>
```

Key features:
- RSS 2.0 compatible
- Podcasting 2.0 namespaces
- Lightning value tags
- Track-level metadata
- Podroll support

## Troubleshooting

### API Credentials Not Working

1. Verify credentials in `.env.local`
2. Check that `PODCAST_INDEX_API_KEY` and `PODCAST_INDEX_API_SECRET` are set
3. Restart the development server

### No Results Found

- Try increasing the `max` parameter
- Check search terms are spelled correctly
- Verify the platform exists in PodcastIndex database

### Feeds Not Parsing

- Some feeds may not be in PodcastIndex database
- The app falls back to direct RSS fetching
- Check feed URL is accessible

## PodcastIndex API Reference

Full API documentation: [https://podcastindex.org/api/docs](https://podcastindex.org/api/docs)

Key endpoints used:
- `search/byterm`: Search feeds by term
- `episodes/byfeedurl`: Get episodes by feed URL
- `feeds/byterm`: Get feeds by search term

## See Also

- [Feed Management](docs/PUBLISHER_FEED_MANAGEMENT.md)
- [README](../README.md)

