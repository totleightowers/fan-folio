package org.fanfolio;

import java.io.*;
import java.util.*;

public final class LibraryTransferCheck {
    private static final long LARGE = 11L * 1024 * 1024 * 1024 + 17;
    private static void check(boolean ok) { if (!ok) throw new AssertionError(); }

    public static void main(String[] args) throws Exception {
        // Logical 11 GiB source and sink. Cross both 32-bit boundaries under
        // a small JVM heap, without storing a multi-gigabyte fixture in CI.
        final long[] remaining = {LARGE}, written = {0}, last = {-1};
        InputStream source = new InputStream() {
            public int read() { throw new AssertionError("single-byte reads"); }
            public int read(byte[] buffer, int at, int length) {
                if (remaining[0] == 0) return -1;
                int n = (int) Math.min(remaining[0], length);
                buffer[at] = (byte)(LARGE - remaining[0]);
                remaining[0] -= n;
                return n;
            }
        };
        OutputStream sink = new OutputStream() {
            public void write(int b) { throw new AssertionError("single-byte writes"); }
            public void write(byte[] buffer, int at, int length) {
                check(buffer[at] == (byte)written[0]);
                written[0] += length;
            }
        };
        long copied = LibraryTransfer.copy(source, sink, LARGE, LARGE + 1, (bytes, total) -> {
            check(total == LARGE && bytes >= last[0] && bytes == written[0]);
            last[0] = bytes;
        });
        check(copied == LARGE && written[0] == LARGE && last[0] == LARGE);
        check(LibraryTransfer.size(copied).endsWith(" GB"));

        // Unknown length, real short reads and byte-for-byte data preservation.
        byte[] original = new byte[1_000_021];
        new Random(42).nextBytes(original);
        ByteArrayOutputStream target = new ByteArrayOutputStream();
        List<Long> progress = new ArrayList<>();
        LibraryTransfer.copy(new ByteArrayInputStream(original) {
            public int read(byte[] b, int off, int n) {
                return super.read(b, off, Math.min(n, 3013));
            }
        }, target, -1, -1, (bytes, total) -> {check(total == -1); progress.add(bytes);});
        check(Arrays.equals(original, target.toByteArray()));
        check(progress.get(0) == 0 && progress.get(progress.size()-1) == original.length);

        target.reset();
        try {
            LibraryTransfer.copy(new ByteArrayInputStream(original), target, LARGE, LARGE-1, (n,t) -> {});
            throw new AssertionError("space check");
        } catch (LibraryTransfer.NoSpace expected) { check(target.size() == 0); }
        try {
            LibraryTransfer.copy(new ByteArrayInputStream(original), target, LARGE, -1, (n,t) -> {});
            throw new AssertionError("truncated copy");
        } catch (EOFException expected) {}
        try {
            LibraryTransfer.copy(new ByteArrayInputStream(new byte[0]), target, -1, -1, (n,t) -> {});
            throw new AssertionError("empty file");
        } catch (EOFException expected) {}
        try {
            LibraryTransfer.copy(new ByteArrayInputStream(original), new OutputStream() {
                public void write(int b) throws IOException { throw new IOException("ENOSPC"); }
            }, -1, -1, (n,t) -> {});
            throw new AssertionError("write failure");
        } catch (IOException expected) { check("ENOSPC".equals(expected.getMessage())); }
    }
}
