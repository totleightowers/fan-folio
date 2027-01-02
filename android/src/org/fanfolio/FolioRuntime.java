package org.fanfolio;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * One process-owned WebView, queue, archive pacer and database. The Activity
 * attaches a window; the foreground service keeps the same runtime working
 * without that window and can restore it from persisted jobs after a restart.
 * No Activity reference is retained while detached.
 */
public class FolioRuntime extends android.content.ContextWrapper {

    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    /* The page holds the bridge to the library, so nothing but its own files
       may run in it. The same policy is declared in index.html. */
    private static final String CONTENT_SECURITY_POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'";
    private static final String REBUILD_CHAPTER_SEARCH =
        "INSERT INTO chapter_fts(chapter_fts) VALUES('rebuild')";
    private static final int PICK_DATABASE = 1, PICK_PERSONAL = 61;
    private static final int SAVE_DATABASE = 2;
    private static final int PICK_EPUBS = 3;
    private static final int SAVE_DIAGNOSTICS = 4;

    /**
     * The books somebody chose, held between the picker and the reading.
     *
     * A content URI from the picker is readable for as long as this activity
     * lives and no longer, so the bytes cannot be fetched later from a note
     * written down somewhere. They are read one at a time, on demand, which
     * also keeps a shelf of two hundred EPUBs from arriving in memory at once.
     */
    private final java.util.List<Uri> pickedEpubs = new java.util.ArrayList<>();
    private static final int MAX_ROWS = 2000;

    /* Statements that read nothing useful and reach outside this archive. */
    private static final java.util.regex.Pattern PRAGMA_OR_ATTACH =
        java.util.regex.Pattern.compile("\\b(pragma|attach|detach|vacuum|load_extension)\\b",
            java.util.regex.Pattern.CASE_INSENSITIVE);

    private WebView web;
    private volatile Bridge bridge;
    private long lastRendererLoss;
    private static final int PICK_COVER = 62;
    private android.webkit.ValueCallback<Uri[]> coverResult;
    private WebView signInView;
    private boolean signInAfterClear;
    private FrameLayout root;
    private volatile SQLiteDatabase db;
    private final java.util.concurrent.ExecutorService libraryWorker =
        java.util.concurrent.Executors.newSingleThreadExecutor();
    // Only the main thread touches the overlay or the WebView. A picker can
    // return to a newly created process while its library is still opening.
    private LibraryProgress progress;
    private boolean opening, waitingForPage;
    private Runnable pendingDocument;
    private final Object imageLock = new Object();
    private String imageUserAgent;
    private final ArchiveHttp archiveHttp = new ArchiveHttp(new ArchiveHttp.Cookies() {
        @Override public String get(String url) { return archiveCookies(url); }
        @Override public void save(String url, java.util.List<String> values) {
            acceptArchiveCookies(url, values);
        }
    });

    private static FolioRuntime instance;
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    private final android.content.MutableContextWrapper viewContext;
    private java.lang.ref.WeakReference<MainActivity> activity = new java.lang.ref.WeakReference<>(null);
    private boolean loaded;
    private volatile boolean ready;
    private final java.util.concurrent.atomic.AtomicReference<String> pendingCommand = new java.util.concurrent.atomic.AtomicReference<>();

    private final ArchiveRequests archiveRequests = new ArchiveRequests(
        java.util.concurrent.Executors.newSingleThreadExecutor(), new Runnable() { @Override public void run() {
            ui.post(new Runnable() { @Override public void run() {
                if (ready) toPage("window.__pollArchiveRequests && window.__pollArchiveRequests()");
            }});
        }});

    // Called only on the main thread, by either the service or the Activity.
    static FolioRuntime get(android.content.Context context) {
        if (instance == null) instance = new FolioRuntime(context.getApplicationContext());
        return instance;
    }

    private FolioRuntime(android.content.Context application) {
        super(application);
        DownloadDiagnostics.event("runtime_create");
        viewContext = new android.content.MutableContextWrapper(application);
        root = new FrameLayout(viewContext);
        root.setBackgroundColor(0xFF000000);

        createReaderView();
        openOnStart();
    }

    private void createReaderView() {
        web = new WebView(viewContext);
        imageUserAgent = WebSettings.getDefaultUserAgent(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        if (Build.VERSION.SDK_INT >= 26)
            web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setBackgroundColor(0xFF000000);
        bridge = new Bridge();
        web.addJavascriptInterface(bridge, "ArchiveNative");
        android.webkit.CookieManager.getInstance().setAcceptCookie(true);

        web.setWebChromeClient(new android.webkit.WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view,
                    android.webkit.ValueCallback<Uri[]> result, FileChooserParams params) {
                if (view.getUrl() == null || !view.getUrl().startsWith(ORIGIN + "/")) return false;
                if (coverResult != null) coverResult.onReceiveValue(null);
                coverResult = result;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                if (java.util.Arrays.asList(params.getAcceptTypes()).contains("text/plain")) {
                    pick.setType("text/plain");
                } else {
                    pick.setType("image/*").putExtra(Intent.EXTRA_MIME_TYPES,
                        new String[]{"image/jpeg","image/png","image/webp"});
                }
                startActivityForResult(pick, PICK_COVER);
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return route(r.getUrl());
            }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap f) {
                pageTrusted = HOST.equals(Uri.parse(url).getHost());
                ready = false;
                archiveRequests.discard();
                DownloadDiagnostics.event("page_started", "trusted", pageTrusted);
            }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                DownloadDiagnostics.event("renderer_gone", "crashed", detail.didCrash(), "priority", detail.rendererPriorityAtExit());
                recoverRenderer(view, detail.didCrash());
                return true;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                // A saved chapter or redirect must not launch another app.
                // Explicit archive buttons use the dedicated browser bridge.
                if (!r.isForMainFrame() || !r.hasGesture()) return true;
                if (!"https".equalsIgnoreCase(u.getScheme())
                        && !"http".equalsIgnoreCase(u.getScheme())
                        && !"mailto".equalsIgnoreCase(u.getScheme())) return true;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });

        if (Build.VERSION.SDK_INT >= 29) web.setWebViewRenderProcessClient(new android.webkit.WebViewRenderProcessClient() {
            @Override public void onRenderProcessUnresponsive(WebView view, android.webkit.WebViewRenderProcess renderer) {
                DownloadDiagnostics.event("renderer_unresponsive");
            }
            @Override public void onRenderProcessResponsive(WebView view, android.webkit.WebViewRenderProcess renderer) {
                DownloadDiagnostics.event("renderer_responsive");
            }
        });

        // Keep any native transfer or sign-in panel above a replacement reader.
        root.addView(web, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (progress != null)
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
    }

    // Android can reclaim just the renderer while the process still owns the
    // database, download service and an in-flight import. Rebuild only the view.
    private boolean replacedWhileHidden;

    private void recoverRenderer(WebView lost, boolean crashed) {
        if (lost != web) return;
        pageTrusted = ready = false;
        coverResult = null;
        archiveRequests.discard();
        bridge.queryThread.shutdownNow();
        root.removeView(lost);
        lost.destroy();
        replacedWhileHidden = !root.hasWindowFocus();
        createReaderView();
        if (!loaded || opening) return; // openOnStart will finish loading it

        long now = android.os.SystemClock.elapsedRealtime();
        boolean repeated = lastRendererLoss != 0 && now - lastRendererLoss < 30000;
        lastRendererLoss = now;
        if (repeated && (progress == null || waitingForPage)) {
            // Do not keep reopening a page that immediately kills the renderer.
            if (progress == null) showProgress("Recovering Fan Folio", "");
            waitingForPage = false;
            ui.removeCallbacks(pageTimeout);
            progress.retry("The reader stopped again", "Your saved tabs are still available. Reopen Fan Folio on Home.",
                new Runnable() { @Override public void run() {
                    hideProgress();
                    web.loadUrl(ORIGIN + "/index.html?recovery=home");
                }});
            return;
        }
        if (progress == null) {
            showProgress("Restoring Fan Folio", "Reopening your saved tabs…");
            waitForPage();
        }
        web.loadUrl(ORIGIN + (crashed || repeated ? "/index.html?recovery=home" : "/index.html"));
    }

    // A WebView created under a stopped Activity can start with an empty
    // viewport. Re-measure it once the window is visible again, without
    // reloading the page, changing tabs or starting another download.
    void windowVisible(MainActivity screen) {
        if (!replacedWhileHidden || activity.get() != screen) return;
        replacedWhileHidden = false;
        resized();
        web.invalidate();
        web.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED);
    }

    void saveReadingPlace(MainActivity screen) {
        if (activity.get() == screen && ready)
            toPage("window.__saveReadingPlace && window.__saveReadingPlace()");
    }

    private void load() {
        if (loaded || opening) return;
        loaded = true;
        web.loadUrl(ORIGIN + "/index.html");
    }

    void attach(MainActivity screen, Intent intent) {
        DownloadDiagnostics.event("runtime_attach");
        activity = new java.lang.ref.WeakReference<>(screen);
        if (root.getParent() instanceof ViewGroup) ((ViewGroup) root.getParent()).removeView(root);
        viewContext.setBaseContext(screen);
        screen.setContentView(root);
        acceptIntent(intent);
        load();
        resized();
        if (ready) toPage("window.__wakeDownloads && window.__wakeDownloads()");
    }

    void detach(MainActivity screen) {
        if (activity.get() != screen) return;
        DownloadDiagnostics.event("runtime_detach");
        if (signInView != null) closeSignIn(isSignedIn());
        if (root.getParent() instanceof ViewGroup) ((ViewGroup) root.getParent()).removeView(root);
        activity.clear();
        viewContext.setBaseContext(getApplicationContext());
        // The service still owns this runtime. Never close its DB or WebView here.
    }

    void resized() {
        web.requestLayout();
        ui.post(new Runnable() { @Override public void run() {
            toPage("window.__resized && window.__resized()");
        }});
    }

    void evaluate(String js, android.webkit.ValueCallback<String> callback) {
        web.evaluateJavascript(js, callback);
    }

    void toPage(String js) { web.evaluateJavascript(js, null); }

    private void runOnUiThread(Runnable task) { ui.post(task); }

    @Override public void startActivity(Intent intent) {
        MainActivity screen = activity.get();
        if (screen != null && !screen.isDestroyed()) screen.startActivity(intent);
    }

    private void startActivityForResult(Intent intent, int request) {
        runOnUiThread(new Runnable() { @Override public void run() {
            MainActivity screen = activity.get();
            // The picker launches on this thread, after the bridge call has returned.
            try {
                if (screen != null && !screen.isDestroyed()) {
                    screen.startActivityForResult(intent, request);
                    return;
                }
            } catch (android.content.ActivityNotFoundException | SecurityException e) {
                DownloadDiagnostics.failure("picker_unavailable", e);
            }
            if (request == PICK_COVER) onActivityResult(request, Activity.RESULT_CANCELED, null);
            if (pageTrusted) toPage("window.__pickerUnavailable && window.__pickerUnavailable("
                + (request == SAVE_DATABASE) + ")");
        }});
    }

    static void startWorker(android.content.Context context, String command) {
        FolioRuntime runtime = get(context);
        if (command != null) runtime.pendingCommand.set(command);
        runtime.load();
        if (runtime.ready) runtime.deliverCommand();
    }

    private void deliverCommand() {
        if (hasSharedPosts()) toPage("window.__queueSharedPosts && window.__queueSharedPosts()");
        String command = pendingCommand.getAndSet(null);
        if (command != null) web.evaluateJavascript(
            "window." + command + " && window." + command + "(); window.__downloadsPending && window.__downloadsPending()",
            new android.webkit.ValueCallback<String>() { @Override public void onReceiveValue(String value) {
                if ("false".equals(value)) DownloadService.workerReady(false);
            }});
    }

    private boolean hasSharedPosts() {
        return db != null && !ShareActivity.inbox(this).getAll().isEmpty();
    }

    static void tick() {
        FolioRuntime runtime = instance;
        if (runtime == null || !runtime.ready) return;
        runtime.web.evaluateJavascript("window.__tick && window.__tick()",
            new android.webkit.ValueCallback<String>() { @Override public void onReceiveValue(String value) {
                if ("true".equals(value)) DownloadService.workerResponded();
            }});
    }

    /**
     * From Android 13 a notification needs asking for.
     *
     * The service runs either way — this is about whether the reader can see
     * what it is doing and press Pause. Asked when there is first something to
     * show rather than on a first run that has nothing to notify about, and
     * asked once: a refusal is an answer.
     */
    private boolean askedAboutNotifications = false;

    private void askAboutNotificationsOnce() {
        runOnUiThread(new Runnable() { @Override public void run() {
            MainActivity screen = activity.get();
            if (screen == null || screen.isDestroyed() || askedAboutNotifications || Build.VERSION.SDK_INT < 33) return;
            askedAboutNotifications = true;
            if (screen.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                screen.requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 7);
            }
        }});
    }

    /* --------------------------------------------------------- opening links */

    /**
     * A link the reader opened or shared into the app.
     *
     * Held until the page says it is ready. An intent can arrive before the
     * WebView has loaded — that is the usual case on a cold start — and
     * calling into a page that does not exist yet silently does nothing.
     */
    private String pendingLink;
    /* Where an intent asked to land, held for the same reason a link is: the
       notification can be tapped before the page it wants exists. */
    private String pendingOpen;

    /** The work link out of an intent, whether opened or shared. */
    private String linkFrom(Intent intent) {
        if (intent == null) return null;
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            return data == null ? null : data.toString();
        }
        if (Intent.ACTION_SEND.equals(action)) {
            /*
             * Shared text is usually "Title https://…" rather than a bare link,
             * so the link has to be picked out of it.
             *
             * Done by splitting on whitespace rather than with a pattern.
             * A pattern of the obvious shape — scheme, then any run of
             * non-space, then the works path, then more non-space — reads
             * naturally and backtracks polynomially on text made of repeated
             * scheme prefixes. Shared text is precisely the kind of input
             * somebody else chooses, so this looks at each word once instead.
             */
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text == null) return null;
            for (String word : text.split("\\s+")) {
                if (word.length() > 2000) continue;
                String lower = word.toLowerCase(Locale.ROOT);
                if ((lower.startsWith("http://") || lower.startsWith("https://"))
                        && (lower.contains("/works/") || lower.contains("/bookmarks")
                            || lower.contains("/status/"))) {
                    return word;
                }
            }
            return text.trim();
        }
        return null;
    }

    void acceptIntent(Intent intent) {
        if (intent == null) return;
        String link = linkFrom(intent);
        String where = intent.getStringExtra("open");
        intent.removeExtra("open");
        if (!ready) {
            if (link != null) pendingLink = link;
            if (where != null) pendingOpen = where;
        } else {
            if (link != null) toPage("window.__openLink && window.__openLink(" + quote(link) + ")");
            if (where != null) toPage("window.__open && window.__open(" + quote(where) + ")");
        }
    }

    /* ------------------------------------------------------------ database */

    private File databaseFile() { return new File(getFilesDir(), "archive.db"); }

    private File stagedFile() { return new File(getFilesDir(), "incoming.db"); }

    private void showProgress(String title, String detail) {
        progress = new LibraryProgress(viewContext);
        progress.stage(title, detail);
        root.addView(progress, new FrameLayout.LayoutParams(-1, -1));
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        progress.requestFocus();
    }

    // The panel outlives the Activity, like the WebView it covers.
    private void hideProgress() {
        if (progress == null) return;
        waitingForPage = false;
        ui.removeCallbacks(pageTimeout);
        progress.finish();
        root.removeView(progress);
        progress = null;
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        if (pendingDocument != null) {
            Runnable next = pendingDocument;
            pendingDocument = null;
            next.run();
        }
    }

    boolean libraryBack() { return progress != null && progress.back(); }

    private void stage(String title, String detail) {
        ui.post(new Runnable() { @Override public void run() { if (progress != null) progress.stage(title, detail); }});
    }

    private final LibraryTransfer.Progress copyProgress = new LibraryTransfer.Progress() {
        @Override public void update(long bytes, long total) {
            ui.post(new Runnable() { @Override public void run() {
                if (progress != null) progress.copying(bytes, total);
            }});
        }
    };
    private final Runnable dismissProgress = new Runnable() {
        @Override public void run() { hideProgress(); }
    };
    private final Runnable clearStaging = new Runnable() {
        @Override public void run() {
            try { SQLiteDatabase.deleteDatabase(stagedFile()); }
            catch (RuntimeException e) { DownloadDiagnostics.failure("library_cleanup_failed", e); }
        }
    };

    private void waitForPage() {
        ui.removeCallbacks(pageTimeout);
        progress.stage("Opening your library", "Preparing your shelves…");
        waitingForPage = true;
        ui.postDelayed(pageTimeout, 120_000);
    }

    // A renderer failure must not trap the reader behind the loading screen.
    private final Runnable pageTimeout = new Runnable() {
        @Override public void run() {
            if (!waitingForPage || progress == null) return;
            waitingForPage = false;
            progress.result("Library is taking longer than expected",
                "Your database is open. Close this message to check the library.", dismissProgress);
        }
    };

    private void openOnStart() {
        // An interrupted copy is disposable. Never remove archive.db on startup.
        libraryWorker.execute(clearStaging);
        if (!databaseFile().exists()) return;
        opening = true;
        showProgress("Opening your library", "Checking the saved library…");
        libraryWorker.execute(new Runnable() { @Override public void run() {
            openDatabase();
            ui.post(new Runnable() { @Override public void run() {
                opening = false;
                if (db != null) waitForPage();
                else progress.result("Could not open your library",
                    "Your library file is still here. Check free storage and reopen Fan Folio before importing anything else.",
                    dismissProgress);
                load();
            }});
        }});
    }

    private void openDatabase() {
        SQLiteDatabase opened = null;
        try {
            opened = openLibraryFile();
            migrate(opened);
            discardImagePlaceholders(opened);
            db = opened;
        } catch (Exception e) {
            if (opened != null) opened.close();
            DownloadDiagnostics.failure("library_open_failed", e);
        }
    }

    private SQLiteDatabase openLibraryFile() {
        // Android's default corruption handler can delete the file. Preserve it
        // for recovery instead, even when the OS cannot open it.
        return SQLiteDatabase.openDatabase(databaseFile().getPath(), null,
            SQLiteDatabase.OPEN_READWRITE | SQLiteDatabase.NO_LOCALIZED_COLLATORS,
            new android.database.DatabaseErrorHandler() {
                @Override public void onCorruption(SQLiteDatabase broken) {
                    DownloadDiagnostics.event("library_corruption");
                }
            });
    }

    /**
     * Every column the app queries, and the type it is created with.
     *
     * A database on a phone was written by whichever version exported it, and
     * it stays that shape forever: the schema is applied with CREATE TABLE IF
     * NOT EXISTS, which does nothing at all to a table that already exists. So
     * adding `rec` to the schema added it for new databases and for nobody
     * else, and the library stopped loading entirely with `no such column:
     * w.rec` — one missing column takes out the query that lists every work.
     *
     * This must list every column in the works table of app/core/store/schema.js.
     * A test fails if the two ever disagree, because the failure mode here is
     * not a missing feature, it is a blank screen with SQL on it.
     */
    private static final String[][] WORKS_COLUMNS = {
        {"title", "TEXT"}, {"authors", "TEXT"}, {"summary", "TEXT"},
        {"rating", "TEXT"}, {"language", "TEXT"}, {"published", "TEXT"},
        {"updated", "TEXT"}, {"downloaded_at", "TEXT"}, {"complete", "INTEGER"},
        {"words", "INTEGER"}, {"chapter_count", "INTEGER"},
        {"chapters_planned", "INTEGER"}, {"updated_at", "INTEGER"},
        {"skin_css", "TEXT"}, {"skin_hash", "TEXT"}, {"end_notes_html", "TEXT"},
        {"source", "TEXT"}, {"source_file", "TEXT"}, {"fetched_at", "TEXT"},
        {"in_bookmarks", "INTEGER DEFAULT 0"}, {"rec", "INTEGER DEFAULT 0"},
        {"in_history", "INTEGER DEFAULT 0"}, {"bookmarked_at", "TEXT"},
        {"last_visited", "TEXT"}, {"visits", "INTEGER"}, {"visits_synced_at", "TEXT"},
        {"kudos_given", "INTEGER DEFAULT 0"},
        {"kudos", "INTEGER"}, {"bookmark_count", "INTEGER"}, {"hits", "INTEGER"},
        {"has_text", "INTEGER DEFAULT 0"},
        /* Every author of this work is blocked. Worked out where the authors
           JSON can be parsed and written down, because "all of them are
           blocked" over a JSON array needs JSON1 and this app cannot count on
           an Android having it — the same reason the index is FTS4. */
        {"hidden", "INTEGER DEFAULT 0"},
    };

    /*
     * Where the reader was, and how the app knows.
     *
     * A `reading` row is not proof anybody read anything: an import from
     * Archive Reader writes one for every work marked for later, chapter 1,
     * offset 0. opened_at is the column only this app writes, and it is what
     * tells those apart — without it "Continue reading" had to guess, which it
     * did by asking for chapter 2 or later, so a work you were partway through
     * the first chapter of never appeared at all.
     *
     * Every column the reading table declares, not just that one. What is
     * being read now is one shared predicate (STATES in core/query.js) and it
     * asks for offset as well; a library made before that column existed
     * answered "no such column: r.offset", which is the library screen gone.
     */
    /**
     * Everything a work owns, in the order it has to be let go of.
     *
     * Mirrors WORK_OWNS in app/core/store/delete.js, which the dev server
     * uses and a test holds this to. A work is not one row: it is a row, its
     * tags, its chapters, two search indexes, the pictures fetched for it,
     * the copies kept of chapters an author revised, the skin it was
     * published with, and where the reader had got to in it. Leaving any of
     * those behind is a library that grows every time somebody tidies it.
     */
    private static final String[] WORK_OWNS = {
        "chapters", "work_fts", "tags", "images",
        "chapter_versions", "skin_versions", "folio_records", "reading_visits", "reading", "works",
    };

    private static final String[][] READING_COLUMNS = {
        {"chapter", "INTEGER"},
        {"offset", "REAL"},
        {"chapters_read", "INTEGER"},
        {"completed_before", "INTEGER DEFAULT 0"},
        {"chapter_count", "INTEGER"},
        {"marked_later", "INTEGER DEFAULT 0"},
        {"imported_from", "TEXT"},
        {"updated_at", "TEXT"},
        {"opened_at", "TEXT"},
    };

    /**
     * Bring an older database up to the shape the app queries.
     *
     * Adding a column is the only migration attempted, and it is the only one
     * needed so far: SQLite writes it into the table definition without
     * touching a row, so it is quick even on a large library and safe to run
     * on every open. Anything that ever needs more than this should be a
     * versioned migration rather than an addition here.
     */
    private void migrate(SQLiteDatabase db) {
        migrateTable(db, "works", WORKS_COLUMNS);
        migrateTable(db, "reading", READING_COLUMNS);
        db.execSQL("CREATE TABLE IF NOT EXISTS reading_visits (id TEXT PRIMARY KEY, work_id TEXT NOT NULL, started_at TEXT NOT NULL)");
        db.execSQL("CREATE INDEX IF NOT EXISTS visits_by_work ON reading_visits(work_id)");
        try {
            db.execSQL("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
        } catch (Exception ignored) { }
        /* Works removed on purpose. Without it every listing puts them back. */
        try {
            db.execSQL("CREATE TABLE IF NOT EXISTS deleted ("
                     + "work_id TEXT PRIMARY KEY, title TEXT, at TEXT)");
        } catch (Exception ignored) { }
        /* Authors whose work is not wanted. */
        try {
            db.execSQL("CREATE TABLE IF NOT EXISTS blocked (name TEXT PRIMARY KEY, at TEXT)");
        } catch (Exception ignored) { }
        /* Whose bookmark list a work is in. in_bookmarks only ever meant
           yours, and a walk of somebody else's list threw the answer away. */
        try {
            db.execSQL("CREATE TABLE IF NOT EXISTS bookmarked_by ("
                     + "person TEXT NOT NULL, work_id TEXT NOT NULL, at TEXT, "
                     + "PRIMARY KEY (person, work_id))");
            db.execSQL("CREATE INDEX IF NOT EXISTS bookmarked_by_work "
                     + "ON bookmarked_by(work_id)");
        } catch (Exception ignored) { }
        try {
            db.beginTransaction();
            try {
                for (String sql : readAsset("web/folio.sql").split(";"))
                    if (!sql.trim().isEmpty()) db.execSQL(sql);
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        } catch (IOException e) { throw new IllegalStateException(e); }
        repairCompleteness(db);
        try {
            // The same repair used for imports and tested against old libraries.
            db.execSQL(readAsset("web/availability.sql"));
        } catch (IOException e) {
            throw new IllegalStateException("Missing availability repair", e);
        }
    }

    /**
     * Works that were called unfinished because the archive had nothing to say.
     *
     * A Completed date is only printed where there is one — where the work was
     * updated after it was posted. A one-shot posted finished has only a
     * Published date, so reading completeness from that word alone marked every
     * single-chapter work in the library as in progress. That was 1,569 of
     * mine, a third of them.
     *
     * Chapters: n/n is the archive's own statement that a work is done, and it
     * is already stored. Nothing needs fetching again to put this right, and a
     * row that already says it is finished is left alone.
     */
    private void repairCompleteness(SQLiteDatabase db) {
        try {
            db.execSQL("UPDATE works SET complete = 1 "
                     + "WHERE COALESCE(complete, 0) = 0 "
                     + "  AND chapters_planned IS NOT NULL "
                     + "  AND chapter_count IS NOT NULL "
                     + "  AND chapter_count >= chapters_planned");
        } catch (Exception e) {
            // an older database without these columns is simply left as it is
        }
    }

    private void migrateTable(SQLiteDatabase db, String table, String[][] columns) {
        java.util.Set<String> have = new java.util.HashSet<>();
        android.database.Cursor c = null;
        try {
            c = db.rawQuery("PRAGMA table_info(" + table + ")", null);
            int name = c.getColumnIndex("name");
            while (c.moveToNext()) have.add(c.getString(name));
        } catch (Exception e) {
            return;                              // not our shape; leave it alone
        } finally {
            if (c != null) c.close();
        }
        if (have.isEmpty()) return;              // no such table: an import will make one

        for (String[] col : columns) {
            if (have.contains(col[0])) continue;
            try {
                /* Quoted, because one of these columns is called offset and
                   that is a keyword everywhere else in a SELECT. */
                db.execSQL("ALTER TABLE " + table + " ADD COLUMN \"" + col[0] + "\" " + col[1]);
            } catch (Exception e) {
                // a column that cannot be added must not stop the ones that can
            }
        }
    }

    /**
     * Can this device search at all?
     *
     * The index is FTS4, which Android has shipped for years — this probe used
     * to test for FTS5 and kept reporting search as unavailable long after the
     * index had moved. Ask about the thing actually being used.
     */
    private boolean hasSearch() {
        if (db == null) return false;
        try {
            db.execSQL("CREATE VIRTUAL TABLE IF NOT EXISTS temp.fts_probe USING fts4(x)");
            db.execSQL("DROP TABLE IF EXISTS temp.fts_probe");
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /* ------------------------------------------------------------- signing in */

    private static final String LOGIN_URL = "https://archiveofourown.org/users/login";

    /**
     * Sign in on the archive's own page.
     *
     * A second WebView is opened on the real login form over HTTPS. It is
     * given no JavascriptInterface and no way to talk to this app: the reader
     * types their password into the archive, and nothing here can see it. What
     * we keep afterwards is the session cookie the archive sets, which expires
     * on its own and dies when they sign out.
     *
     * The app's own page is never navigated away from, so the bridge it uses
     * stays available and stays refused to everything else.
     */
    private void openSignIn() {
        if (archiveHttp.signingOut()) { signInAfterClear = true; return; }
        if (signInView != null || activity.get() == null) return;

        signInView = new WebView(viewContext);
        WebSettings s = signInView.getSettings();
        s.setUserAgentString(ArchiveHttp.USER_AGENT);
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        signInView.setWebViewClient(new WebViewClient() {
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                if (view == signInView) {
                    root.removeView(signInPanel);
                    signInPanel.removeView(view);
                    signInView = null;
                    signInPanel = null;
                    view.destroy();
                    android.widget.Toast.makeText(FolioRuntime.this, "Sign-in interrupted. Please try again.",
                        android.widget.Toast.LENGTH_LONG).show();
                }
                return true;
            }
            @Override public void onPageFinished(WebView v, String url) {
                // the archive redirects away from /users/login once it accepts
                if (url != null && !url.contains("/users/login") && isSignedIn()) {
                    closeSignIn(true);
                }
            }
        });

        FrameLayout panel = new FrameLayout(viewContext);
        panel.setBackgroundColor(0xFF101010);

        android.widget.Button close = new android.widget.Button(viewContext);
        close.setText("Close");
        close.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { closeSignIn(isSignedIn()); }
        });

        FrameLayout.LayoutParams full = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        full.topMargin = 140;
        panel.addView(signInView, full);
        FrameLayout.LayoutParams top = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        panel.addView(close, top);

        root.addView(panel, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        signInPanel = panel;
        signInView.loadUrl(LOGIN_URL);
    }

    private FrameLayout signInPanel;

    private void closeSignIn(boolean signedIn) {
        if (signInPanel != null) { root.removeView(signInPanel); signInPanel = null; }
        if (signInView != null) { signInView.destroy(); signInView = null; }
        android.webkit.CookieManager.getInstance().flush();
        web.evaluateJavascript("window.__signedIn && window.__signedIn(" + signedIn + ")", null);
    }

    /** The archive's session cookies, as the browser holds them. */
    private String archiveCookies() { return archiveCookies(LOGIN_URL); }

    private String archiveCookies(String url) {
        String cookies = android.webkit.CookieManager.getInstance().getCookie(url);
        return cookies == null ? "" : cookies;
    }

    /** Keep native requests and archive sign-in on the same cookie jar. */
    private void acceptArchiveCookies(String url, java.util.List<String> values) {
        try { ArchiveHttp.checked(url); } catch (IOException invalid) { return; }
        if (values == null || values.isEmpty()) return;
        android.webkit.CookieManager jar = android.webkit.CookieManager.getInstance();
        for (String value : values) jar.setCookie(url, value);
        jar.flush();
    }

    private boolean isSignedIn() {
        if (archiveHttp.signingOut()) return false;
        String c = archiveCookies();
        return c.contains("remember_user_token") || c.contains("user_credentials");
    }

    /* ------------------------------------------------------------- routing */

    private WebResourceResponse route(Uri uri) {
        if (uri == null || !HOST.equals(uri.getHost())) return null;
        String path = uri.getPath() == null ? "/" : uri.getPath();
        try {
            if (path.startsWith("/__net/")) return proxy(uri.getQueryParameter("url"));
            if (path.equals("/__images/next") || path.equals("/__images/retry")) {
                String workId = uri.getQueryParameter("workId");
                int chapter = Math.max(1, Integer.parseInt(uri.getQueryParameter("chapter")));
                String result;
                synchronized (imageLock) {
                    result = path.endsWith("/retry") ? retryImages(workId, chapter, uri.getQueryParameter("broken"))
                        : fetchNextImage(workId, chapter, !"false".equals(uri.getQueryParameter("proxy")));
                }
                Map<String, String> h = headers(); h.put("Cache-Control", "no-store");
                return new WebResourceResponse("application/json", "utf-8", 200, "OK", h,
                    new ByteArrayInputStream(result.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
            }
            if (path.startsWith("/img/")) return image(path.substring(5));
            return asset(path);
        } catch (Exception e) {
            /*
             * 502, not 500: this is the app failing to reach the archive, and
             * the archive answering 500 is a different thing that arrives on
             * the same path. Sharing a status made the two indistinguishable,
             * and the one that is always worth trying again looked like the
             * one that might not be.
             *
             * The page shows the reason to the reader, so it still says what
             * actually happened.
             */
            String reason = e.getClass().getSimpleName() + ": " + e.getMessage();
            return new WebResourceResponse("text/plain", "utf-8", 502, "Unreachable",
                    headers(), new ByteArrayInputStream(reason.getBytes()));
        }
    }

    private WebResourceResponse asset(String path) throws IOException {
        String name = path.equals("/") ? "index.html" : path.substring(1);
        InputStream in;
        try { in = getAssets().open("web/" + name); }
        catch (IOException miss) { in = getAssets().open("web/index.html"); name = "index.html"; }
        Map<String, String> h = headers();
        if (name.endsWith(".html")) h.put("Content-Security-Policy", CONTENT_SECURITY_POLICY);
        return new WebResourceResponse(mimeOf(name), "utf-8", 200, "OK", h, in);
    }

    /** Images live in the archive as blobs, addressed by content hash. */
    private WebResourceResponse image(String sha) {
        if (db == null || !sha.matches("[0-9a-f]{64}")) return notFound();
        try (Cursor c = db.rawQuery(
                "SELECT mime, bytes FROM images WHERE sha256 = ? AND status = 'stored' LIMIT 1",
                new String[]{ sha })) {
            if (!c.moveToFirst()) return notFound();
            String mime = c.isNull(0) ? "application/octet-stream" : c.getString(0);
            byte[] bytes = c.getBlob(1);
            Map<String, String> h = headers();
            // content-addressed, so it can never go stale
            h.put("Cache-Control", "public, max-age=31536000, immutable");
            return new WebResourceResponse(mime, null, 200, "OK", h, new ByteArrayInputStream(bytes));
        } catch (Exception e) {
            return notFound();
        }
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not found",
                headers(), new ByteArrayInputStream(new byte[0]));
    }

    /**
     * AO3 sends no CORS headers, and Google Fonts is the one thing fetched that
     * is not AO3. Only https, only GET, and every redirect hop is re-checked so
     * an allowed host cannot bounce the request somewhere else.
     */
    private WebResourceResponse proxy(String raw) throws IOException {
        // One request per queue attempt. Server errors, especially 429/525,
        // must reach the paced caller rather than trigger an invisible burst.
        return proxyOnce(raw);
    }

    private WebResourceResponse proxyOnce(String raw) throws IOException {
        DownloadDiagnostics.Request diagnostic = DownloadDiagnostics.request();
        try {
            WebResourceResponse response = proxyOnceUntracked(raw);
            diagnostic.headers(response.getStatusCode());
            response.setData(diagnostic.wrap(response.getData()));
            return response;
        } catch (IOException | RuntimeException error) {
            diagnostic.end(2);
            DownloadDiagnostics.failure("request_failed", error);
            throw error;
        }
    }

    private WebResourceResponse proxyOnceUntracked(String raw) throws IOException {
        if (raw == null) throw new IOException("no url");
        if (isArchiveHost(new URL(raw).getHost())) {
            ArchiveHttp.Page page = archiveHttp.get(raw);
            Map<String, String> h = headers();
            h.putAll(page.headers);
            DownloadDiagnostics.event("archive_http_okhttp", "status", page.status);
            return new WebResourceResponse(page.type, "utf-8", page.status,
                page.status >= 400 ? "Error" : "OK", h, new ByteArrayInputStream(page.body));
        }
        /* getQueryParameter has already decoded this. Decoding a second time
           turns a literal + into a space and eats any %xx the URL legitimately
           contains, which is how a perfectly good link becomes an unreachable
           one. */
        URL u = new URL(raw);
        HttpURLConnection c;
        for (int hop = 0; ; hop++) {
            if (!"https".equalsIgnoreCase(u.getProtocol())) throw new IOException("https only");
            if (!allowedHost(u.getHost())) throw new IOException("host not allowed: " + u.getHost());
            if (hop > 5) throw new IOException("too many redirects");
            c = open(u);
            int status = c.getResponseCode();
            if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308) break;
            String next = c.getHeaderField("Location");
            c.disconnect();
            if (next == null) throw new IOException("redirect without a location");
            u = new URL(u, next);
        }
        return respond(c);
    }

    private static final String[] ALLOWED = {
        "archiveofourown.org", "fonts.googleapis.com", "fonts.gstatic.com",
    };

    /**
     * Is this the archive itself, and not merely a name ending in it?
     *
     * endsWith("archiveofourown.org") is true of evilarchiveofourown.org, which
     * is somebody else's domain entirely. Anywhere that decision gates a
     * session cookie, the dot is the whole security boundary.
     */
    private static final String ARCHIVE = "https://archiveofourown.org";

    /**
     * A path on the archive, and nothing else.
     *
     * Anything that could name somewhere else is refused rather than repaired:
     * a scheme, a protocol-relative //host, or a path that does not begin at
     * the root. What survives is concatenated onto a constant host, so the
     * destination of a write is not something any caller can influence.
     */
    private static String safePath(String path) {
        if (path == null || path.isEmpty()) return null;
        if (!path.startsWith("/") || path.startsWith("//")) return null;
        if (path.contains("://") || path.contains("\\")) return null;
        return path;
    }

    /**
     * The host is a separate argument, not part of a string.
     *
     * Concatenating a path onto a host produces one URL string in which the
     * host is no longer distinguishable from the part that came from the page.
     * This constructor takes the protocol and host as their own literals, so
     * the only thing a caller supplies is the file — which is the whole claim
     * being made, expressed in a way that reads as true rather than argued for
     * in a comment.
     */
    private static URL archiveUrl(String path) {
        String p = safePath(path);
        if (p == null) return null;
        try {
            return new URL("https", "archiveofourown.org", p);
        } catch (java.net.MalformedURLException e) {
            return null;
        }
    }

    private static boolean isArchiveHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("archiveofourown.org") || h.endsWith(".archiveofourown.org");
    }

    private static boolean allowedHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        for (String ok : ALLOWED) if (h.equals(ok) || h.endsWith("." + ok)) return true;
        return false;
    }

    /**
     * Open a page in a browser, and never in here.
     *
     * Handing ACTION_VIEW to a chooser and asking it to exclude this app did
     * not work: the chooser came back empty and said no app could perform the
     * action, on a phone with browsers on it. Whatever the chooser was doing,
     * relying on it to do the filtering was the mistake.
     *
     * Browsers are found instead by asking who handles an ordinary web address
     * — an app that has merely registered an archive link does not answer that
     * — and the real link is then handed to one of them explicitly. Nothing is
     * left to a chooser's judgement about what belongs in the list.
     */
    private void toBrowser(URL u) {
        Uri target = Uri.parse(u.toString());
        Intent probe = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"));
        probe.addCategory(Intent.CATEGORY_BROWSABLE);

        java.util.List<Intent> options = new java.util.ArrayList<>();
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (android.content.pm.ResolveInfo r
                : getPackageManager().queryIntentActivities(probe, 0)) {
            if (r.activityInfo == null) continue;
            String pkg = r.activityInfo.packageName;
            if (getPackageName().equals(pkg) || !seen.add(pkg)) continue;
            Intent open = new Intent(Intent.ACTION_VIEW, target);
            open.addCategory(Intent.CATEGORY_BROWSABLE);
            open.setPackage(pkg);
            options.add(open);
        }

        if (options.isEmpty()) {
            toPage("window.__noBrowser && window.__noBrowser()");
            return;
        }

        try {
            if (options.size() == 1) {
                startActivity(options.get(0));
                return;
            }
            /* Several browsers: a chooser built from intents that already name
               their target, rather than one asked to work out the list itself. */
            Intent chooser = Intent.createChooser(options.remove(0), "Open on the archive");
            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS,
                options.toArray(new android.os.Parcelable[0]));
            startActivity(chooser);
        } catch (Exception e) {
            toPage("window.__noBrowser && window.__noBrowser()");
        }
    }

    /** The version stamped into this package at build time. */
    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "unknown";
        }
    }

    /** Whitespace is not a change. Compared the way the other path compares. */
    private static String settled(String html) {
        return html == null ? "" : html.replaceAll("\\s+", " ").trim();
    }

    /** Keep the previous skin before replacing the work, including removal.
     * Compare CSS exactly: whitespace inside strings can be visible content.
     * A failed archive write must abort the enclosing save transaction.
     */
    private void archiveSkin(String workId, String incoming) {
        db.execSQL("INSERT INTO skin_versions (work_id, skin_css, skin_hash, archived_at) "
            + "SELECT work_id, skin_css, skin_hash, ? FROM works "
            + "WHERE work_id = ? AND COALESCE(skin_css, '') <> '' AND skin_css <> ?",
            new Object[]{ nowIso(), workId, incoming });
    }

    /**
     * Copy any chapter about to be replaced into chapter_versions.
     *
     * Only what actually differs: refetching an unchanged work should leave no
     * trace, or every refetch would bury the real changes under copies of
     * chapters nobody touched.
     */
    private int archiveChapters(String workId, org.json.JSONArray incoming) {
        java.util.Map<Integer, String> replacement = new java.util.HashMap<>();
        for (int i = 0; incoming != null && i < incoming.length(); i++) {
            replacement.put(i + 1, settled(incoming.optJSONObject(i) == null
                ? "" : incoming.optJSONObject(i).optString("html")));
        }

        java.util.List<android.content.ContentValues> keep = new java.util.ArrayList<>();
        String now = nowIso();
        try (Cursor c = db.rawQuery(
                "SELECT number, title, html, text, words FROM chapters WHERE work_id = ?",
                new String[]{ workId })) {
            while (c.moveToNext()) {
                int number = c.getInt(0);
                String html = c.getString(2);
                String now_ = replacement.get(number);
                boolean gone = !replacement.containsKey(number);
                if (!gone && settled(html).equals(now_)) continue;   // unchanged

                android.content.ContentValues v = new android.content.ContentValues();
                v.put("work_id", workId);
                v.put("number", number);
                v.put("title", c.getString(1));
                v.put("html", html);
                v.put("text", c.getString(3));
                v.put("words", c.getInt(4));
                v.put("reason", gone ? "removed" : "content");
                v.put("archived_at", now);
                keep.add(v);
            }
        } catch (Exception e) {
            return 0;   // a library without the table is not worth failing over
        }

        int archived = 0;
        for (android.content.ContentValues v : keep) {
            try { db.insert("chapter_versions", null, v); archived++; } catch (Exception ignored) {}
        }
        return archived;
    }

    /**
     * The first picture in this work's chapters that has not been dealt with.
     *
     * Read out of the stored chapter text, which came from the archive. This
     * is what keeps the address out of the page's hands: nothing chooses where
     * a request goes except the work itself.
     */
    private String nextImageFor(String workId, int chapter) {
        java.util.Set<String> seen = new java.util.HashSet<>();
        // New failures cool down for a day. Legacy dead rows get another chance.
        try (Cursor c = db.rawQuery("SELECT url FROM images WHERE work_id = ? AND "
                + "((status = 'stored' AND length(sha256) = 64 AND length(bytes) > 0) OR (status = 'failed' AND julianday(fetched_at) > julianday('now', '-1 day')))",
                new String[]{ workId })) {
            while (c.moveToNext()) seen.add(c.getString(0));
        }
        java.util.regex.Pattern img = java.util.regex.Pattern.compile(
            "<img\\b[^>]*\\bsrc=\"(https?://[^\"]+)\"", java.util.regex.Pattern.CASE_INSENSITIVE);
        try (Cursor c = db.rawQuery("SELECT html FROM chapters WHERE work_id = ? AND number = ?",
                new String[]{ workId, String.valueOf(chapter) })) {
            while (c.moveToNext()) {
                String html = c.getString(0);
                if (html == null) continue;
                java.util.regex.Matcher m = img.matcher(html);
                while (m.find()) {
                    String url = m.group(1).replace("&amp;", "&");
                    if (!seen.contains(url)) return url;
                }
            }
        }
        return null;
    }

    private void discardImagePlaceholders(SQLiteDatabase db) {
        if (db != null) db.delete("images", "sha256 IN (?, ?)",
            new String[]{ ImageFetcher.REGION_IMAGE, ImageFetcher.REMOVED_IMAGE });
    }

    private String retryImages(String workId, int chapter, String broken) throws org.json.JSONException {
        if (db == null) return errorJson("No library open");
        int count = db.delete("images", "work_id = ? AND (status IS NULL OR status != 'stored' OR sha256 IS NULL OR length(sha256) != 64 OR bytes IS NULL OR length(bytes) = 0 OR sha256 IN (?, ?))",
            new String[]{ workId, ImageFetcher.REGION_IMAGE, ImageFetcher.REMOVED_IMAGE });
        // A browser decode/404 failure is evidence too. The stored flag alone
        // cannot prove that the local image loads. Match the displayed hash so
        // a late retry cannot discard a newer copy, and constrain it to sources
        // actually present in this chapter. Packaged EPUB images are preserved.
        org.json.JSONArray failed = new org.json.JSONArray(broken == null ? "[]" : broken);
        java.util.Set<String> sources = new java.util.HashSet<>();
        try (Cursor c = db.rawQuery("SELECT html FROM chapters WHERE work_id = ? AND number = ?",
                new String[]{ workId, String.valueOf(chapter) })) {
            while (c.moveToNext()) {
                String html = c.getString(0);
                if (html == null) continue;
                java.util.regex.Matcher m = java.util.regex.Pattern.compile(
                    "<img\\b[^>]*\\bsrc=\"(https?://[^\"]+)\"", java.util.regex.Pattern.CASE_INSENSITIVE).matcher(html);
                while (m.find()) sources.add(m.group(1).replace("&amp;", "&"));
            }
        }
        for (int i = 0; i < failed.length(); i++) {
            org.json.JSONObject image = failed.optJSONObject(i);
            if (image == null) continue;
            String url = image.optString("url"), sha = image.optString("sha256");
            if (!sources.contains(url) || !sha.matches("[0-9a-f]{64}")) continue;
            count += db.delete("images", "work_id = ? AND url = ? AND sha256 = ?",
                new String[]{ workId, url, sha });
        }
        DownloadDiagnostics.event("image_retry", "reportedBroken", failed.length(), "chapterSources", sources.size(), "reset", count);
        return "{\"reset\":" + count + "}";
    }

    /** Runs on WebView's request thread, so a slow host cannot freeze the reader. */
    private String fetchNextImage(String workId, int chapter, boolean allowProxy) {
        if (db == null) return errorJson("No library open");
        SQLiteDatabase library = db;
        String target = nextImageFor(workId, chapter);
        DownloadDiagnostics.event("image_selection", "found", target != null);
        if (target == null) return "{\"done\":true}";
        try {
            ImageFetcher fetcher = new ImageFetcher(new ImageFetcher.Connections() {
                @Override public HttpURLConnection open(URL url) throws IOException {
                    return (HttpURLConnection) url.openConnection();
                }
            }, imageUserAgent);
            ImageFetcher.Picture picture = fetcher.fetch(target, allowProxy);
            if (db != library || !library.isOpen()) return errorJson("Library changed while loading image");
            String stored = storeImageResult(library, workId, target, picture);
            DownloadDiagnostics.event("image_saved", "saved", stored != null, "bytes", picture.bytes.length, "proxied", picture.proxied);
            if (stored == null) return "{\"done\":true}";
            org.json.JSONObject out = new org.json.JSONObject();
            out.put("url", target); out.put("sha256", stored); out.put("proxied", picture.proxied);
            return out.toString();
        } catch (Exception e) {
            DownloadDiagnostics.failure("image_fetch_failed", e);
            String stored = storeImageResult(library, workId, target, null);
            if (stored != null) return "{\"url\":" + org.json.JSONObject.quote(target)
                + ",\"sha256\":" + org.json.JSONObject.quote(stored) + "}";
            return "{\"url\":" + org.json.JSONObject.quote(target)
                + ",\"error\":" + org.json.JSONObject.quote(String.valueOf(e.getMessage())) + "}";
        }
    }

    /** A late response cannot overwrite an imported copy or recreate a deleted work. */
    private String storeImageResult(SQLiteDatabase library, String workId, String target, ImageFetcher.Picture picture) {
        if (db != library || !library.isOpen()) return null;
        library.beginTransaction();
        try {
            try (Cursor c = library.rawQuery("SELECT 1 FROM works WHERE work_id = ?", new String[]{ workId })) {
                if (!c.moveToFirst()) return null;
            }
            try (Cursor c = library.rawQuery("SELECT sha256 FROM images WHERE work_id = ? AND url = ? "
                    + "AND status = 'stored' AND length(sha256) = 64 AND length(bytes) > 0",
                    new String[]{ workId, target })) {
                if (c.moveToFirst() && !ImageFetcher.placeholder(c.getString(0))) return c.getString(0);
            }
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("work_id", workId); v.put("url", target); v.put("fetched_at", nowIso());
            if (picture == null) v.put("status", "failed");
            else {
                v.put("status", "stored"); v.put("sha256", picture.sha256);
                v.put("mime", picture.mime); v.put("bytes", picture.bytes);
            }
            library.insertWithOnConflict("images", null, v, SQLiteDatabase.CONFLICT_REPLACE);
            library.setTransactionSuccessful();
            return picture == null ? null : picture.sha256;
        } finally { library.endTransaction(); }
    }

    private static String sha256Hex(byte[] bytes) throws Exception {
        java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
        StringBuilder hex = new StringBuilder();
        for (byte b : md.digest(bytes)) hex.append(String.format("%02x", b));
        return hex.toString();
    }

    private static String errorJson(String message) {
        return "{\"error\":" + org.json.JSONObject.quote(String.valueOf(message)) + "}";
    }

    /**
     * One form submission, following the archive's redirect far enough to know
     * whether it worked.
     *
     * Rails answers a successful form with a 302 to the thing it created and a
     * failed one with a 200 that redisplays the form with errors, so the status
     * alone says almost nothing. Both the code and the landing page are handed
     * back for the page to judge.
     */
    private String postOnce(URL u, String body, String referer) throws IOException {
        ArchiveHttp.Page page = archiveHttp.post(u.toString(), body, referer);
        int status = page.status;
        String location = page.location;
        String text = page.text();

        /* A redirect is the usual answer to a form that worked, and where it
           points is often the only confirmation there is. It is followed once,
           with a GET, so the page can see what was made. */
        if ((status == 302 || status == 303 || status == 301) && location != null) {
            try {
                /* Where a redirect points is chosen by the response, not by
                   us. It is resolved, checked, and then rebuilt from its path
                   onto the constant host — so even a redirect cannot move a
                   signed-in request to another server. */
                URL resolved = new URL(u, location);
                if (!isArchiveHost(resolved.getHost())) throw new IOException("redirected off the archive");
                URL next = archiveUrl(resolved.getFile());
                if (next == null) throw new IOException("redirected somewhere unusable");
                ArchiveHttp.Page follow = archiveHttp.get(next.toString());
                status = follow.status;
                text = follow.text();
            } catch (Exception ignored) {
                // the write may well have succeeded; the page judges on location
            }
        }

        org.json.JSONObject res = new org.json.JSONObject();
        try {
            res.put("status", status);
            res.put("location", location == null ? org.json.JSONObject.NULL : location);
            res.put("body", text);
        } catch (org.json.JSONException e) {
            return errorJson("could not describe the response");
        }
        return res.toString();
    }

    /** Non-archive resources (fonts) retain the platform HTTP adapter. */
    private HttpURLConnection open(URL u) throws IOException {
        HttpURLConnection c = (HttpURLConnection) u.openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(20000);
        c.setReadTimeout(30000);
        c.setRequestProperty("User-Agent", imageUserAgent);
        return c;
    }

    private WebResourceResponse respond(HttpURLConnection c) throws IOException {
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in == null) in = new ByteArrayInputStream(new byte[0]);
        String type = c.getContentType();
        if (type == null) type = "application/octet-stream";
        Map<String, String> responseHeaders = headers();
        // Only response metadata needed by the request policy crosses the bridge.
        // In particular, never expose Set-Cookie to the application page.
        for (String name : new String[]{"Retry-After", "CF-Mitigated"}) {
            String value = c.getHeaderField(name);
            if (value != null) responseHeaders.put(name, value);
        }
        return new WebResourceResponse(type.split(";")[0].trim(), "utf-8", code,
                code >= 400 ? "Error" : "OK", responseHeaders, in);
    }

    private Map<String, String> headers() {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", ORIGIN);
        return h;
    }

    private static String mimeOf(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".woff2")) return "font/woff2";
        return "text/plain";
    }

    /* -------------------------------------------------------------- bridge */

    private volatile boolean pageTrusted = true;

    public class Bridge {
        @JavascriptInterface
        public String sharedPosts() {
            mustBeOurPage();
            java.util.Map<String, ?> posts = ShareActivity.inbox(FolioRuntime.this).getAll();
            java.util.List<String> ids = new java.util.ArrayList<>(posts.keySet());
            java.util.Collections.sort(ids, new java.util.Comparator<String>() {
                @Override public int compare(String a, String b) {
                    return Long.compare((Long) posts.get(a), (Long) posts.get(b));
                }
            });
            return new org.json.JSONArray(ids).toString();
        }

        @JavascriptInterface
        public void postQueued(String id) {
            mustBeOurPage();
            ShareActivity.inbox(FolioRuntime.this).edit().remove(id).apply();
        }

        @JavascriptInterface
        public String takeDownloadCommand() {
            mustBeOurPage();
            String command = pendingCommand.getAndSet(null);
            return command == null ? "" : command;
        }

        @JavascriptInterface
        public int startPostRequest(final String key) {
            mustBeOurPage();
            return archiveRequests.start(new java.util.concurrent.Callable<String>() {
                @Override public String call() {
                    try {
                        ArchiveHttp.Page page = archiveHttp.postLink(key);
                        String body = page.location != null && key.startsWith("short:") ? page.location : page.text();
                        return new org.json.JSONObject().put("status", page.status).put("body", body).toString();
                    } catch (Exception error) {
                        return "{\"status\":502,\"body\":\"\"}";
                    }
                }
            });
        }

        /** Public recovery has no access to the archive cookie adapter. */
        @JavascriptInterface
        public int startRecoveryRequest(final String raw) {
            mustBeOurPage();
            try { ArchiveHttp.checkedRecovery(raw); }
            catch (IOException error) { throw new IllegalArgumentException("Not a recovery URL"); }
            return archiveRequests.start(new java.util.concurrent.Callable<String>() {
                @Override public String call() {
                    try {
                        ArchiveHttp.Page page = archiveHttp.getRecovery(raw);
                        return new org.json.JSONObject().put("status", page.status)
                            .put("headers", new org.json.JSONObject(page.headers)).put("body", page.text()).toString();
                    } catch (Exception error) {
                        DownloadDiagnostics.failure("recovery_request_failed", error);
                        return "{\"status\":502,\"body\":\"Recovery site could not be reached\"}";
                    }
                }
            });
        }

        /** Enqueue a read on Android, without waiting for WebView to dispatch fetch(). */
        @JavascriptInterface
        public int startArchiveRequest(final String raw) {
            mustBeOurPage();
            final URL url;
            try {
                url = new URL(raw);
                if (!"https".equalsIgnoreCase(url.getProtocol()) || !isArchiveHost(url.getHost())
                        || url.getUserInfo() != null || (url.getPort() != -1 && url.getPort() != 443))
                    throw new IllegalArgumentException("Not an archive URL");
            } catch (Exception error) { throw new IllegalArgumentException("Not an archive URL"); }
            int id = archiveRequests.start(new java.util.concurrent.Callable<String>() {
                @Override public String call() {
                    try {
                        WebResourceResponse response = proxy(url.toString());
                        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                        try (InputStream in = response.getData()) {
                            byte[] buffer = new byte[16384];
                            int n;
                            while ((n = in.read(buffer)) != -1) {
                                // Bound a malformed/never-ending response, including decompressed bytes.
                                if (bytes.size() + n > 64 * 1024 * 1024) throw new IOException("Archive response is too large");
                                bytes.write(buffer, 0, n);
                            }
                        }
                        DownloadDiagnostics.event("native_archive_response_ready", "status", response.getStatusCode(), "bytes", bytes.size());
                        return new org.json.JSONObject().put("status", response.getStatusCode())
                            .put("headers", new org.json.JSONObject(response.getResponseHeaders()))
                            .put("body", bytes.toString("UTF-8")).toString();
                    } catch (Exception error) {
                        DownloadDiagnostics.failure("native_archive_failed", error);
                        return "{\"status\":502,\"body\":\"The app could not reach the archive\"}";
                    }
                }
            });
            DownloadDiagnostics.event("native_archive_enqueued", "transportRequest", id);
            return id;
        }

        @JavascriptInterface
        public String takeArchiveResponse(int id) {
            mustBeOurPage();
            String result = archiveRequests.take(id);
            if (!result.isEmpty()) DownloadDiagnostics.event("native_archive_delivered", "transportRequest", id);
            return result;
        }

        @JavascriptInterface
        public void libraryPainted() {
            mustBeOurPage();
            ui.post(new Runnable() { @Override public void run() { if (bridge == Bridge.this && waitingForPage) hideProgress(); }});
        }

        /** Sent only after saved queues are restored, including on a service-only start. */
        @JavascriptInterface
        public void downloadsReady(boolean pending) {
            mustBeOurPage();
            DownloadDiagnostics.event("js_ready", "pending", pending);
            runOnUiThread(new Runnable() { @Override public void run() {
                if (bridge != Bridge.this) return;
                ready = true;
                // A share may arrive between JS restoring its queue and this
                // callback running. Keep the service alive for that handoff.
                boolean incoming = hasSharedPosts();
                deliverCommand();
                DownloadService.workerReady(pending || incoming);
            }});
        }

        private void mustBeOurPage() {
            if (!pageTrusted || this != bridge) throw new SecurityException("not available to this page");
        }

        /** Is there an archive to read, and can it do full-text search? */
        @JavascriptInterface
        public String status() {
            mustBeOurPage();
            StringBuilder b = new StringBuilder("{");
            b.append("\"hasDatabase\":").append(db != null);
            b.append(",\"nativeArchiveRequests\":true");
            b.append(",\"search\":").append(hasSearch());
            b.append(",\"signedIn\":").append(isSignedIn());
            b.append(",\"path\":").append(quote(databaseFile().getPath()));
            /* What this APK actually is, rather than what some constant in the
               page last remembered. The page displayed v0.15.0 while running
               v0.19.0, because the number was written down in a third place
               and only sometimes updated. */
            b.append(",\"version\":").append(quote(versionName()));
            b.append("}");
            return b.toString();
        }

        /**
         * Run a read-only query and return rows as JSON.
         *
         * Writes are refused outright. The page composes SQL, but it is the
         * app's own page and its statements are parameterised; refusing
         * anything that is not a SELECT keeps a future bug in the page from
         * being able to damage the archive.
         */
        @JavascriptInterface
        public String query(String sql, String argsJson) {
            mustBeOurPage();
            if (db == null) return "{\"error\":\"no database\"}";
            String trimmed = sql == null ? "" : sql.trim();

            /*
             * The page composes its own queries, so this is the boundary that
             * decides what it may ask for. Reading only is the point; these
             * checks make "reading only" hard to talk your way around.
             *
             * A statement separator would allow a second statement to ride
             * along behind the SELECT, and a comment marker can hide the rest
             * of a line from a reader while SQLite still executes it. Neither
             * appears in any query this app makes.
             */
            if (!trimmed.regionMatches(true, 0, "SELECT", 0, 6)
                    && !trimmed.regionMatches(true, 0, "WITH", 0, 4)) {
                return "{\"error\":\"read-only\"}";
            }
            if (trimmed.length() > 8000) return "{\"error\":\"query too long\"}";
            if (trimmed.indexOf(';') >= 0) return "{\"error\":\"one statement only\"}";
            if (trimmed.contains("--") || trimmed.contains("/*")) {
                return "{\"error\":\"comments are not allowed in a query\"}";
            }
            if (PRAGMA_OR_ATTACH.matcher(trimmed).find()) {
                return "{\"error\":\"not a read of this archive\"}";
            }
            String[] args = parseArgs(argsJson);
            StringBuilder out = new StringBuilder("{\"rows\":[");
            try (Cursor c = db.rawQuery(trimmed, args)) {
                int n = 0;
                while (c.moveToNext() && n < MAX_ROWS) {
                    if (n++ > 0) out.append(',');
                    out.append('{');
                    for (int i = 0; i < c.getColumnCount(); i++) {
                        if (i > 0) out.append(',');
                        out.append(quote(c.getColumnName(i))).append(':');
                        switch (c.getType(i)) {
                            case Cursor.FIELD_TYPE_NULL: out.append("null"); break;
                            case Cursor.FIELD_TYPE_INTEGER: out.append(c.getLong(i)); break;
                            case Cursor.FIELD_TYPE_FLOAT: out.append(c.getDouble(i)); break;
                            case Cursor.FIELD_TYPE_BLOB:
                                // matchinfo() is a blob of 32-bit counters and the
                                // page needs the bytes to rank results; base64 is
                                // the only shape that survives JSON intact
                                out.append('"')
                                   .append(android.util.Base64.encodeToString(
                                       c.getBlob(i), android.util.Base64.NO_WRAP))
                                   .append('"');
                                break;
                            default: out.append(quote(c.getString(i)));
                        }
                    }
                    out.append('}');
                }
                out.append("],\"truncated\":").append(n >= MAX_ROWS).append('}');
                return out.toString();
            } catch (Exception e) {
                return "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        /*
         * The same query, without the page waiting on it.
         *
         * query() returns when SQLite does, and the page can do nothing until
         * then. This takes the question, runs it on a thread of its own, and
         * tells the page when the answer can be collected. The answer is held
         * here and fetched by takeQuery rather than written into a script: a
         * chapter is megabytes, and quoting megabytes into JavaScript source
         * on the UI thread would give back the pause this exists to remove.
         *
         * It goes through query() itself, so every check on what may be asked
         * applies exactly as it does there.
         */
        private final java.util.concurrent.ExecutorService queryThread =
            java.util.concurrent.Executors.newSingleThreadExecutor();
        private final java.util.concurrent.ConcurrentHashMap<String, String> queryAnswers =
            new java.util.concurrent.ConcurrentHashMap<>();
        private final java.util.regex.Pattern QUERY_ID = java.util.regex.Pattern.compile("q[0-9]{1,12}");

        @JavascriptInterface
        public void queryAsync(final String id, final String sql, final String argsJson) {
            mustBeOurPage();
            if (id == null || !QUERY_ID.matcher(id).matches()) return;
            queryThread.execute(new Runnable() { @Override public void run() {
                String answer;
                try { answer = query(sql, argsJson); }
                catch (Throwable e) { answer = "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}"; }
                // Answers nobody came for are not kept: the page asks again the other way.
                if (queryAnswers.size() > 64) queryAnswers.clear();
                queryAnswers.put(id, answer);
                runOnUiThread(new Runnable() { @Override public void run() {
                    // Home reads start before downloadsReady. Do not lose early answers
                    // and force a six-second timeout followed by a synchronous retry.
                    if (pageTrusted && bridge == Bridge.this) toPage("window.__queryDone && window.__queryDone(\"" + id + "\")");
                }});
            }});
        }

        @JavascriptInterface
        public String takeQuery(String id) {
            mustBeOurPage();
            String answer = id == null ? null : queryAnswers.remove(id);
            return answer == null ? "{\"error\":\"no such query\"}" : answer;
        }

        /**
         * Hold the screen awake while a chapter is open.
         *
         * Nothing is more obviously not-an-app than the display timing out
         * mid-page because the reader has not touched it for a minute.
         */
        /**
         * A tick at the moment something commits.
         *
         * performHapticFeedback rather than the vibrator: it goes through the
         * system's own haptic setting, so someone who has turned haptics off
         * on their phone gets nothing without the app having to ask, and it
         * uses whatever the device's actuator does well rather than a
         * duration we guessed at.
         *
         * Haptics reinforce a commitment that is already visible. They are not
         * the feedback — a buzz over a screen that did not move still feels
         * wrong.
         */
        @JavascriptInterface
        public void haptic(final String kind) {
            mustBeOurPage();
            if (web == null) return;
            runOnUiThread(new Runnable() { @Override public void run() {
                int effect = android.view.HapticFeedbackConstants.CONTEXT_CLICK;
                if ("commit".equals(kind)) {
                    effect = Build.VERSION.SDK_INT >= 30
                        ? android.view.HapticFeedbackConstants.CONFIRM
                        : android.view.HapticFeedbackConstants.KEYBOARD_TAP;
                } else if ("reject".equals(kind)) {
                    effect = Build.VERSION.SDK_INT >= 30
                        ? android.view.HapticFeedbackConstants.REJECT
                        : android.view.HapticFeedbackConstants.LONG_PRESS;
                }
                try { web.performHapticFeedback(effect); } catch (Exception ignored) {}
            }});
        }

        /**
         * Send a form to the archive.
         *
         * Leaving kudos, bookmarking and commenting are writes, and a write
         * cannot go through /__net/ at all: shouldInterceptRequest is never
         * given a request body, so the proxy the rest of the app uses can only
         * ever perform a GET. This is the narrowest thing that does the job —
         * one host, one method, a body the page has already built from a form
         * the archive itself served.
         *
         * The session cookie goes with it, which is the entire point: these
         * act as the signed-in reader. Nothing else may call it, and nothing
         * but the archive may receive it.
         */
        @JavascriptInterface
        public String archivePost(String path, String body, String refererPath) {
            mustBeOurPage();
            try {
                /* The page supplies a path, never a URL. There is deliberately
                   no way for it to name a host: the host is a constant here, so
                   no value crossing the bridge can decide where a signed-in
                   write is sent. Checking a caller-supplied URL and hoping the
                   check is airtight is the weaker arrangement, and it is the
                   one CodeQL objected to. */
                URL u = archiveUrl(path);
                if (u == null) return errorJson("that is not a path on the archive");
                String referer = ARCHIVE + (refererPath == null ? "/" : safePath(refererPath));
                return postOnce(u, body == null ? "" : body, referer);
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /**
         * Record something the reader did on the archive.
         *
         * Narrow on purpose. The read bridge refuses anything that is not a
         * SELECT, and this is the write counterpart: a fixed set of columns, a
         * value coerced to 0 or 1, and the work id bound rather than pasted.
         * There is no general-purpose write here and there should not be.
         */
        @JavascriptInterface
        public String markWork(String workId, String field, boolean on) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            if (!"in_bookmarks".equals(field) && !"rec".equals(field)
                    && !"kudos_given".equals(field)) {
                return errorJson("that is not a field this can set");
            }
            try {
                android.content.ContentValues v = new android.content.ContentValues();
                v.put(field, on ? 1 : 0);
                int rows = db.update("works", v, "work_id = ?", new String[]{ workId });
                return "{\"updated\":" + rows + "}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /**
         * Open a page on the archive in a real browser.
         *
         * The app now claims archive links, so an ordinary ACTION_VIEW would
         * be offered straight back to this app — the reader would tap "open on
         * the archive" and arrive exactly where they already were. The chooser
         * is told to exclude us, so what opens is a browser.
         *
         * The host is a constant here for the same reason it is on the write
         * path: nothing crossing the bridge decides where the reader is sent.
         */
        @JavascriptInterface
        public void openInBrowser(String path) {
            mustBeOurPage();
            final URL u = archiveUrl(path);
            if (u == null) return;
            runOnUiThread(new Runnable() { @Override public void run() { toBrowser(u); } });
        }


        /**
         * Store a work the page has just fetched and parsed.
         *
         * The read bridge refuses anything that is not a SELECT, deliberately —
         * the page composing arbitrary SQL against a 600MB archive is a
         * capability worth not having. So writing is not opened up; instead the
         * page hands over a described work and this method writes it, in one
         * transaction, through statements it controls.
         *
         * The search index is updated for this work alone. Rebuilding it means
         * reindexing forty million words, which is not something to do because
         * somebody pasted a link.
         */
        /**
         * Hold the screen on while a chapter is open.
         *
         * Deleted once by an edit that replaced the span of code it sat in —
         * the same way markWork was — and unnoticed because the test that
         * catches this only read api.js, while this one is called from app.js.
         */
        @JavascriptInterface
        public void keepAwake(final boolean on) {
            mustBeOurPage();
            runOnUiThread(new Runnable() { @Override public void run() {
                if (web == null) return;
                web.setKeepScreenOn(on);
            }});
        }

        /**
         * Record works a listing described, without their text.
         *
         * Cannot damage anything by construction: a work already held is left
         * exactly as it is, because a blurb knows less than the work page a
         * held copy came from. New rows and unrevealed placeholders without chapters are written,
         * with has_text at 0. Refreshing a placeholder lets a newly revealed
         * work become visible on the next listing sync.
         */
        @JavascriptInterface
        public String saveStubs(String json) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            int added = 0;
            try {
                org.json.JSONArray works = new org.json.JSONArray(json);
                db.beginTransaction();
                try {
                    for (int i = 0; i < works.length(); i++) {
                        org.json.JSONObject b = works.getJSONObject(i);
                        String id = b.optString("workId", "");
                        if (id.isEmpty()) continue;
                        /* A listing describes it; that is not a reason to put
                           back something taken out on purpose. */
                        if (wasDeleted(id)) continue;

                        android.content.ContentValues v = new android.content.ContentValues();
                        v.put("work_id", id);
                        v.put("title", b.isNull("title") ? null : b.optString("title", null));
                        v.put("authors", b.optString("authors", "[]"));
                        v.put("summary", b.isNull("summary") ? null : b.optString("summary", null));
                        v.put("rating", b.isNull("rating") ? null : b.optString("rating", null));
                        v.put("language", b.isNull("language") ? null : b.optString("language", null));
                        v.put("complete", b.optBoolean("complete") ? 1 : 0);
                        v.put("words", b.optInt("words"));
                        v.put("chapter_count", b.optInt("chapters"));
                        /* How many the author says there will be. Without it a
                           finished one-chapter work reads "1/?", which says
                           the archive does not know — when the listing had
                           just told us. */
                        if (b.isNull("chaptersPlanned")) v.putNull("chapters_planned");
                        else v.put("chapters_planned", b.optInt("chaptersPlanned"));
                        v.put("kudos", b.optInt("kudos"));
                        v.put("bookmark_count", b.optInt("bookmarkCount"));
                        v.put("hits", b.optInt("hits"));
                        v.put("source", "listing");
                        v.put("has_text", 0);

                        long row = db.insertWithOnConflict("works", null, v,
                                SQLiteDatabase.CONFLICT_IGNORE);
                        if (row == -1) {
                            // Only replace an unrevealed placeholder. Real saved chapters,
                            // progress, bookmarks and versions remain untouched.
                            String refreshUnrevealed = "work_id = ? AND work_id IN (SELECT w.work_id FROM works w WHERE ((instr(lower(COALESCE(w.summary, '')), 'this is part of an ongoing challenge and will be revealed soon') > 0 OR (lower(trim(COALESCE(w.title, ''))) = 'mystery work' AND COALESCE(w.words, 0) = 0) OR (lower(trim(COALESCE(w.title, ''))) IN ('', '(untitled)') AND trim(COALESCE(w.summary, '')) = '' AND COALESCE(w.words, 0) = 0 AND lower(replace(replace(replace(replace(COALESCE(w.authors, '[]'), ' ', ''), char(9), ''), char(10), ''), char(13), '')) IN ('', '[]', '[\"\"]', '[\"anonymous\"]', 'null'))) AND NOT EXISTS (SELECT 1 FROM chapters c WHERE c.work_id = w.work_id)))";
                            if (db.update("works", v, refreshUnrevealed, new String[]{ id }) == 0) continue;
                            db.delete("tags", "work_id = ?", new String[]{ id });
                        } else added++;

                        org.json.JSONObject tags = b.optJSONObject("tags");
                        java.util.Iterator<String> kinds = tags == null ? null : tags.keys();
                        while (kinds != null && kinds.hasNext()) {
                            String kind = kinds.next();
                            org.json.JSONArray names = tags.optJSONArray(kind);
                            for (int t = 0; names != null && t < names.length(); t++) {
                                android.content.ContentValues tag = new android.content.ContentValues();
                                tag.put("work_id", id);
                                tag.put("kind", kind);
                                tag.put("name", names.getString(t));
                                db.insertWithOnConflict("tags", null, tag, SQLiteDatabase.CONFLICT_IGNORE);
                            }
                        }
                    }
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
            return "{\"added\":" + added + "}";
        }

        /**
         * Has this work been deleted on purpose?
         *
         * Asked wherever a work could come back in unasked. The tombstone is
         * the whole of what makes a deletion stick: the rows are easy to
         * remove and every listing the app reads would put them straight
         * back — a bookmark sync, an author walk, the backlog of things
         * described but not held.
         */
        private boolean wasDeleted(String workId) {
            if (db == null) return false;
            android.database.Cursor c = null;
            try {
                c = db.rawQuery("SELECT 1 FROM deleted WHERE work_id = ?", new String[]{ workId });
                return c.moveToFirst();
            } catch (Exception e) {
                /* No such table on a library from before this existed: nothing
                   has been deleted, so nothing is refused. */
                return false;
            } finally {
                if (c != null) c.close();
            }
        }

        /**
         * Remove a work, and everything it owns, and remember that it went.
         *
         * The index goes first and by hand: chapter_fts is external-content
         * FTS4 keyed on the chapter's rowid, so deleting the chapters first
         * leaves index rows pointing at chapters that are not there — and a
         * search then finds a work it cannot open. The refetch path has
         * always done this dance; this does it too, and then the rest in one
         * transaction, so a half-deleted work is not a state this can end in.
         */
        @JavascriptInterface
        public String deleteWork(String workId) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                db.beginTransaction();
                try {
                    removeWork(workId);
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /**
         * A whole author's worth, in one transaction rather than hundreds.
         *
         * Getting rid of somebody prolific is five hundred works, and five
         * hundred separate transactions is five hundred chances to be
         * interrupted halfway with the library in a state nobody asked for.
         */
        @JavascriptInterface
        public String deleteWorks(String jsonIds) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                org.json.JSONArray ids = new org.json.JSONArray(jsonIds);
                int gone = 0;
                db.beginTransaction();
                try {
                    for (int i = 0; i < ids.length(); i++) {
                        String id = ids.optString(i, "");
                        if (id.isEmpty()) continue;
                        removeWork(id);
                        gone++;
                    }
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                return "{\"ok\":true,\"deleted\":" + gone + "}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /** One work and everything it owns. The caller owns the transaction. */
        private void removeWork(String workId) {
            String title = null;
            android.database.Cursor c = null;
            try {
                c = db.rawQuery("SELECT title FROM works WHERE work_id = ?",
                                new String[]{ workId });
                if (c.moveToFirst()) title = c.getString(0);
            } catch (Exception ignored) {
            } finally {
                if (c != null) c.close();
            }

            android.database.Cursor rows = null;
            try {
                rows = db.rawQuery("SELECT id FROM chapters WHERE work_id = ?",
                                   new String[]{ workId });
                while (rows.moveToNext()) {
                    db.delete("chapter_fts", "rowid = ?",
                              new String[]{ String.valueOf(rows.getLong(0)) });
                }
            } catch (Exception ignored) {
            } finally {
                if (rows != null) rows.close();
            }

            for (String table : WORK_OWNS) {
                try {
                    db.delete(table, "work_id = ?", new String[]{ workId });
                } catch (Exception ignored) {
                    /* A table an older library does not have. The rest still
                       go: a work half removed is better than a work not
                       removed and reported as gone. */
                }
            }

            db.execSQL(
                "INSERT OR REPLACE INTO deleted (work_id, title, at) "
              + "VALUES (?,?,datetime('now'))",
                new Object[]{ workId, title });
        }

        /**
         * Let a deleted work be fetched again.
         *
         * The work itself is gone; this only drops the refusal, so the next
         * walk that names it, or a link opened by hand, may bring it back.
         */
        @JavascriptInterface
        public String allowAgain(String workId) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                db.delete("deleted", "work_id = ?", new String[]{ workId });
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /**
         * Everyone currently blocked.
         *
         * Small by nature — a handful of names — so it is read whole rather
         * than asked about one work at a time.
         */
        private java.util.Set<String> blockedNames() {
            java.util.Set<String> names = new java.util.HashSet<>();
            if (db == null) return names;
            android.database.Cursor c = null;
            try {
                c = db.rawQuery("SELECT name FROM blocked", null);
                while (c.moveToNext()) names.add(c.getString(0));
            } catch (Exception ignored) {
                /* No such table on a library from before this existed: nobody
                   is blocked, so nothing is hidden. */
            } finally {
                if (c != null) c.close();
            }
            return names;
        }

        /**
         * Is this work solely the work of blocked people?
         *
         * Mirrors isHidden in app/core/store/blocked.js, which the dev server
         * uses and a test holds this to. Every author blocked, not any: a work
         * has more than one author more often than people expect, and blocking
         * somebody should not cost a reader a work they like that the blocked
         * person happened to write half of.
         *
         * A work whose authors cannot be read is never hidden. Hiding on the
         * strength of a field that failed to parse is how a library loses
         * things quietly, which is the failure this app can least afford.
         */
        private boolean hiddenBy(String authorsJson, java.util.Set<String> blocked) {
            if (blocked.isEmpty()) return false;
            try {
                org.json.JSONArray names = new org.json.JSONArray(
                        authorsJson == null ? "[]" : authorsJson);
                if (names.length() == 0) return false;
                for (int i = 0; i < names.length(); i++) {
                    if (!blocked.contains(names.optString(i))) return false;
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Work out `hidden` again for the works one name could affect. */
        private void restateHidden(String name, java.util.Set<String> blocked) {
            String quoted = org.json.JSONObject.quote(name)
                    .replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
            android.database.Cursor c = null;
            java.util.List<String[]> rows = new java.util.ArrayList<>();
            try {
                c = db.rawQuery(
                        "SELECT work_id, authors FROM works WHERE authors LIKE ? ESCAPE '\\'",
                        new String[]{ "%" + quoted + "%" });
                while (c.moveToNext()) rows.add(new String[]{ c.getString(0), c.getString(1) });
            } catch (Exception ignored) {
                return;
            } finally {
                if (c != null) c.close();
            }
            for (String[] row : rows) {
                android.content.ContentValues v = new android.content.ContentValues();
                v.put("hidden", hiddenBy(row[1], blocked) ? 1 : 0);
                try {
                    db.update("works", v, "work_id = ?", new String[]{ row[0] });
                } catch (Exception ignored) { }
            }
        }

        /**
         * Never fetch them again, and stop showing what is solely theirs.
         *
         * Only the works one name could possibly affect are restated, matched
         * the way the author filter matches — the name quoted as it appears
         * inside the JSON array, so blocking "Anna" does not touch "Annabel".
         */
        @JavascriptInterface
        public String blockAuthor(String name) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                db.beginTransaction();
                try {
                    db.execSQL("INSERT OR REPLACE INTO blocked (name, at) "
                             + "VALUES (?, datetime('now'))", new Object[]{ name });
                    restateHidden(name, blockedNames());
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /** Undo it. What is theirs is shown again; nothing is fetched by this. */
        @JavascriptInterface
        public String unblockAuthor(String name) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                db.beginTransaction();
                try {
                    db.delete("blocked", "name = ?", new String[]{ name });
                    restateHidden(name, blockedNames());
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /**
         * Whose bookmark list these works are in.
         *
         * Written in the same pass that saves the stubs from a bookmark walk,
         * so it costs no requests and changes nothing about what downloads or
         * when. The fact was always on the page being read; it was simply
         * being thrown away.
         */
        @JavascriptInterface
        public String noteBookmarkedBy(String person, String jsonIds) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                org.json.JSONArray ids = new org.json.JSONArray(jsonIds);
                db.beginTransaction();
                try {
                    for (int i = 0; i < ids.length(); i++) {
                        String id = ids.optString(i, "");
                        if (id.isEmpty()) continue;
                        db.execSQL("INSERT OR IGNORE INTO bookmarked_by (person, work_id, at) "
                                 + "VALUES (?,?,datetime('now'))",
                                   new Object[]{ person, id });
                    }
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        @JavascriptInterface
        public String saveWork(String json) {
            mustBeOurPage();
            long started = android.os.SystemClock.elapsedRealtime();
            boolean saved = false;
            DownloadDiagnostics.event("save_work_start");
            try {
                if (db == null) return "{\"error\":\"no database\"}";
                org.json.JSONObject w = new org.json.JSONObject(json);
                String id = w.getString("workId");
                /* The last gate. Every automatic path is supposed to have
                   dropped this already; if one has not, a work somebody
                   deleted does not come back through it. Adding by link
                   clears the tombstone first, which is what makes asking
                   plainly outrank a refusal made last month. */
                if (wasDeleted(id)) return errorJson("that work was deleted");
                db.beginTransaction();
                try {
                    if (!"ao3".equals(w.optString("source", "ao3"))) {
                        try (Cursor c = db.rawQuery("SELECT 1 FROM chapters WHERE work_id = ? LIMIT 1", new String[]{ id })) {
                            if (c.moveToFirst()) return errorJson("AO3 is unavailable. Existing saved text was kept instead of replacing it with a recovered copy.");
                        }
                    }
                    writeWork(w, id);
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                saved = true;
                return "{\"ok\":true,\"workId\":" + quote(id) + "}";
            } catch (Exception e) {
                return "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
            } finally {
                DownloadDiagnostics.event("save_work_end", "ageMs", android.os.SystemClock.elapsedRealtime() - started, "failed", !saved);
            }
        }

        /**
         * A book read off a file, and what to do with it.
         *
         * Two answers, and the library decides which. If it already holds
         * this work from the archive, the archive's copy is the one to read —
         * it has the chaptering, the tags and the notes the exporter dropped
         * — and the EPUB is written down beside it as a version, which is
         * where every other superseded copy of a chapter goes. If it does not
         * hold it, or holds only a description of it, the EPUB is the work.
         *
         * Nothing is asked of the archive here. A shelf of two hundred books
         * would be two hundred requests to find out something a later sync
         * answers for free: refetching a work archives what it replaces
         * already, so an EPUB that becomes the work becomes a version of the
         * archive's copy the first time that work is fetched.
         */
        @JavascriptInterface
        public String saveEpub(String json) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                org.json.JSONObject w = new org.json.JSONObject(json);
                String id = w.getString("workId");
                if (wasDeleted(id)) return errorJson("that work was deleted");

                db.beginTransaction();
                try {
                    boolean fromArchive = false;
                    try (Cursor c = db.rawQuery(
                            "SELECT COALESCE(has_text, 0), COALESCE(source, '') FROM works "
                          + "WHERE work_id = ?", new String[]{ id })) {
                        if (c.moveToFirst()) {
                            fromArchive = c.getInt(0) == 1 && (!"epub".equals(c.getString(1)) || w.has("legacyId"));
                        }
                    }
                    if (w.has("legacyId")) mergeEpub(w, id);
                    if (fromArchive) {
                        keepAsVersion(id, w.optJSONArray("chapters"));
                        db.setTransactionSuccessful();
                        return "{\"ok\":true,\"kept\":\"version\"}";
                    }
                    writeWork(w, id);

                    android.content.ContentValues from = new android.content.ContentValues();
                    /* Where it came from, so a later sync can tell a book read
                       off a file from a work the archive gave us. */
                    from.put("source", "epub");
                    /*
                     * And when this copy was taken, which the book knows and
                     * today does not.
                     *
                     * writeWork stamps downloaded_at with today, which is the
                     * truth for a work just fetched and a lie for an export
                     * made last March. The planner compares that date against
                     * the one the archive gives for the work, so today's date
                     * on a year-old copy says it is current — and the work is
                     * never fetched again.
                     */
                    if (!w.isNull("downloadedAt")) {
                        from.put("downloaded_at", w.optString("downloadedAt"));
                    }
                    /* The author's last word. There is a column for it and
                       nothing has ever put anything in it. */
                    if (!w.isNull("endNotesHtml")) {
                        from.put("end_notes_html", w.optString("endNotesHtml"));
                    }
                    db.update("works", from, "work_id = ?", new String[]{ id });
                    db.setTransactionSuccessful();
                    return "{\"ok\":true,\"kept\":\"work\"}";
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        // A linked EPUB imported by an earlier release used a local key and
        // included its front pages in the numbering. Move its dependent rows
        // in the same transaction as saving the corrected edition.
        private void mergeEpub(org.json.JSONObject book, String id) throws org.json.JSONException {
            String old = book.getString("legacyId");
            org.json.JSONArray front = book.getJSONArray("frontMatter");
            int shift = front.length(), count = book.getJSONArray("chapters").length();
            if (!old.matches("epub-[a-z0-9]+") || !id.matches("[1-9][0-9]*") || shift < 1 || shift > 2 || count < 1)
                throw new org.json.JSONException("Unexpected EPUB layout");
            try (Cursor c = db.rawQuery(
                    "SELECT c.html FROM chapters c JOIN works w ON w.work_id=c.work_id "
                  + "WHERE w.work_id=? AND w.source='epub' AND w.chapter_count=? ORDER BY c.number LIMIT 2",
                    new String[]{old, String.valueOf(count + shift + (book.optBoolean("hasClosingPage") ? 1 : 0))})) {
                for (int i = 0; i < shift; i++)
                    if (!c.moveToNext() || !front.getString(i).equals(c.getString(0)))
                        throw new org.json.JSONException("The saved EPUB changed. Please retry.");
            }
            int total = book.getInt("readerCount");
            db.execSQL("UPDATE reading SET chapter=CASE WHEN chapter IS NULL THEN NULL ELSE min(?,max(1,chapter-?)) END,"
                + " offset=CASE WHEN chapter<=? THEN 0 ELSE offset END,"
                + " chapters_read=min(?,max(0,chapters_read-?)), chapter_count=? WHERE work_id=?",
                new Object[]{total, shift, shift, total, shift, total, old});
            String winner = book.getBoolean("useLocal") ? old : id;
            db.execSQL("UPDATE reading SET marked_later=(SELECT max(marked_later) FROM reading WHERE work_id IN (?,?)),"
                + " completed_before=(SELECT max(completed_before) FROM reading WHERE work_id IN (?,?)) WHERE work_id=?",
                new Object[]{old, id, old, id, winner});
            if (old.equals(winner)) {
                db.execSQL("UPDATE OR REPLACE reading SET work_id=? WHERE work_id=?", new Object[]{id, old});
            } else {
                db.execSQL("UPDATE OR IGNORE reading SET work_id=? WHERE work_id=?", new Object[]{id, old});
            }
            for (String table : new String[]{"reading_visits", "images", "skin_versions", "bookmarked_by"})
                db.execSQL("UPDATE OR IGNORE " + table + " SET work_id=? WHERE work_id=?", new Object[]{id, old});
            db.delete("bookmarked_by", "work_id=?", new String[]{old});
            db.execSQL("UPDATE chapter_versions SET work_id=?, number=max(1,number-?) WHERE work_id=?",
                new Object[]{id, shift, old});
            db.execSQL("UPDATE OR IGNORE folio_records SET key=?,work_id=? WHERE key=?",
                new Object[]{"cover:" + id, id, "cover:" + old});
            org.json.JSONObject records = book.getJSONObject("rebased");
            java.util.Iterator<String> keys = records.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                boolean global = "workspace".equals(key) || key.startsWith("collection:");
                db.execSQL("INSERT OR REPLACE INTO folio_records(key,work_id,body,changed) VALUES (?,?,?,?)",
                    new Object[]{key, global ? null : id, records.getJSONObject(key).toString(), System.currentTimeMillis()});
            }
            // Remove only the obsolete local entry. Do not mark the book as deleted.
            clearChapters(old);
            for (String table : new String[]{"work_fts", "tags", "images", "folio_records", "reading", "works"})
                db.delete(table, "work_id=?", new String[]{old});
        }

        /**
         * Where the reader has got to in a work.
         *
         * Reading position used to live in the page's localStorage while every
         * other view — Home, Continue reading, the finished count, the
         * progress filters — read the database. They disagreed the moment
         * anything was read: the work knew you were on chapter eight, and Home
         * still called it unopened. One place owns this now.
         *
         * Chapters before the current one count as read, which is monotonic
         * and cannot go backwards if somebody flicks to an earlier chapter.
         */
        /**
         * This app had the work open. Nothing else.
         *
         * Kept apart from saveProgress deliberately. Opening a work from a
         * search result is a peek: it must not move the bookmark, because
         * jumping to a passage two chapters back and then leaving should not
         * cost somebody the place they had reached. But it is still reading,
         * and it still belongs at the front of Continue reading. Being opened
         * and being positioned are two facts, so they are two calls, and only
         * the second is skipped for a peek.
         */
        /**
         * A note kept beside the library rather than beside the browser.
         *
         * The download queue lived in web storage, which is the wrong place
         * for it: it is not a preference, it is a record of work owed and
         * work done, and it belongs with the works. Here it survives clearing
         * site data, travels in a backup, and can be read back exactly as it
         * was written instead of being rebuilt from a summary.
         */
        /** Local numeric diagnostics; only explicit export opens a document picker. */
        @JavascriptInterface
        public void downloadDiagnostic(String event, String payload) {
            mustBeOurPage();
            DownloadDiagnostics.javascript(event, payload);
        }

        @JavascriptInterface
        public void exportDownloadDiagnostics() {
            mustBeOurPage();
            runOnUiThread(new Runnable() { @Override public void run() {
                try {
                    MainActivity screen = activity.get();
                    if (screen == null || screen.isDestroyed()) { diagnosticsResult(-1); return; }
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("text/plain").putExtra(Intent.EXTRA_TITLE, "fanfolio-download-diagnostics-" + System.currentTimeMillis() + ".jsonl");
                    screen.startActivityForResult(save, SAVE_DIAGNOSTICS);
                } catch (Exception error) {
                    DownloadDiagnostics.failure("export_picker_failed", error);
                    diagnosticsResult(-1);
                }
            }});
        }

        /**
         * Say that work is going on, so the system leaves the app running.
         *
         * The page keeps its own queue; this only asks Android not to stop the
         * process while there is something to do, and shows what that is.
         * Called again whenever the summary changes, which is how the
         * notification stays truthful rather than saying "downloading" for an
         * hour after the last work arrived.
         */
        @JavascriptInterface
        public void keepWorking(String summary, String state) {
            mustBeOurPage();
            askAboutNotificationsOnce();
            runOnUiThread(new Runnable() { @Override public void run() {
                try {
                    if (DownloadService.updateProgress(String.valueOf(summary), "paused".equals(state))) return;
                    Intent go = new Intent(FolioRuntime.this, DownloadService.class)
                            .setAction(DownloadService.ACTION_START)
                            .putExtra(DownloadService.EXTRA_TEXT, String.valueOf(summary))
                            /* Which of its states it is in, and therefore what it
                               is allowed to offer: Pause, or Resume and Stop. */
                            .putExtra(DownloadService.EXTRA_STATE, String.valueOf(state));
                    if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(go);
                    else startService(go);
                } catch (Exception ignored) {
                    DownloadDiagnostics.failure("foreground_start_failed", ignored);
                    /* A refusal to start it is not a reason to stop downloading —
                       the work carries on for as long as the app is open. */
                }
            }});
        }

        /**
         * The run is over: say how it went, once, and stand down.
         *
         * An hour of downloading that ends in silence is indistinguishable
         * from an hour of downloading that was killed. This notification can
         * be dismissed and outlives the service, because the moment somebody
         * would think to ask for missing works again is the moment they are
         * told there are any.
         */
        @JavascriptInterface
        public void workFinished(String summary, boolean attention) {
            mustBeOurPage();
            runOnUiThread(new Runnable() { @Override public void run() {
                try {
                    Intent go = new Intent(FolioRuntime.this, DownloadService.class)
                            .setAction(DownloadService.ACTION_DONE)
                            .putExtra(DownloadService.EXTRA_TEXT, String.valueOf(summary))
                            .putExtra(DownloadService.EXTRA_ATTENTION, attention);
                    if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(go);
                    else startService(go);
                } catch (Exception ignored) { }
            }});
        }

        /** Nothing left to do: take the notification down and let go. */
        @JavascriptInterface
        public void stopWorking() {
            mustBeOurPage();
            runOnUiThread(new Runnable() { @Override public void run() {
                try {
                    stopService(new Intent(FolioRuntime.this, DownloadService.class));
                } catch (Exception ignored) { }
            }});
        }

        @JavascriptInterface
        public String savePersonal(String key, String owner, String body, long changed) {
            mustBeOurPage();
            if (db == null) return errorJson("No library open");
            try {
                db.execSQL("INSERT OR REPLACE INTO folio_records(key,work_id,body,changed) VALUES (?,?,?,?)",
                    new Object[]{key, owner.isEmpty() ? null : owner, body.isEmpty() ? null : body, changed});
                return "{}";
            } catch (Exception e) { return errorJson(e.getMessage()); }
        }

        @JavascriptInterface
        public String saveMeta(String key, String value) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                db.execSQL("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
                android.content.ContentValues v = new android.content.ContentValues();
                v.put("key", key);
                v.put("value", value);
                if (db.insertWithOnConflict("meta", null, v, SQLiteDatabase.CONFLICT_REPLACE) == -1)
                    return errorJson("Could not save library metadata");
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        /**
         * Which works are your bookmarks now — all of them, as one answer.
         *
         * Adding was the only thing the sync could do, so the local idea of
         * bookmarked only ever grew: unbookmark something on the archive and
         * it stayed bookmarked here for ever, until the filter meant "has ever
         * been bookmarked" rather than "is". Removal cannot be seen one page
         * at a time — it is the absence of something — so it takes the whole
         * list, and it is applied in one transaction because a half-applied
         * reconciliation is worse than none.
         *
         * Only membership changes. The works themselves are left alone: you
         * unbookmarked it, you did not ask to lose it.
         */
        /**
         * Make an empty library.
         *
         * A first run could only say "find me a fanfolio.db", which assumes
         * some other tool made one — and there is no other tool. Everything
         * needed to fill a library is already here: signing in, fetching a
         * work, walking an author, syncing bookmarks. Only the empty file was
         * missing.
         *
         * The shape comes from the same schema the tests exercise, emitted by
         * the build, because a second copy written out in Java would drift
         * from the one under test.
         */
        @JavascriptInterface
        public String createDatabase() {
            mustBeOurPage();
            File f = databaseFile();
            if (f.exists()) return errorJson("a library is already here");
            SQLiteDatabase fresh = null;
            try {
                fresh = SQLiteDatabase.openOrCreateDatabase(f, null);
                /* Not wrapped in a transaction: setting the journal mode is one
                   of these statements, and SQLite will not change it inside
                   one. Any failure leaves nothing behind instead. */
                for (String step : readAsset("web/schema.sql").split(";")) {
                    String sql = step.trim();
                    if (!sql.isEmpty()) fresh.execSQL(sql);
                }
                fresh.close();
                fresh = null;
                openDatabase();
                return db == null ? errorJson("the new library would not open") : "{\"ok\":true}";
            } catch (Exception e) {
                if (fresh != null) try { fresh.close(); } catch (Exception ignored) { }
                // a half-made library is worse than none: leave nothing behind
                try { f.delete(); } catch (Exception ignored) { }
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        @JavascriptInterface
        public String reconcileBookmarks(String idsJson) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                org.json.JSONArray ids = new org.json.JSONArray(idsJson);
                db.beginTransaction();
                try {
                    db.execSQL("CREATE TEMP TABLE IF NOT EXISTS bookmarks_now ("
                             + "work_id TEXT PRIMARY KEY)");
                    db.execSQL("DELETE FROM bookmarks_now");
                    for (int i = 0; i < ids.length(); i++) {
                        db.execSQL("INSERT OR IGNORE INTO bookmarks_now (work_id) VALUES (?)",
                                new Object[]{ String.valueOf(ids.optString(i)) });
                    }
                    android.database.Cursor c = db.rawQuery(
                            "SELECT count(*) FROM works WHERE in_bookmarks = 1 "
                          + "AND work_id NOT IN (SELECT work_id FROM bookmarks_now)", null);
                    int dropped = c.moveToFirst() ? c.getInt(0) : 0;
                    c.close();

                    db.execSQL("UPDATE works SET in_bookmarks = 0 WHERE in_bookmarks = 1 "
                             + "AND work_id NOT IN (SELECT work_id FROM bookmarks_now)");
                    db.execSQL("UPDATE works SET in_bookmarks = 1 "
                             + "WHERE work_id IN (SELECT work_id FROM bookmarks_now)");
                    db.setTransactionSuccessful();
                    return "{\"ok\":true,\"kept\":" + ids.length() + ",\"dropped\":" + dropped + "}";
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        @JavascriptInterface
        public String recordVisit(String workId, String visitId) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            if (visitId == null || visitId.length() > 100 || visitId.isEmpty()) return errorJson("invalid visit");
            try {
                db.execSQL("INSERT OR IGNORE INTO reading_visits (id, work_id, started_at) SELECT ?, work_id, datetime('now') FROM works WHERE work_id = ?",
                    new Object[]{ visitId, workId });
                return "{\"ok\":true}";
            } catch (Exception e) { return errorJson(String.valueOf(e.getMessage())); }
        }

        @JavascriptInterface
        public String saveHistory(String json, String syncedAt) {
            mustBeOurPage();
            if (db == null) return errorJson("no library open");
            try {
                org.json.JSONArray rows = new org.json.JSONArray(json);
                int updated = 0;
                db.beginTransaction();
                try {
                    for (int i = 0; i < rows.length(); i++) {
                        org.json.JSONObject row = rows.getJSONObject(i);
                        if (row.isNull("visits") || row.optInt("visits", -1) < 0) continue;
                        android.content.ContentValues v = new android.content.ContentValues();
                        v.put("visits", row.getInt("visits")); v.put("in_history", 1);
                        v.put("last_visited", row.optString("lastVisited", null)); v.put("visits_synced_at", syncedAt);
                        updated += db.update("works", v, "work_id = ?", new String[]{ row.getString("workId") });
                    }
                    db.setTransactionSuccessful();
                } finally { db.endTransaction(); }
                return "{\"updated\":" + updated + "}";
            } catch (Exception e) { return errorJson(String.valueOf(e.getMessage())); }
        }

        @JavascriptInterface
        public String markOpened(String workId) {
            mustBeOurPage();
            if (db == null) return "{\"error\":\"no database\"}";
            try {
                db.execSQL(
                    "INSERT INTO reading (work_id, opened_at) VALUES (?, datetime('now')) "
                  + "ON CONFLICT(work_id) DO UPDATE SET opened_at = excluded.opened_at",
                    new Object[]{ workId });
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        /**
         * Finished, said rather than inferred.
         *
         * A chapter counts as complete once you have left it, so saveProgress
         * stores chapter - 1 and reading the last chapter of a work stores
         * every chapter but that one. Nothing ever wrote the last, so a work
         * read from first line to last inside this app stayed "reading" for
         * ever, and Home's finished count and words read were short by every
         * work anybody had actually finished here.
         *
         * The total comes from the database rather than from whatever the
         * page believed: metadata first, the chapters actually held when
         * there is none, which is the same fallback the reading states use.
         * Finished therefore means exactly what not-still-reading means.
         */
        @JavascriptInterface
        public String markFinished(String workId, boolean done) {
            mustBeOurPage();
            if (db == null) return "{\"error\":\"no database\"}";
            try {
                if (done) {
                    db.execSQL(
                        "INSERT INTO reading (work_id, chapters_read, updated_at, opened_at) "
                      + "SELECT w.work_id, "
                      + "COALESCE(NULLIF(w.chapter_count, 0), "
                      + "NULLIF((SELECT count(*) FROM chapters c WHERE c.work_id = w.work_id), 0), 1), "
                      + "datetime('now'), datetime('now') "
                      + "FROM works w WHERE w.work_id = ? "
                      + "ON CONFLICT(work_id) DO UPDATE SET "
                      + "  chapters_read = excluded.chapters_read, "
                      + "  updated_at = excluded.updated_at",
                        new Object[]{ workId });
                } else {
                    db.execSQL(
                        "UPDATE reading SET chapters_read = max(0, COALESCE(chapter, 1) - 1), "
                      + "updated_at = datetime('now') WHERE work_id = ?",
                        new Object[]{ workId });
                }
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        @JavascriptInterface
        public String restartReading(String workId) {
            mustBeOurPage();
            if (db == null) return "{\"error\":\"no database\"}";
            try {
                db.execSQL(readAsset("web/restart-reading.sql"), new Object[]{ workId });
                return "{\"ok\":true}";
            } catch (Exception e) {
                return errorJson(String.valueOf(e.getMessage()));
            }
        }

        @JavascriptInterface
        public String saveProgress(String workId, int chapter, double offset) {
            mustBeOurPage();
            if (db == null) return "{\"error\":\"no database\"}";
            try {
                db.execSQL(
                    "INSERT INTO reading (work_id, chapter, offset, chapters_read, updated_at, opened_at) "
                  + "VALUES (?,?,?,?,datetime('now'),datetime('now')) "
                  + "ON CONFLICT(work_id) DO UPDATE SET "
                  + "  chapter = excluded.chapter, "
                  + "  offset = excluded.offset, "
                  + "  chapters_read = max(COALESCE(reading.chapters_read, 0), excluded.chapters_read), "
                  + "  updated_at = excluded.updated_at, "
                  + "  opened_at = excluded.opened_at",
                    new Object[]{ workId, chapter, offset, Math.max(0, chapter - 1) });
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        /** Store one image the page fetched, addressed by its own content hash. */
        @JavascriptInterface
        public String saveImage(String workId, String url, String base64, String mime) {
            mustBeOurPage();
            if (db == null) return "{\"error\":\"no database\"}";
            try {
                byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
                java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest(bytes)) hex.append(String.format("%02x", b));
                android.content.ContentValues v = new android.content.ContentValues();
                v.put("work_id", workId);
                v.put("url", url);
                v.put("sha256", hex.toString());
                v.put("mime", mime);
                v.put("bytes", bytes);
                v.put("status", "stored");
                db.insertWithOnConflict("images", null, v, SQLiteDatabase.CONFLICT_REPLACE);
                return "{\"ok\":true,\"sha256\":" + quote(hex.toString()) + "}";
            } catch (Exception e) {
                return "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        /**
         * The page is ready. Hand over anything that arrived before it was.
         */
        @JavascriptInterface
        public String takePendingLink() {
            mustBeOurPage();
            String link = pendingLink;
            pendingLink = null;
            return link == null ? "" : link;
        }

        /** And where it was asked to land, for the same reason. */
        @JavascriptInterface
        public String takePendingOpen() {
            mustBeOurPage();
            String where = pendingOpen;
            pendingOpen = null;
            return where == null ? "" : where;
        }

        /** Open the archive's login page. */
        @JavascriptInterface
        public void signIn() {
            mustBeOurPage();
            runOnUiThread(new Runnable() {
                @Override public void run() { openSignIn(); }
            });
        }

        /** Forget the session. The archive still has it until it expires there. */
        @JavascriptInterface
        public void signOut() {
            mustBeOurPage();
            if (!archiveHttp.beginSignOut()) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    final android.webkit.CookieManager jar = android.webkit.CookieManager.getInstance();
                    jar.removeAllCookies(new android.webkit.ValueCallback<Boolean>() {
                        @Override public void onReceiveValue(Boolean removed) {
                            jar.flush();
                            archiveHttp.finishSignOut();
                            if (signInAfterClear) {
                                signInAfterClear = false;
                                openSignIn();
                            }
                        }
                    });
                }
            });
        }

        @JavascriptInterface
        public boolean signedIn() {
            mustBeOurPage();
            return isSignedIn();
        }

        // Older full merges could leave stale tokens in the external-content
        // index. Rebuild only on request, never on the startup path.
        @JavascriptInterface
        public void rebuildChapterSearch() {
            mustBeOurPage();
            ui.post(new Runnable() { @Override public void run() {
                if (bridge != Bridge.this || progress != null || opening || db == null) return;
                showProgress("Rebuilding chapter search", "Indexing the text saved on this device…");
                final LibraryProgress panel = progress;
                libraryWorker.execute(new Runnable() { @Override public void run() {
                    try {
                        // One atomic FTS4 statement. No changes to the source chapters.
                        db.execSQL(REBUILD_CHAPTER_SEARCH);
                        report("Chapter search rebuilt", "Search now uses the current chapter text.");
                    } catch (RuntimeException e) {
                        DownloadDiagnostics.failure("chapter_search_rebuild_failed", e);
                        report("Could not rebuild chapter search",
                            "Your chapters are unchanged. Check free storage and try again.");
                    }
                }
                private void report(final String title, final String detail) {
                    ui.post(new Runnable() { @Override public void run() {
                        if (progress == panel) panel.result(title, detail, dismissProgress);
                    }});
                }});
            }});
        }

        /** Let the reader hand over an archive.db built elsewhere. */
        @JavascriptInterface
        public void importDatabase() { chooseBackup(PICK_DATABASE); }

        @JavascriptInterface
        public void importPersonal() { chooseBackup(PICK_PERSONAL); }

        private void chooseBackup(int request) {
            mustBeOurPage();
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("*/*");
            startActivityForResult(pick, request);
        }

        /**
         * Write the whole library somewhere the reader chooses.
         *
         * Everything the app holds — the works, the chapters, the reading
         * positions, the search index — is that one file, and until now there
         * was no way to get a copy of it off the phone. A library assembled
         * over months with no way to back it up is a library waiting to be
         * lost.
         */
        /**
         * Choose a shelf of EPUBs to bring in.
         *
         * Several at once, because nobody has one. The type is left open:
         * application/epub+zip is what they are, and what a given file
         * manager reports them as is anybody's guess — a picker that hides
         * the files somebody is looking straight at is worse than one that
         * shows too much.
         */
        @JavascriptInterface
        public void pickEpubs() {
            mustBeOurPage();
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("*/*");
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(pick, PICK_EPUBS);
        }

        /** The name of one chosen book, so a job can say what it is reading. */
        @JavascriptInterface
        public String pickedEpubName(int at) {
            mustBeOurPage();
            if (at < 0 || at >= pickedEpubs.size()) return "";
            String name = displayName(pickedEpubs.get(at));
            return name == null ? "" : name;
        }

        /**
         * One chosen book, as bytes the page can unzip.
         *
         * Base64 because the bridge carries strings. One at a time, so a
         * shelf of two hundred is two hundred small trips rather than one
         * that runs the app out of memory.
         */
        @JavascriptInterface
        public String readPickedEpub(int at) {
            mustBeOurPage();
            if (at < 0 || at >= pickedEpubs.size()) return "";
            try (InputStream in = getContentResolver().openInputStream(pickedEpubs.get(at))) {
                java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
                byte[] chunk = new byte[1 << 16];
                int read;
                while ((read = in.read(chunk)) > 0) {
                    buf.write(chunk, 0, read);
                    // a book is a few megabytes; anything this large is not one
                    if (buf.size() > 64 * 1024 * 1024) return "";
                }
                return android.util.Base64.encodeToString(buf.toByteArray(),
                        android.util.Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void exportDatabase() {
            mustBeOurPage();
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            save.addCategory(Intent.CATEGORY_OPENABLE);
            save.setType("application/octet-stream");
            save.putExtra(Intent.EXTRA_TITLE, "fanfolio-" + today() + ".db");
            startActivityForResult(save, SAVE_DATABASE);
        }

        /** Bytes on disk, so the page can say what a backup will cost. */
        @JavascriptInterface
        public long databaseSize() {
            mustBeOurPage();
            File f = databaseFile();
            return f.exists() ? f.length() : 0L;
        }
    }

    private void clearChapters(String id) {
        /* Index entries are keyed on the chapter's rowid, so the old ones have
           to go before the rows they point at do. */
        try (Cursor c = db.rawQuery("SELECT id FROM chapters WHERE work_id = ?", new String[]{ id })) {
            while (c.moveToNext()) {
                db.delete("chapter_fts", "rowid = ?", new String[]{ String.valueOf(c.getLong(0)) });
            }
        }
        db.delete("chapters", "work_id = ?", new String[]{ id });
    }

    /** The work row, its tags, its chapters and their index entries. */
    private void writeWork(org.json.JSONObject w, String id) throws org.json.JSONException {
        android.content.ContentValues work = new android.content.ContentValues();
        work.put("work_id", id);
        for (String key : new String[]{ "title", "authors", "summary", "rating", "language",
                "published", "updated", "skin_css" }) {
            if (w.isNull(key)) work.putNull(key); else work.put(key, w.getString(key));
        }
        work.put("complete", w.optBoolean("complete") ? 1 : 0);
        work.put("words", w.optInt("words"));
        work.put("chapter_count", w.optJSONArray("chapters") == null ? 0 : w.getJSONArray("chapters").length());
        if (w.isNull("chaptersPlanned")) work.putNull("chapters_planned");
        else work.put("chapters_planned", w.optInt("chaptersPlanned"));
        /* What the archive says about a work's reception. Absent on an older
           page, so each is stored only when it is there rather than as a zero
           that would rank a work below every work we have never counted. */
        for (String[] pair : new String[][]{
                { "kudos", "kudos" }, { "bookmarkCount", "bookmark_count" }, { "hits", "hits" } }) {
            if (w.isNull(pair[0])) work.putNull(pair[1]);
            else work.put(pair[1], w.optInt(pair[0]));
        }
        String source = w.optString("source", "ao3");
        if (!(source.equals("ao3") || source.equals("mirror") || source.equals("wayback"))) throw new org.json.JSONException("Invalid work source");
        work.put("source", source);
        if (source.equals("ao3")) work.putNull("source_file");
        else work.put("source_file", w.optString("sourceUrl"));
        work.put("fetched_at", nowIso());
        /* When this copy was taken. Without it the sync planner has no idea
           how current our copy is, and "recently added" cannot see the work
           at all. */
        work.put("downloaded_at", nowIso().substring(0, 10));
        work.put("has_text", 1);   // chapters follow, below
        archiveSkin(id, w.isNull("skin_css") ? "" : w.getString("skin_css"));
        // Keep bookmark, history and visibility flags on a known library row.
        if (db.update("works", work, "work_id=?", new String[]{id}) == 0)
            db.insertOrThrow("works", null, work);

        db.delete("tags", "work_id = ?", new String[]{ id });
        org.json.JSONObject tags = w.optJSONObject("tags");
        StringBuilder allTags = new StringBuilder();
        if (tags != null) {
            java.util.Iterator<String> kinds = tags.keys();
            while (kinds.hasNext()) {
                String kind = kinds.next();
                org.json.JSONArray names = tags.getJSONArray(kind);
                for (int i = 0; i < names.length(); i++) {
                    android.content.ContentValues t = new android.content.ContentValues();
                    t.put("work_id", id);
                    t.put("kind", kind);
                    t.put("name", names.getString(i));
                    db.insertWithOnConflict("tags", null, t, SQLiteDatabase.CONFLICT_IGNORE);
                    if (allTags.length() > 0) allTags.append(", ");
                    allTags.append(names.getString(i));
                }
            }
        }

        org.json.JSONArray chapters = w.optJSONArray("chapters");

        /* Keep what is about to be replaced.
         *
         * The development server has archived replaced chapters since
         * versioning went in; this path never did, and deleted them outright.
         * A work fetched again on the phone therefore lost whatever the author
         * had changed — silently, and with the app claiming the opposite.
         *
         * An author who consolidates forty-four chapters into one is not
         * deleting the work, but the chaptering is gone either way, and the
         * copy that is on the device is the only record of what it used to be.
         */
        archiveChapters(id, chapters);

        clearChapters(id);

        for (int i = 0; chapters != null && i < chapters.length(); i++) {
            org.json.JSONObject ch = chapters.getJSONObject(i);
            android.content.ContentValues row = new android.content.ContentValues();
            row.put("work_id", id);
            row.put("number", i + 1);
            if (ch.isNull("title")) row.putNull("title"); else row.put("title", ch.getString("title"));
            row.put("html", ch.optString("html"));
            row.put("text", ch.optString("text"));
            row.put("words", ch.optInt("words"));
            long rowid = db.insertWithOnConflict("chapters", null, row, SQLiteDatabase.CONFLICT_REPLACE);

            // external-content FTS4 takes rowid, not docid, on a direct insert
            android.content.ContentValues indexed = new android.content.ContentValues();
            indexed.put("rowid", rowid);
            indexed.put("text", ch.optString("text"));
            db.insertWithOnConflict("chapter_fts", null, indexed, SQLiteDatabase.CONFLICT_REPLACE);
        }

        db.delete("work_fts", "work_id = ?", new String[]{ id });
        android.content.ContentValues meta = new android.content.ContentValues();
        meta.put("work_id", id);
        meta.put("title", w.optString("title"));
        meta.put("authors", w.optString("authors"));
        meta.put("summary", w.optString("summary"));
        meta.put("tags", allTags.toString());
        db.insertWithOnConflict("work_fts", null, meta, SQLiteDatabase.CONFLICT_REPLACE);
    }

    /**
     * Keep a copy of a chapter that is not the one being read.
     *
     * The same shelf superseded chapters go on, with a reason saying where
     * this one came from — so "Earlier versions" on a work page shows the
     * EPUB beside whatever the archive has said over the years, rather than
     * the EPUB being lost for being second.
     */
    private void keepAsVersion(String workId, org.json.JSONArray chapters) throws org.json.JSONException {
        String now = nowIso();
        for (int i = 0; chapters != null && i < chapters.length(); i++) {
            org.json.JSONObject ch = chapters.getJSONObject(i);
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("work_id", workId);
            v.put("number", i + 1);
            if (ch.isNull("title")) v.putNull("title"); else v.put("title", ch.getString("title"));
            v.put("html", ch.optString("html"));
            v.put("text", ch.optString("text"));
            v.put("words", ch.optInt("words"));
            v.put("reason", "epub");
            v.put("archived_at", now);
            // Re-importing the same edition must not duplicate its entire text.
            try (Cursor c = db.rawQuery("SELECT 1 FROM chapter_versions WHERE work_id=? AND number=? "
                    + "AND reason='epub' AND html=? AND COALESCE(title,'')=? LIMIT 1",
                    new String[]{workId, String.valueOf(i + 1), ch.optString("html"), ch.optString("title", "")})) {
                if (!c.moveToFirst()) db.insertOrThrow("chapter_versions", null, v);
            }
        }
    }

    private static String nowIso() {
        return new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.UK)
            .format(new java.util.Date());
    }

    private static String today() {
        return new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
            .format(new java.util.Date());
    }

    /**
     * Copy the library out to the document the reader picked.
     *
     * The database runs in WAL mode, so it is really several files: copying
     * archive.db alone silently drops whatever the write-ahead log still
     * holds, which is the most recent reading of all. Checkpointing first
     * folds the log back into the file being copied.
     */
    private void saveDatabaseTo(Uri target) {
        boolean ok = false;
        // Drain the WAL, take the writer lock and check for a writer that raced
        // the checkpoint. A busy database must never produce a stale backup.
        try (android.database.Cursor checkpoint = db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null)) {
            if (!checkpoint.moveToFirst() || checkpoint.getInt(0) != 0) throw new IOException("Busy backup");
            db.beginTransaction();
            try {
                if (new File(databaseFile().getPath() + "-wal").length() > 0) throw new IOException("Concurrent write");
                try (InputStream in = new java.io.FileInputStream(databaseFile());
                     OutputStream out = getContentResolver().openOutputStream(target, "wt")) {
                    stage("Backing up your library", "Preparing the file…");
                    LibraryTransfer.copy(in, out, databaseFile().length(), -1, copyProgress);
                }
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
            ok = true;
        } catch (Exception e) { ok = false; }
        final String js = ok ? "window.__backupDone && window.__backupDone()"
                             : "window.__backupFailed && window.__backupFailed()";
        runOnUiThread(new Runnable() { @Override public void run() { hideProgress(); toPage(js); }});
    }

    void onActivityResult(int request, int result, Intent data) {
        if (request == PICK_COVER) {
            Uri chosen = result == Activity.RESULT_OK && data != null ? data.getData() : null;
            if (coverResult != null) coverResult.onReceiveValue(chosen != null && "content".equals(chosen.getScheme())
                    ? new Uri[]{chosen} : null);
            coverResult = null;
            return;
        }
        if (request == SAVE_DIAGNOSTICS) {
            if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
                diagnosticsResult(0);
            } else exportDiagnosticsTo(data.getData());
            return;
        }
        if (request == SAVE_DATABASE && (result != Activity.RESULT_OK || data == null || data.getData() == null)) {
            if (pageTrusted) toPage("window.__backupCancelled && window.__backupCancelled()");
            return;
        }
        if (result != Activity.RESULT_OK || data == null) return;
        /*
         * Asked before the single-file guard below, deliberately.
         *
         * A multiple selection comes back as a ClipData and carries no Uri of
         * its own, so a check for one throws the whole thing away — which is
         * how choosing a shelf of two hundred books came back as nothing at
         * all, silently, having looked exactly like choosing one.
         */
        if (request == PICK_EPUBS) { tookEpubs(data); return; }

        if (data.getData() == null) return;
        if (request != SAVE_DATABASE && request != PICK_DATABASE && request != PICK_PERSONAL) return;
        Uri document = data.getData();
        if (opening || waitingForPage) {
            pendingDocument = new Runnable() {
                @Override public void run() { startTransfer(request, document); }
            };
        } else startTransfer(request, document);
    }

    private void startTransfer(int request, Uri document) {
        if (progress != null) return;
        if (request == SAVE_DATABASE) {
            showProgress("Backing up your library", "Saving recent changes…");
            libraryWorker.execute(new Runnable() { @Override public void run() { saveDatabaseTo(document); }});
            return;
        }
        showProgress("Importing your library", "Checking the backup and available storage…");
        libraryWorker.execute(new Runnable() { @Override public void run() {
            try {
                importFrom(document, request == PICK_PERSONAL);
                DownloadDiagnostics.event("library_import_done");
                ui.post(new Runnable() { @Override public void run() {
                    waitForPage();
                    ready = false;
                    if (loaded) web.reload(); else load();
                }});
            } catch (Exception e) {
                DownloadDiagnostics.failure("library_import_failed", e);
                String message = importFailure(e);
                ui.post(new Runnable() { @Override public void run() {
                    progress.result("Import stopped", message, dismissProgress);
                }});
            } finally {
                // Also clears any SQLite journal belonging to this copy.
                clearStaging.run();
            }
        }});
    }

    private long documentSize(Uri source) {
        String size = android.provider.OpenableColumns.SIZE;
        try (Cursor c = getContentResolver().query(source, new String[]{size}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Exception ignored) { /* Some providers expose only a stream. */ }
        return -1;
    }

    private static class ImportFailure extends IOException {
        ImportFailure(String message) { super(message); }
    }

    private String importFailure(Exception e) {
        if (e instanceof LibraryTransfer.NoSpace || e instanceof ImportFailure) return e.getMessage();
        if (e instanceof java.io.EOFException)
            return "The file ended before the copy finished. Check the backup and try again.";
        if (e instanceof android.database.sqlite.SQLiteFullException
                || (e.getMessage() != null && e.getMessage().contains("ENOSPC")))
            return "There is not enough free space. Free up space and try the import again.";
        if (e instanceof SecurityException || e instanceof IOException)
            return "The backup could not be copied. Save it on this device and choose the file again.";
        return "The database could not be checked or merged. Your original backup is unchanged. Try a fresh Fan Folio backup.";
    }

    private void diagnosticsResult(final int result) {
        runOnUiThread(new Runnable() { @Override public void run() {
            toPage("window.__diagnosticsExported && window.__diagnosticsExported(" + result + ")");
        }});
    }

    private void exportDiagnosticsTo(final Uri uri) {
        new Thread(new Runnable() { @Override public void run() {
            try {
                byte[] report = DownloadDiagnostics.snapshot();
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException("no destination");
                    out.write(report);
                }
                diagnosticsResult(1);
            } catch (Exception error) {
                DownloadDiagnostics.failure("export_failed", error);
                diagnosticsResult(-1);
            }
        }}, "diagnostic-export").start();
    }

    /** What the picker came back with, and how many, so the page can begin. */
    private void tookEpubs(Intent data) {
        pickedEpubs.clear();
        android.content.ClipData many = data.getClipData();
        if (many != null) {
            for (int i = 0; i < many.getItemCount(); i++) {
                Uri one = many.getItemAt(i).getUri();
                if (one != null) pickedEpubs.add(one);
            }
        } else if (data.getData() != null) {
            pickedEpubs.add(data.getData());
        }
        toPage("window.__epubsPicked && window.__epubsPicked(" + pickedEpubs.size() + ")");
    }

    /** What a file calls itself, for a job that has to name what it is doing. */
    private String displayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c == null || !c.moveToFirst()) return null;
            int at = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
            return at < 0 ? null : c.getString(at);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Fold a chosen library into this one.
     *
     * This used to be a file copy: the chosen database was written straight
     * over ours. Nothing was read, so nothing could be versioned by it, and
     * everything that existed only here went with it — reading positions,
     * kudos left from the app, works added by pasting a link.
     *
     * With no library yet there is nothing to merge and the file simply becomes
     * the library. Otherwise it is attached and folded in by the same
     * statements the tests exercise, inside a transaction: a merge that cannot
     * finish leaves the library exactly as it was.
     */
    private void importFrom(Uri source, boolean personal) throws IOException {
        boolean first = db == null;
        if (first && databaseFile().exists())
            throw new ImportFailure("The existing library could not be opened. It has not been replaced.");
        if (personal && first) throw new ImportFailure("Import the library before transferring reading data.");

        File staged = stagedFile();
        SQLiteDatabase.deleteDatabase(staged);
        long size = documentSize(source);
        DownloadDiagnostics.event("library_import_copy", "size", size, "first", first, "personal", personal);
        stage("Copying your backup", "Reading the selected file…");
        try (InputStream in = getContentResolver().openInputStream(source);
             FileOutputStream out = new FileOutputStream(staged)) {
            LibraryTransfer.copy(in, out, size, getFilesDir().getUsableSpace(), copyProgress);
            out.getFD().sync();
        }

        stage("Checking your backup", "Verifying the database. This can take several minutes for a large library.");
        DownloadDiagnostics.event("library_import_check", "bytes", staged.length());
        try (SQLiteDatabase check = SQLiteDatabase.openDatabase(staged.getPath(), null,
                SQLiteDatabase.OPEN_READWRITE | SQLiteDatabase.NO_LOCALIZED_COLLATORS)) {
            // Recent SQLite versions also check FTS4. Older merges could leave
            // stale tokens. Repair only that exact finding on the staged copy,
            // then require a clean check before installing or merging anything.
            for (int attempt = 0; ; attempt++) {
                String result;
                try (Cursor c = check.rawQuery("PRAGMA quick_check(1)", null)) {
                    result = c.moveToFirst() ? c.getString(0) : null;
                }
                if ("ok".equals(result)) break;
                if (attempt != 0 || !"malformed inverted index for FTS4 table main.chapter_fts".equals(result))
                    throw new ImportFailure("This backup did not pass the database check. Try a new backup.");
                stage("Repairing chapter search", "Rebuilding the index in the backup copy…");
                check.execSQL(REBUILD_CHAPTER_SEARCH);
                stage("Checking your backup", "Checking the repaired copy…");
            }
            for (String table : new String[]{"works","chapters","tags","reading"}) {
                try (Cursor c = check.rawQuery("SELECT work_id FROM " + table + " LIMIT 1", null)) { c.moveToFirst(); }
            }
            stage("Preparing your library", "Updating the backup copy for this version…");
            migrate(check);
            if (first) discardImagePlaceholders(check);
            if (first && getPackageName().equals("org.fanfolio.v6preview")) {
                check.execSQL("INSERT OR REPLACE INTO meta(key,value) VALUES ('folio.import-hold','1')");
                check.execSQL("DELETE FROM meta WHERE key='auto-download-known'");
            }
            // The first installation moves only the main file. Never strand
            // schema or preview safety changes in the staging file's WAL.
            try (Cursor c = check.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null)) {
                if (!c.moveToFirst() || c.getInt(0) != 0)
                    throw new ImportFailure("Could not finish saving the backup copy. Please retry.");
            }
        }
        if (first) {
            stage("Opening your library", "Finishing the local copy…");
            File target = databaseFile();
            if (target.exists() || !staged.renameTo(target))
                throw new ImportFailure("Could not install the backup copy. Your original file is unchanged.");
            // Migration and image cleanup already ran against this exact file.
            try {
                db = openLibraryFile();
            } catch (RuntimeException e) {
                // Only this new, uncommitted copy can be removed here.
                SQLiteDatabase.deleteDatabase(target);
                DownloadDiagnostics.failure("library_import_open_failed", e);
                throw new ImportFailure("The imported copy could not be opened. Try importing the backup again.");
            }
            return;
        }

        String sqlAsset = personal ? readAsset("web/personal.sql") : readAsset("web/merge.sql");
        String[] steps = sqlAsset.split("\n;;\n");
        stage(personal ? "Transferring reading data" : "Merging libraries",
            "Your existing library will stay intact if the merge cannot finish.");
        db.execSQL("ATTACH DATABASE '" + staged.getPath().replace("'", "''") + "' AS incoming");
        try {
            db.beginTransaction();
            try {
                int done = 0;
                for (String step : steps) {
                    String sql = step.trim();
                    if (!sql.isEmpty()) {
                        stage(personal ? "Transferring reading data" : "Merging libraries",
                            "Step " + (++done) + " of " + steps.length + " · Large steps can take several minutes.");
                        db.execSQL(sql);
                    }
                }
                if (!personal) discardImagePlaceholders(db);
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
        } finally {
            try { db.execSQL("DETACH DATABASE incoming"); } catch (Exception ignored) {}
        }
    }

    private String readAsset(String path) throws IOException {
        try (InputStream in = getAssets().open(path)) {
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            byte[] chunk = new byte[1 << 14];
            int read;
            while ((read = in.read(chunk)) > 0) buf.write(chunk, 0, read);
            return buf.toString("UTF-8");
        }
    }

    /* --------------------------------------------------------------- json */

    private static String[] parseArgs(String json) {
        if (json == null || json.isEmpty()) return new String[0];
        String body = json.trim();
        if (body.startsWith("[")) body = body.substring(1);
        if (body.endsWith("]")) body = body.substring(0, body.length() - 1);
        if (body.trim().isEmpty()) return new String[0];
        // values arrive already JSON-encoded by the page; split on top-level commas
        java.util.List<String> parts = new java.util.ArrayList<>();
        boolean inString = false;
        boolean escaped = false;
        StringBuilder cur = new StringBuilder();
        for (char ch : body.toCharArray()) {
            if (escaped) { cur.append(ch); escaped = false; continue; }
            if (ch == '\\') { escaped = true; cur.append(ch); continue; }
            if (ch == '"') { inString = !inString; continue; }
            if (ch == ',' && !inString) { parts.add(cur.toString()); cur.setLength(0); continue; }
            cur.append(ch);
        }
        parts.add(cur.toString());
        String[] args = new String[parts.size()];
        for (int i = 0; i < args.length; i++) args[i] = unescape(parts.get(i).trim());
        return args;
    }

    private static String unescape(String s) {
        return s.replace("\\\"", "\"").replace("\\\\", "\\").replace("\\n", "\n").replace("\\t", "\t");
    }

    private static String quote(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (char ch : s.toCharArray()) {
            switch (ch) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
                    else b.append(ch);
            }
        }
        return b.append('"').toString();
    }

}
