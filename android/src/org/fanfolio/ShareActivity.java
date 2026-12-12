package org.fanfolio;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.widget.Toast;
import java.util.LinkedHashSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Accept shares without bringing the existing reader task to the front. */
public final class ShareActivity extends Activity {
    private static final Pattern POST = Pattern.compile(
        "(?i)^(?:https?://)?(?:(?:mobile|www)\\.)?(?:twitter|x)\\.com/"
        + "(?:[a-z0-9_]{1,15}|i/web)/status(?:es)?/([1-9][0-9]{0,19})(?:/(?:photo|video)/[0-9]+)?/?(?:[?#].*)?$");

    static LinkedHashSet<String> postIds(String text) {
        LinkedHashSet<String> ids = new LinkedHashSet<>();
        for (String word : text.split("\\s+")) {
            if (word.length() > 2000) continue;
            Matcher match = POST.matcher(word);
            if (match.matches()) ids.add(match.group(1));
        }
        return ids;
    }

    static SharedPreferences inbox(Context context) {
        return context.getSharedPreferences("shared-posts", MODE_PRIVATE);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            Intent share = getIntent();
            if (!Intent.ACTION_SEND.equals(share.getAction())) return;
            CharSequence extra = share.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (extra == null) return;
            String text = extra.toString();
            LinkedHashSet<String> ids = postIds(text);
            if (ids.isEmpty() || !new java.io.File(getFilesDir(), "archive.db").isFile()) {
                startActivity(new Intent(this, MainActivity.class).setAction(Intent.ACTION_SEND)
                    .setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return;
            }
            // Persist before finishing. The worker acknowledges each ID only
            // once the matching Downloads job is stored with the library.
            SharedPreferences.Editor edit = inbox(this).edit();
            long now = System.currentTimeMillis();
            for (String id : ids) edit.putLong(id, now++);
            if (!edit.commit()) {
                Toast.makeText(this, "Could not save the share. Try again.", Toast.LENGTH_SHORT).show();
                return;
            }
            Intent start = new Intent(this, DownloadService.class).setAction(DownloadService.ACTION_START)
                .putExtra(DownloadService.EXTRA_TEXT, "Checking shared posts…");
            try {
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(start);
                else startService(start);
                Toast.makeText(this, ids.size() == 1 ? "Post queued" : ids.size() + " posts queued", Toast.LENGTH_SHORT).show();
            } catch (IllegalStateException | SecurityException refused) {
                Toast.makeText(this, "Saved. Open Fan Folio to start downloads.", Toast.LENGTH_SHORT).show();
            }
        } finally {
            finish();
        }
    }
}
