# Fan Folio

Your saved fiction, kept on your own phone — full text, images, styling and
all — and searchable in a way the sites it came from are not.

## Versions

[Fan Folio v6 Beta 1](docs/v6-preview.md) installs alongside stable v3 as **Fan Folio Preview**. Install it over an existing v6 Preview to keep your library. For a first install, import a copy of your v3 backup.

The existing UI is preserved as **v2.10.4**: [download the APK](https://github.com/totleightowers/fan-folio/releases/download/v2.10.4/fanfolio.apk). The frozen source is on `frozen/v2`.

Version 3 develops the [UI and journey assessment](docs/v3-ui-assessment.md) in independently released features. Follow the [rollout record](docs/v3-rollout.md), [journey validation](docs/v3-validation.md) and [version policy](docs/version-policy.md).

## Why

The places fiction is published rarely search their own prose, rarely read
offline, and never remember what a story said before its author revised it.
Fan Folio keeps a local copy of everything you have saved, indexes every word,
and preserves earlier versions when a work changes.

It renders a work **as its source renders it**, using the source's own
stylesheets and the author's own custom styling, rather than approximating
them. A story told in chat messages looks like a chat, not like stacked
paragraphs.

## What it does

- **Full-text search** across the whole library, with ranked results and
  highlighted snippets. Phrases, prefixes, `NEAR()`, boolean operators.
- **Metadata filters** over everything stored: include or exclude any tag,
  rating, completion, length, reading state — with counts computed against the
  filters already applied, so narrowing never lands on nothing.
- **Faithful rendering**, with embedded images captured locally so nothing
  rots or phones home.
- **Version history**: when a work's text or its styling changes, the previous
  version is kept and can be read.
- **Reading state**: where you were in every work, what you have finished, what
  you marked for later.
- **Polite syncing**: a single-connection fetcher with human-shaped pacing,
  exponential backoff, and penalties that survive a restart.
- **Recommendations from X/Twitter**: share a public post to Fan Folio on
  Android to queue it and stay in the app you're sharing from. You can share
  several posts in succession. Pasting a post URL into **+ → Add link** in
  Fan Folio opens Downloads instead. Downloads groups the linked
  AO3 works into one job, skipping duplicates and works already saved or
  deleted. The shared thread counts as level one. Fan Folio reads the
  author's posts in each thread and follows links and quotes through level
  four. For the original author's nested lists it continues through level
  six. It collects direct AO3 links in public quotes and pages through the
  author's replies when a list branches. It ignores other people's replies,
  profiles and private posts.
  Thread lookups send public post IDs and page cursors to [FxEmbed](https://api.fxtwitter.com/),
  without archive cookies. If a thread is unavailable, Fan Folio still checks
  the quoted post or X's public embed when possible. There is no cap on
  thread checks or reply pages. Downloads flags partial results if a lookup
  fails or the scan needs to expand more than 256 t.co links. You can pause
  or stop a long scan in Downloads.
- **Import AO3 links**: in Android, open **+ → Import AO3 links** and choose
  a plain text file up to 1 MB with one AO3 work URL per line. Check the
  count and tap **Queue downloads**. Duplicate URLs, works already saved
  and previously deleted works are skipped. Use Add link separately for
  series or chapter links that have no work ID.
- **Bookmark collections**: while signed in, use **+ → Add link** with an AO3
  user's bookmark-list URL to download the available works, even if they have
  never posted a story. The job appears in Downloads with pause, retry and
  restart support. A pseud-specific URL keeps that pseud's scope; an account
  URL reads the whole account's list. Page numbers and search filters in the
  pasted URL are ignored so the full list is read from page one.

## Layout

| | |
|---|---|
| `app/` | the reader — plain ES modules, no framework |
| `app/core/` | logic shared by the app and the tooling |
| `android/` | the WebView shell and an on-device APK build |
| `tools/` | ingest, sync, export and development server |
| `test/` | node's built-in test runner |

## Running it

```sh
npm test                 # the whole suite
npm run check            # every file parses
node tools/serve.mjs     # the reader at http://localhost:8080
cd android && ./build.sh # an APK, built on the phone if you like
```

The app reads one SQLite file. Build it from a folder of EPUBs:

```sh
node tools/ingest-epubs.mjs /path/to/epubs
node tools/export-db.mjs            # a single consistent file to import
```

Add a single work from a link:

```sh
node tools/add-work.mjs <link>
```

## Licence

MIT.

The stylesheets under `app/vendor/` come from
[otwarchive](https://github.com/otwcode/otwarchive) and remain under its
licence. That attribution is a condition of using them and stays regardless of
how the rest of this is described.

The typefaces under `app/fonts/` and `dart/folio_app/fonts/` —
[Literata](https://github.com/googlefonts/literata) and
[Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/) — are used
under the SIL Open Font License 1.1. Its text sits beside them in both
directories, which is the condition of shipping them, and applies to those
files rather than to this app. The two copies are the same faces in the formats
their apps need: woff2 for the 1.x WebView, TrueType for the Flutter bundle.
