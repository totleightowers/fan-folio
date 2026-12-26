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
    static void bind(WebView view) { reader = view; }

    @Override public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        String path = request.url().encodedPath();
        if (!path.matches("/works/[12]")) {
            DownloadDiagnostics.event("fixture_unexpected_request");
            throw new IOException("Only the two offline test works are available");
        }
        int number = Integer.parseInt(path.substring(7));
        WebView view = reader;
        File dir = view.getContext().getFilesDir();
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
