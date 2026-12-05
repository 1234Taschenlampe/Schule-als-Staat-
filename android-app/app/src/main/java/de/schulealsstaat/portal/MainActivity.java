package de.schulealsstaat.portal;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

public final class MainActivity extends Activity {
    private static final String HOST = "schule-als-staat.schule-als-staat-jfe.workers.dev";
    private static final String ENTRY_URL = "https://" + HOST + "/";
    private static final int CAMERA_REQUEST = 502;
    private static final int IMAGE_REQUEST = 503;
    private static final long LOAD_TIMEOUT_MS = 25_000L;

    private View root;
    private WebView web;
    private View status;
    private View progress;
    private View retry;
    private TextView message;
    private boolean failedLoad;
    private String retryUrl = ENTRY_URL;
    private final Runnable loadTimeout = () -> {
        if (web != null && !failedLoad && status.getVisibility() == View.VISIBLE) {
            showLoadError(R.string.portal_unreachable);
            web.stopLoading();
        }
    };
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest cameraRequest;
    private boolean cameraPermissionInFlight;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        setContentView(R.layout.activity_portal);
        root = findViewById(R.id.portal_root);
        web = findViewById(R.id.portal_web);
        status = findViewById(R.id.portal_status);
        progress = findViewById(R.id.portal_progress);
        retry = findViewById(R.id.portal_retry);
        message = findViewById(R.id.portal_message);
        retry.setOnClickListener(v -> loadPortal(retryUrl));
        findViewById(R.id.local_roster).setOnClickListener(view ->
                startActivity(new Intent(this, LocalRosterActivity.class)));
        // Preserve the portal's bottom navigation and focused form above both the
        // Android system controls and the keyboard, including forced edge-to-edge.
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets safe = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return insets;
            });
            root.requestApplyInsets();
        }
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }

        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setGeolocationEnabled(false);
        settings.setUserAgentString(settings.getUserAgentString() + " SaSAndroid/0.2");
        settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri url = request.getUrl();
                if (isPortal(url)) return false;
                String scheme = url.getScheme();
                // Only deliberate external link taps can leave the portal. Other
                // origins are never allowed to load as the WebView's main frame.
                if (request.hasGesture() && (("https".equals(scheme) && url.getHost() != null)
                        || "mailto".equals(scheme))) {
                    openExternal(url);
                }
                return true;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                if (!failedLoad && isPortal(Uri.parse(url))) {
                    hideStatus();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                    WebResourceError error) {
                if (request.isForMainFrame() && !failedLoad) {
                    rememberRetryUrl(request.getUrl());
                    showLoadError(error.getErrorCode() == ERROR_FAILED_SSL_HANDSHAKE
                            ? R.string.portal_secure_connection_failed : R.string.portal_unreachable);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request,
                    WebResourceResponse error) {
                if (request.isForMainFrame() && !failedLoad) {
                    rememberRetryUrl(request.getUrl());
                    showLoadError(R.string.portal_server_unavailable);
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                // Subresource SSL errors will fail closed without replacing a visible portal.
                if (status.getVisibility() == View.VISIBLE) {
                    showLoadError(R.string.portal_secure_connection_failed);
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> handleWebPermission(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (cameraRequest == request) cameraRequest = null;
            }

            @Override
            public boolean onShowFileChooser(WebView view,
                    ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!hasActivePortalPage() || params.getMode() != FileChooserParams.MODE_OPEN) {
                    callback.onReceiveValue(null);
                    return true;
                }
                if (fileCallback != null) {
                    callback.onReceiveValue(null);
                    return true;
                }
                fileCallback = callback;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("image/*");
                try {
                    startActivityForResult(Intent.createChooser(i, getString(R.string.portal_choose_qr_image)),
                            IMAGE_REQUEST);
                } catch (ActivityNotFoundException e) {
                    finishFileChoice(null);
                }
                return true;
            }
        });

        // Reload a restored official URL. WebView's saved navigation history
        // alone does not reliably repaint after a process has been recreated.
        String restored = savedInstanceState == null ? null : savedInstanceState.getString("portal_url");
        loadPortal(restored);
    }

    private static boolean isPortal(Uri url) {
        return url != null && "https".equalsIgnoreCase(url.getScheme())
                && HOST.equalsIgnoreCase(url.getHost()) && url.getUserInfo() == null
                && (url.getPort() == -1 || url.getPort() == 443);
    }

    private boolean hasActivePortalPage() {
        return web != null && status.getVisibility() == View.GONE && web.getUrl() != null
                && isPortal(Uri.parse(web.getUrl()));
    }

    private void rememberRetryUrl(Uri url) {
        if (isPortal(url)) retryUrl = url.toString();
    }

    private void loadPortal(String url) {
        Uri target = url == null ? null : Uri.parse(url);
        retryUrl = isPortal(target) ? target.toString() : ENTRY_URL;
        failedLoad = false;
        status.setVisibility(View.VISIBLE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        message.setText(R.string.portal_loading);
        progress.setVisibility(View.VISIBLE);
        retry.setVisibility(View.GONE);
        root.removeCallbacks(loadTimeout);
        root.postDelayed(loadTimeout, LOAD_TIMEOUT_MS);
        web.loadUrl(retryUrl);
    }

    private void hideStatus() {
        root.removeCallbacks(loadTimeout);
        status.setVisibility(View.GONE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    private void showLoadError(int text) {
        root.removeCallbacks(loadTimeout);
        failedLoad = true;
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        status.setVisibility(View.VISIBLE);
        progress.setVisibility(View.GONE);
        message.setText(text);
        retry.setVisibility(View.VISIBLE);
    }

    private void handleWebPermission(PermissionRequest request) {
        String[] resources = request.getResources();
        if (!hasActivePortalPage() || !isPortal(request.getOrigin()) || resources.length != 1
                || !PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resources[0])) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else if (cameraPermissionInFlight) {
            request.deny();
        } else {
            cameraRequest = request;
            cameraPermissionInFlight = true;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode,
            String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != CAMERA_REQUEST) return;
        cameraPermissionInFlight = false;
        PermissionRequest request = cameraRequest;
        cameraRequest = null;
        if (request == null) return;
        if (grantResults.length == 1 && grantResults[0] == PackageManager.PERMISSION_GRANTED
                && hasActivePortalPage() && isPortal(request.getOrigin())) {
            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            request.deny();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (requestCode != IMAGE_REQUEST || fileCallback == null) return;
        Uri selected = resultCode == RESULT_OK && result != null ? result.getData() : null;
        if (hasActivePortalPage() && selected != null && "content".equals(selected.getScheme())) {
            try {
                String type = getContentResolver().getType(selected);
                if (type != null && type.startsWith("image/")) {
                    finishFileChoice(new Uri[]{selected});
                    return;
                }
            } catch (RuntimeException ignored) {
                // Invalid or revoked URI. Report cancellation without exposing its contents.
            }
        }
        finishFileChoice(null);
    }

    private void finishFileChoice(Uri[] choice) {
        ValueCallback<Uri[]> callback = fileCallback;
        fileCallback = null;
        if (callback != null) callback.onReceiveValue(choice);
    }

    private void openExternal(Uri target) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, target)
                    .addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException ignored) {
            Toast.makeText(this, R.string.portal_no_handler, Toast.LENGTH_SHORT).show();
        }
    }

    private void navigateBack() {
        if (web != null && web.canGoBack()) {
            failedLoad = false;
            hideStatus();
            web.goBack();
        } else {
            finish();
        }
    }

    @Override
    public void onBackPressed() {
        navigateBack();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        if (hasActivePortalPage()) state.putString("portal_url", web.getUrl());
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onDestroy() {
        root.removeCallbacks(loadTimeout);
        finishFileChoice(null);
        if (cameraRequest != null) cameraRequest.deny();
        if (web != null) {
            web.stopLoading();
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
