package org.fanfolio;

import java.io.*;
import java.util.*;
import java.util.zip.*;
import okhttp3.*;

public class ArchiveHttpCheck {
    static final String URL = "https://archiveofourown.org/works/1?view_full_work=true";
    static final String HTML = "<html>saved chapter</html>";
    static void check(boolean value, String message) { if (!value) throw new AssertionError(message); }
    static Response response(Request request, int code, String encoding, byte[] bytes) {
        Response.Builder builder = new Response.Builder().request(request).protocol(Protocol.HTTP_2)
            .code(code).message("test").header("Content-Type", "text/html; charset=UTF-8")
            .body(ResponseBody.create(bytes, MediaType.get("text/html")));
        if (encoding != null) builder.header("Content-Encoding", encoding);
        return builder.build();
    }
    static class Jar implements ArchiveHttp.Cookies {
        final Map<String, String> values = new HashMap<>(); int updates;
        public String get(String url) { return values.get(url); }
        public void save(String url, List<String> cookies) {
            if (!cookies.isEmpty()) { updates++; values.put(url, cookies.get(0).split(";")[0]); }
        }
    }
    static ArchiveHttp transport(Interceptor exchange, Jar cookies) {
        return new ArchiveHttp(ArchiveHttp.client().newBuilder().addInterceptor(exchange).build(), cookies);
    }
    static byte[] compressed(boolean gzip) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (OutputStream stream = gzip ? new GZIPOutputStream(bytes) : new DeflaterOutputStream(bytes)) {
            stream.write(HTML.getBytes("UTF-8"));
        }
        return bytes.toByteArray();
    }
    public static void main(String[] args) throws Exception {
        OkHttpClient client = ArchiveHttp.client();
        check(client.protocols().contains(Protocol.HTTP_2), "HTTP/2 negotiated by the native client");
        check(client.connectTimeoutMillis() == 20000 && client.readTimeoutMillis() == 20000, "reference timeouts");
        check(!client.followRedirects() && !client.followSslRedirects() && client.retryOnConnectionFailure(), "checked redirects and reference connection recovery");
        Jar delayedJar = new Jar();
        delayedJar.values.put(URL, "session=first");
        ArchiveHttp[] delayed = new ArchiveHttp[1];
        delayed[0] = transport(chain -> {
            check("session=first".equals(chain.request().header("Cookie")), "request started signed in");
            check(delayed[0].beginSignOut() && delayed[0].signingOut(), "immediately signed out");
            check(!delayed[0].beginSignOut(), "only one cookie clear");
            delayedJar.values.clear();
            delayed[0].finishSignOut();
            delayedJar.values.put(URL, "session=second");
            return response(chain.request(), 200, null, new byte[0]).newBuilder()
                .header("Set-Cookie", "session=late").build();
        }, delayedJar);
        delayed[0].get(URL);
        check("session=second".equals(delayedJar.values.get(URL)), "late response cannot restore another account");
        ArchiveHttp clearing = transport(chain -> {
            check(chain.request().header("Cookie") == null, "no credentials while clearing");
            return response(chain.request(), 200, null, new byte[0]).newBuilder()
                .header("Set-Cookie", "session=late").build();
        }, delayedJar);
        clearing.beginSignOut();
        clearing.get(URL);
        check(delayedJar.updates == 0, "no cookie writes during sign-out");
        clearing.finishSignOut();
        check(!clearing.signingOut(), "new sign-in permitted");

        Jar jar = new Jar(); jar.values.put(URL, "session=existing");
        List<String> lookups = new ArrayList<>();
        ArchiveHttp posts = transport(chain -> {
            Request request = chain.request();
            check(request.header("Cookie") == null, "public lookup has no session");
            lookups.add(request.url().host());
            if (request.url().host().equals("api.fxtwitter.com")) {
                String[] pages = {"thread/1437577007462764546", "conversation/123", "conversation/123?cursor=a_B-9"};
                check(request.url().toString().equals("https://api.fxtwitter.com/2/" + pages[lookups.size() - 1]),
                    "thread lookup sends only the requested post ID and optional cursor");
                return response(request, 200, null, "{}".getBytes("UTF-8")).newBuilder()
                    .header("Set-Cookie", "thread=value").build();
            }
            if (request.url().host().equals("publish.x.com")) {
                check("https://x.com/i/status/123".equals(request.url().queryParameter("url")), "only post ID sent");
                return response(request, 200, null, "{}".getBytes("UTF-8")).newBuilder()
                    .header("Set-Cookie", "x=value").build();
            }
            return response(request, 301, null, new byte[0]).newBuilder().header("Location", URL).build();
        }, jar);
        check(posts.postLink("thread:1437577007462764546").text().equals("{}"), "thread read");
        check(posts.postLink("conversation:123").text().equals("{}"), "conversation read");
        check(posts.postLink("conversation:123:a_B-9").text().equals("{}"), "next conversation page");
        check(posts.postLink("post:123").text().equals("{}"), "embed read");
        check(URL.equals(posts.postLink("short:Ab123").location), "short destination returned without following");
        for (String bad : new String[]{"thread:0", "thread:1/other", "thread:1?x", "post:123&url=other", "short:../unsafe", URL,
                "conversation:0", "conversation:123:", "conversation:1:../x", "conversation:1:a&b",
                "conversation:1:" + "a".repeat(4097)}) {
            try { posts.postLink(bad); throw new AssertionError("unexpected post request"); } catch (IOException expected) {}
        }
        check(lookups.equals(Arrays.asList("api.fxtwitter.com", "api.fxtwitter.com", "api.fxtwitter.com",
            "publish.x.com", "t.co")) && jar.updates == 0, "isolated lookups only");
        int[] calls = {0};
        ArchiveHttp http = transport(chain -> {
            calls[0]++;
            Request r = chain.request();
            check(r.header("User-Agent").equals(ArchiveHttp.USER_AGENT), "Chrome Android UA");
            check(r.header("Accept").equals(ArchiveHttp.ACCEPT), "reference Accept");
            check(r.header("Accept-Language").equals("en-US,en;q=0.9"), "reference language");
            check(r.header("Accept-Encoding").equals("gzip, deflate, br"), "reference compression");
            check(r.header("Sec-Fetch-Mode") == null && r.header("Referer") == null, "no invented navigation metadata");
            check(r.header("Cookie").equals(calls[0] == 1 ? "session=existing" : "session=renewed"), "response cookies used on next request");
            return response(r, 200, null, HTML.getBytes("UTF-8")).newBuilder()
                .addHeader("Set-Cookie", "session=renewed; Path=/; Secure").build();
        }, jar);
        check(http.get(URL).text().equals(HTML), "normal page"); http.get(URL);
        check(jar.updates == 2 && calls[0] == 2, "one request per fetch with cookie rotation");
        String[] encodings = {"gzip", "deflate", "br"};
        byte[][] bodies = {compressed(true), compressed(false), Base64.getDecoder().decode(args[0])};
        for (int i = 0; i < encodings.length; i++) {
            final String encoding = encodings[i]; final byte[] bytes = bodies[i];
            ArchiveHttp decoder = transport(c -> response(c.request(), 200, encoding, bytes), new Jar());
            check(decoder.get(URL).text().equals(HTML), encoding + " decoded before parsing");
        }
        calls[0] = 0;
        ArchiveHttp failed = transport(c -> {
            calls[0]++;
            return response(c.request(), 525, null, "origin handshake failed".getBytes("UTF-8"));
        }, new Jar());
        check(failed.get(URL).status == 525 && calls[0] == 1, "525 is preserved without rapid retry");
        calls[0] = 0;
        ArchiveHttp limited = transport(c -> {
            calls[0]++;
            return response(c.request(), 429, null, new byte[0]).newBuilder()
                .header("Retry-After", "1800").header("Set-Cookie", "session=private").build();
        }, new Jar());
        ArchiveHttp.Page limit = limited.get(URL);
        check(limit.status == 429 && "1800".equals(limit.headers.get("Retry-After")) && calls[0] == 1, "rate limit metadata survives");
        check(!limit.headers.containsKey("Set-Cookie"), "cookies never cross the page bridge");
        calls[0] = 0;
        Jar redirects = new Jar();
        ArchiveHttp redirect = transport(c -> {
            calls[0]++;
            if (calls[0] == 1) return response(c.request(), 302, null, new byte[0]).newBuilder()
                .header("Location", URL).header("Set-Cookie", "session=redirected").build();
            check("session=redirected".equals(c.request().header("Cookie")), "redirect sets cookie before follow");
            return response(c.request(), 200, null, HTML.getBytes("UTF-8"));
        }, redirects);
        check(redirect.get(URL).status == 200 && calls[0] == 2, "redirect followed");
        for (String target : new String[]{"https://evilarchiveofourown.org/", "http://archiveofourown.org/", "https://archiveofourown.org:444/", "https://user:pass@archiveofourown.org/"}) {
            calls[0] = 0;
            ArchiveHttp unsafe = transport(c -> {
                calls[0]++;
                return response(c.request(), 302, null, new byte[0]).newBuilder().header("Location", target).build();
            }, new Jar());
            try { unsafe.get(URL); throw new AssertionError("accepted unsafe redirect"); } catch (IOException expected) {}
            check(calls[0] == 1, "unsafe redirect never requested");
        }
        calls[0] = 0;
        ArchiveHttp loop = transport(c -> {
            calls[0]++; return response(c.request(), 302, null, new byte[0]).newBuilder().header("Location", URL).build();
        }, new Jar());
        try { loop.get(URL); throw new AssertionError("unbounded redirects"); } catch (IOException expected) {}
        check(calls[0] == 6, "redirect limit");
        calls[0] = 0;
        ArchiveHttp write = transport(c -> {
            calls[0]++; check(c.request().method().equals("POST"), "form method");
            check(URL.equals(c.request().header("Referer")), "form referer preserved");
            check("https://archiveofourown.org".equals(c.request().header("Origin")), "CSRF origin");
            return response(c.request(), 302, null, new byte[0]).newBuilder().header("Location", "/bookmarks/1").build();
        }, new Jar());
        check(write.post(URL, "notes=synthetic", URL).status == 302 && calls[0] == 1, "POST never replayed on redirect");
        calls[0] = 0;
        ArchiveHttp network = transport(c -> { calls[0]++; throw new IOException("synthetic offline"); }, new Jar());
        try { network.get(URL); throw new AssertionError("missing network error"); } catch (IOException expected) {}
        check(calls[0] == 1, "network errors return to paced caller");
        Jar publicJar = new Jar(); publicJar.values.put(URL, "private=never");
        ArchiveHttp publicHttp = transport(c -> {
            check(c.request().header("Cookie") == null && c.request().header("Referer") == null
                && c.request().header("Authorization") == null, "public recovery has no private headers");
            return response(c.request(), 200, null, HTML.getBytes("UTF-8")).newBuilder().header("Set-Cookie", "foreign=ignored").build();
        }, publicJar);
        for (String url : new String[]{
            "https://archiveofourown.gay/works/123?view_full_work=true&view_adult=true",
            "https://archive.transformativeworks.org/works/123",
            "https://archive.org/wayback/available?url=https%3A%2F%2Farchiveofourown.org%2Fworks%2F123",
            "https://web.archive.org/web/20261001020304id_/http://archiveofourown.org/works/123?view_full_work=true"}) {
            check(publicHttp.getRecovery(url).status == 200, "public work recovery accepted");
        }
        check(publicJar.updates == 0, "recovery response cookies never enter the archive jar");
        for (String url : new String[]{
            "https://archiveofourown.gay/users/private/readings", "https://evil.example/works/123",
            "https://archiveofourown.gay/works/123?token=secret", "http://archiveofourown.gay/works/123",
            "https://user:pass@archiveofourown.gay/works/123",
            "https://archive.org/wayback/available?url=https%3A%2F%2Flocalhost%2Fworks%2F123",
            "https://web.archive.org/web/20261001020304id_/https://evil.example/works/123"}) {
            try { publicHttp.getRecovery(url); throw new AssertionError("accepted unsafe recovery URL"); }
            catch (IOException expected) {}
        }
        int[] publicCalls = {0};
        ArchiveHttp publicRedirect = transport(c -> {
            publicCalls[0]++;
            return response(c.request(), 302, null, new byte[0]).newBuilder().header("Location", URL).build();
        }, publicJar);
        try { publicRedirect.getRecovery("https://archiveofourown.gay/works/123"); throw new AssertionError("escaped recovery host"); }
        catch (IOException expected) {}
        check(publicCalls[0] == 1, "foreign redirect refused before a request");
        System.out.println("Archive HTTP checks passed");
    }
}
