package org.fanfolio;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

/** Fixed-memory streaming for document providers, including pipes of unknown size. */
final class LibraryTransfer {
    private LibraryTransfer() {}

    interface Progress { void update(long bytes, long total); }

    static String size(long bytes) {
        if (bytes >= 1_000_000_000L) return String.format(Locale.getDefault(), "%.2f GB", bytes / 1e9);
        if (bytes >= 1_000_000L) return String.format(Locale.getDefault(), "%.1f MB", bytes / 1e6);
        return String.format(Locale.getDefault(), "%,d KB", (bytes + 999) / 1000);
    }

    static final class NoSpace extends IOException {
        NoSpace(long bytes, long available) {
            super("The backup is " + size(bytes) + " and this device has " + size(available)
                + " free. Free up space for the copy and some extra space for database updates, then try again.");
        }
    }

    static long copy(InputStream in, OutputStream out, long total, long available,
                     Progress progress) throws IOException {
        if (in == null || out == null) throw new IOException("Document unavailable");
        if (total > 0 && available >= 0 && total > available) throw new NoSpace(total, available);
        byte[] buffer = new byte[256 * 1024];
        long bytes = 0;
        long last = System.nanoTime();
        progress.update(0, total);
        for (int n; (n = in.read(buffer)) != -1;) {
            if (n == 0) throw new EOFException("Provider stopped");
            out.write(buffer, 0, n);
            bytes += n;
            long now = System.nanoTime();
            if (now - last >= 250_000_000L) {
                progress.update(bytes, total);
                last = now;
            }
        }
        if (bytes == 0 || (total > 0 && bytes != total)) throw new EOFException("Incomplete document");
        out.flush();
        progress.update(bytes, total);
        return bytes;
    }
}
