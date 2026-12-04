package de.schulealsstaat.portal;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.InputStream;
import java.util.Collections;
import java.util.List;

public final class LocalRosterActivity extends Activity {
    private static final int UNLOCK = 601;
    private static final int PICK_TRANSFER = 602;
    private static final int CONFIRM_IMPORT = 603;
    private static final int MAX_RESULTS = 20;

    private LocalRoster roster;
    private LinearLayout content;
    private TextView results;
    private final StringBuilder search = new StringBuilder();
    private TextView queryLabel;
    private List<LocalRoster.Entry> entries = Collections.emptyList();
    private Uri pendingImport;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        roster = new LocalRoster(getNoBackupFilesDir());
        ScrollView scroll = new ScrollView(this);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(20 * getResources().getDisplayMetrics().density);
        content.setPadding(padding, padding, padding, padding);
        scroll.addView(content);
        if (Build.VERSION.SDK_INT >= 30) {
            scroll.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        scroll.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        setContentView(scroll);
        showLocked(null);
    }

    private void showLocked(String message) {
        entries = Collections.emptyList();
        results = null;
        queryLabel = null;
        search.setLength(0);
        content.removeAllViews();
        label("Lokale Bürgerzuordnung");
        if (message != null) label(message);
        button("Mit Gerätesperre öffnen", () -> authenticate(UNLOCK));
    }

    private void authenticate(int request) {
        KeyguardManager keyguard = getSystemService(KeyguardManager.class);
        Intent intent = keyguard.createConfirmDeviceCredentialIntent(
                "Lokale Bürgerzuordnung", "Bestätige die Sperre dieses Geräts.");
        if (intent == null) {
            pendingImport = null;
            showLocked("Für die lokale Zuordnung ist eine sichere Gerätesperre erforderlich.");
            return;
        }
        startActivityForResult(intent, request);
    }

    @Override
    protected void onStop() {
        showLocked(null);
        super.onStop();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_TRANSFER) {
            Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
            if (uri == null) return;
            if (!"content".equals(uri.getScheme())
                    || !"com.android.externalstorage.documents".equals(uri.getAuthority())) {
                showLocked("Bitte wähle die verschlüsselte Datei im lokalen Gerätespeicher.");
                return;
            }
            pendingImport = uri;
            authenticate(CONFIRM_IMPORT);
            return;
        }
        if (request != UNLOCK && request != CONFIRM_IMPORT) return;
        Uri source = pendingImport;
        pendingImport = null;
        if (result != RESULT_OK) {
            showLocked("Gerätebestätigung abgebrochen.");
            return;
        }
        try {
            if (request == CONFIRM_IMPORT && source != null) {
                try (InputStream input = getContentResolver().openInputStream(source)) {
                    if (input == null) throw new IllegalArgumentException("Unreadable transfer");
                    showSearch(roster.importOnce(input));
                }
            } else if (roster.exists()) {
                showSearch(roster.open());
            } else {
                showEnrollment(roster.enrollmentKey());
            }
        } catch (Exception ignored) {
            showLocked("Die Zuordnung konnte nicht geöffnet oder importiert werden.");
        }
    }

    private void showEnrollment(String publicKey) {
        content.removeAllViews();
        label("Dieses Gerät enthält noch keine Zuordnung.");
        label("Prüfe den Geräteschlüssel beim autorisierten Offline-Import.");
        button("Öffentlichen Geräteschlüssel kopieren", () -> {
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            clipboard.setPrimaryClip(ClipData.newPlainText("Öffentlicher Geräteschlüssel", publicKey));
        });
        button("Verschlüsselte Zuordnung importieren", () -> {
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/octet-stream")
                    .putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            try {
                startActivityForResult(pick, PICK_TRANSFER);
            } catch (ActivityNotFoundException ignored) {
                showLocked("Auf diesem Gerät ist keine lokale Dateiauswahl verfügbar.");
            }
        });
    }

    private void showSearch(List<LocalRoster.Entry> opened) {
        entries = opened;
        content.removeAllViews();
        label("Lokale Bürgerzuordnung");
        label(opened.size() + " Zuordnungen auf diesem Gerät");
        button("Sperren", () -> showLocked(null));
        queryLabel = label("Name oder Bürgerkennung");
        // The local keypad keeps the query out of third-party input methods.
        for (String keys : new String[]{"1234567890", "QWERTZUIOP", "ASDFGHJKL", "YXCVBNM-"}) {
            LinearLayout row = new LinearLayout(this);
            content.addView(row);
            for (int index = 0; index < keys.length(); index++) {
                String value = keys.substring(index, index + 1);
                searchKey(row, value, () -> appendQuery(value));
            }
        }
        LinearLayout controls = new LinearLayout(this);
        content.addView(controls);
        searchKey(controls, "Leerzeichen", () -> appendQuery(" "));
        searchKey(controls, "Letztes Zeichen löschen", () -> {
            if (search.length() > 0) search.setLength(search.length() - 1);
            refreshQuery();
        });
        results = label("");
    }

    private void searchKey(LinearLayout row, String text, Runnable action) {
        Button key = new Button(this);
        key.setText(text);
        key.setTextSize(14);
        key.setMinWidth(0);
        key.setMinimumWidth(0);
        key.setPadding(0, 0, 0, 0);
        key.setOnClickListener(view -> action.run());
        row.addView(key, new LinearLayout.LayoutParams(0, -2, 1));
    }

    private void appendQuery(String value) {
        if (search.length() < 120) search.append(value);
        refreshQuery();
    }

    private void refreshQuery() {
        queryLabel.setText(search.length() == 0 ? "Name oder Bürgerkennung" : search.toString());
        render(LocalRoster.normalize(search.toString().trim()));
    }

    private void render(String query) {
        if (results == null) return;
        if (query.isEmpty()) {
            results.setText("");
            return;
        }
        StringBuilder text = new StringBuilder();
        int count = 0;
        for (LocalRoster.Entry entry : entries) {
            if (!entry.matches(query)) continue;
            if (count++ == MAX_RESULTS) {
                text.append("Bitte grenze die Suche weiter ein.");
                break;
            }
            text.append(entry.firstName).append(' ').append(entry.lastName).append('\n')
                    .append(entry.login).append('\n').append(entry.account).append("\n\n");
        }
        results.setText(count == 0 ? "Keine Zuordnung gefunden." : text.toString());
    }

    private TextView label(String text) {
        TextView label = new TextView(this);
        label.setText(text);
        label.setTextSize(17);
        content.addView(label);
        return label;
    }

    private void button(String text, Runnable action) {
        Button button = new Button(this);
        button.setText(text);
        button.setOnClickListener(view -> action.run());
        content.addView(button);
    }
}
