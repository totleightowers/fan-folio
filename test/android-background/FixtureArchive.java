package org.fanfolio;

import android.webkit.WebView;
import android.webkit.WebViewRenderProcess;
import java.io.File;
import java.io.IOException;
import okhttp3.Interceptor;
import okhttp3.MediaType;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/** Only compiled into a disposable test build. No sockets, test accounts or real works. */
final class FixtureArchive implements Interceptor {
    private static volatile WebView reader;
    static void bind(WebView view) {
        reader = view;
        File marker = new File(view.getContext().getFilesDir(), "session");
        if (marker.delete()) {
            android.webkit.CookieManager jar = android.webkit.CookieManager.getInstance();
            jar.setCookie("https://archiveofourown.org/", "remember_user_token=fixture; Secure; Path=/; Max-Age=3600");
            jar.flush();
        }
    }

    private Response discovery(Request request, File dir) throws IOException {
        String path = request.url().encodedPath();
        boolean signed = String.valueOf(request.header("Cookie")).contains("remember_user_token=fixture");
        boolean search = path.equals("/works/search");
        boolean offline = new File(dir, "offline").exists();
        DownloadDiagnostics.event("fixture_discovery", "search", search, "signed", signed, "offline", offline);
        boolean linked = path.equals("/works/790");
        if (offline || (!search && !linked && !path.equals("/works/789"))) throw new IOException("Offline fixture");
        if (linked) {
            File proceed = new File(dir, "open-link");
            for (int i = 0; i < 300 && !proceed.exists(); i++) sleep(100);
            if (!proceed.exists()) throw new IOException("Timed out waiting for link progress");
        }
        String body = !signed ? "<p>No results found</p>" : search
            ? "<ol class=\"work index group\"><li id=\"work_789\"><h4 class=\"heading\"><a href=\"/works/789\">Harbour lights</a>"
                + "<a rel=\"author\">Writer</a></h4><dl><dd class=\"chapters\">1/1</dd></dl></li></ol>"
            : "<html><li class=\"share\"><a href=\"/works/789\">Share</a></li>"
                + "<dl class=\"work meta group\"><dd class=\"stats\"><dl><dd class=\"chapters\">1/1</dd></dl></dd></dl>"
                + "<div id=\"workskin\"><h2 class=\"title heading\">Harbour lights</h2>"
                + "<div id=\"chapters\"><div class=\"userstuff\"><p>The keeper lights the lamp.</p></div></div></div></html>";
        if (linked) body = body.replace("/works/789", path).replace("Harbour lights", "Across the water")
            .replace("The keeper lights the lamp.", "The boat heads out.");
        return new Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
            .code(search || signed ? 200 : 401).message("Fixture")
            .body(ResponseBody.create(MediaType.parse("text/html"), body)).build();
    }

    @Override public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        String path = request.url().encodedPath();
        File dir = reader.getContext().getFilesDir();
        if (new File(dir, "discovery").exists()) return discovery(request, dir);
        if (!path.matches("/works/[12]")) {
            DownloadDiagnostics.event("fixture_unexpected_request");
            throw new IOException("Only the two offline test works are available");
        }
        int number = Integer.parseInt(path.substring(7));
        WebView view = reader;
        DownloadDiagnostics.event("fixture_request", "number", number);
        if (number == 1) {
            // Keep the request active until the test has put the reader in the background.
            File proceed = new File(dir, "proceed");
            for (int i = 0; i < 450 && !proceed.exists(); i++) sleep(100);
            if (!proceed.exists()) throw new IOException("Timed out waiting for background");
        } else if (new File(dir, "interrupted").createNewFile()) {
            // Record one intervention across process restarts, before any body is returned.
            if (new File(dir, "renderer").exists()) {
                view.post(new Runnable() { @Override public void run() {
                    WebViewRenderProcess process = view.getWebViewRenderProcess();
                    boolean requested = process != null && process.terminate();
                    DownloadDiagnostics.event("fixture_renderer_termination", "requested", requested);
                }});
                sleep(5000);
            } else {
                DownloadDiagnostics.event("fixture_process_exit");
                android.os.Process.killProcess(android.os.Process.myPid());
                throw new IOException("Test process should have exited");
            }
        }
        String body = "<html><li class=\"share\"><a href=\"" + path + "\">Share</a></li>"
            + "<dl class=\"work meta group\"><dd class=\"stats\"><dl><dd class=\"chapters\">1/1</dd></dl></dd></dl>"
            + "<div id=\"workskin\"><h2 class=\"title heading\">Offline story " + number + "</h2>"
            + "<div id=\"chapters\"><div class=\"userstuff\"><p>Saved chapter " + number + ".</p></div></div></div></html>";
        return new Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
            .header("Content-Type", "text/html; charset=utf-8")
            .body(ResponseBody.create(MediaType.parse("text/html"), body)).build();
    }

    private static void sleep(int ms) throws IOException {
        try { Thread.sleep(ms); }
        catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException(e);
        }
    }
}
