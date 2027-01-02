package org.fanfolio;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.Chronometer;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

/** Lives above the process-owned WebView, including during database open and page reload. */
final class LibraryProgress extends FrameLayout {
    private static final int MINT = 0xffb8e4d0, INK = 0xfff0f0ed, MUTED = 0xffc3cbc8;
    private final TextView title, detail, hint;
    private final ProgressBar bar;
    private final Chronometer timer;
    private final Button dismiss;

    LibraryProgress(Context context) {
        super(context);
        setBackgroundColor(0xff191c1e);
        setClickable(true);
        setFocusableInTouchMode(true);
        setKeepScreenOn(true);
        ScrollView scroll = new ScrollView(context);
        scroll.setFillViewport(true);
        addView(scroll, new LayoutParams(-1, -1));
        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setPadding(dp(26), dp(24), dp(26), dp(24));
        scroll.addView(column, new ScrollView.LayoutParams(-1, -2));
        TextView brand = label(column, 13, MINT, 0);
        brand.setLetterSpacing(.13f);
        brand.setText("FAN FOLIO");
        title = label(column, 26, INK, 15);
        title.setTypeface(Typeface.SERIF);
        title.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        detail = label(column, 16, MUTED, 12);
        bar = new ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(1000);
        bar.setProgressTintList(ColorStateList.valueOf(MINT));
        bar.setIndeterminateTintList(ColorStateList.valueOf(MINT));
        bar.setProgressBackgroundTintList(ColorStateList.valueOf(0xff41504c));
        LinearLayout.LayoutParams track = new LinearLayout.LayoutParams(-1, dp(22));
        track.topMargin = dp(16);
        column.addView(bar, track);
        timer = new Chronometer(context);
        timer.setTextColor(MINT);
        timer.setFormat("Elapsed   %s");
        timer.setBase(SystemClock.elapsedRealtime());
        timer.start();
        column.addView(timer);
        hint = label(column, 14, MUTED, 18);
        hint.setText("Keep Fan Folio open. Large libraries can take several minutes.");
        dismiss = new Button(context);
        dismiss.setAllCaps(false);
        dismiss.setText("Close");
        dismiss.setTextColor(0xff16372c);
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(MINT);
        fill.setCornerRadius(dp(24));
        dismiss.setBackground(fill);
        dismiss.setVisibility(GONE);
        LinearLayout.LayoutParams button = new LinearLayout.LayoutParams(dp(122), dp(48));
        button.topMargin = dp(20);
        column.addView(dismiss, button);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private TextView label(LinearLayout column, int size, int colour, int top) {
        TextView view = new TextView(getContext());
        view.setTextSize(size);
        view.setTextColor(colour);
        view.setPadding(0, dp(top), 0, 0);
        column.addView(view, new LinearLayout.LayoutParams(-1, -2));
        return view;
    }

    @Override protected void onMeasure(int width, int height) {
        int padding = Math.max(0, (MeasureSpec.getSize(width) - dp(500)) / 2);
        setPadding(padding, 0, padding, 0);
        super.onMeasure(width, height);
    }

    void stage(String heading, String message) {
        title.setText(heading);
        detail.setText(message);
        bar.setIndeterminate(true);
    }

    void copying(long bytes, long total) {
        if (total > 0) {
            bar.setIndeterminate(false);
            bar.setProgress((int) Math.min(1000, 1000.0 * bytes / total));
            detail.setText(LibraryTransfer.size(bytes) + " of " + LibraryTransfer.size(total)
                + "   ·   " + bar.getProgress() / 10 + "%");
        } else {
            bar.setIndeterminate(true);
            detail.setText(LibraryTransfer.size(bytes) + " copied");
        }
    }

    void result(String heading, String message, Runnable close) {
        setKeepScreenOn(false);
        timer.stop();
        timer.setVisibility(GONE);
        bar.setVisibility(GONE);
        title.setText(heading);
        detail.setText(message);
        hint.setVisibility(GONE);
        dismiss.setVisibility(VISIBLE);
        dismiss.setOnClickListener(new OnClickListener() {
            @Override public void onClick(View view) { close.run(); }
        });
    }

    void retry(String heading, String why, Runnable reopen) {
        result(heading, why, reopen);
        dismiss.setText("Reopen");
    }

    boolean back() {
        if (dismiss.getVisibility() == View.VISIBLE) dismiss.performClick();
        return true;
    }

    void finish() {
        timer.stop();
        setKeepScreenOn(false);
    }
}
