package com.noyllopa.pulse;

import android.annotation.SuppressLint;
import android.app.DownloadManager;
import android.content.ClipboardManager;
import android.content.ClipData;
import android.view.ContextMenu;
import android.view.MotionEvent;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.util.Log;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.google.android.material.dialog.MaterialAlertDialogBuilder;

import org.json.JSONArray;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 在 WebView 中加载微博移动版。
 *
 * 应用使用 DayNight 主题，网页深色样式由 WebView 自动加深和 dark_fix.js 共同处理。
 * configureSystemBars() 通过内边距避开状态栏、导航栏和键盘，宽屏布局由 theme.js 调整。
 *
 * http/https 链接在应用内打开，自定义协议统一拦截，避免跳转到外部浏览器。
 */
public class MainActivity extends AppCompatActivity {

    private static final String TAG = "pulse";

    private static final String HOME_URL = "https://m.weibo.cn/";
    private static final String LOGIN_URL = "https://passport.weibo.cn/signin/login";

    /** 页面中的消息对象名，bridge.js 用它转发 window.BwNative 的调用 */
    private static final String BRIDGE_OBJECT = "BwBridge";
    /**
     * 允许调用原生功能的页面来源。外部链接也在同一个 WebView 中打开，
     * 因此只向微博和新浪域名开放桥接，防止第三方页面清除 Cookie、保存文件或修改手势区域。
     * 通配符不包含主域名，所以两种形式都要列出。
     */
    private static final Set<String> BRIDGE_ORIGINS = new HashSet<>(Arrays.asList(
            "https://weibo.cn", "https://*.weibo.cn",
            "https://weibo.com", "https://*.weibo.com",
            "https://sina.com.cn", "https://*.sina.com.cn",
            "https://sina.cn", "https://*.sina.cn"));
    private static final Pattern BRIDGE_HOST =
            Pattern.compile("^(.+\\.)?(weibo\\.(cn|com)|sina\\.com\\.cn|sina\\.cn)$",
                    Pattern.CASE_INSENSITIVE);

    /**
     * 拦截广告子资源，不拦截主文档。
     *
     * /status/baiduad 和 /status/banner 提供广告配置，cpro.baidustatic.com 加载广告内容。
     * 按域名和路径段精确匹配，避免链接查询参数里出现这些字符串时被误拦截。
     */
    private static final byte[] EMPTY_JSON_BODY = "{}".getBytes(StandardCharsets.UTF_8);
    private static final byte[] EMPTY_JS_BODY = new byte[0];

    private WebView webView;
    private SwipeRefreshLayout swipeRefresh;
    /** 页面调用原生功能的入口，两种连接方式共用此实现 */
    private NativeBridge bridge;
    /** true 表示使用带来源白名单的消息通道；false 表示使用旧版 JS 接口，由 fromPage 校验来源 */
    private boolean bridgeViaMessage;
    /** 分组弹层展开时禁用下拉刷新 */
    private boolean groupDropOpen = false;
    /** 看图器打开时，返回键先关闭看图器 */
    private boolean galleryOpen = false;
    /** 撰写、转发和讨论页不使用文档滚动，下拉手势交给页面处理 */
    private boolean editorOpen = false;
    /**
     * 表情面板需要从系统返回手势中排除的区域，使用 WebView 视图坐标。
     * 面板靠近屏幕左缘，从该区域开始的右滑容易被系统识别为返回。
     * nav.js 在面板打开、关闭或位置变化时通过 setPanelGesture 更新此区域。
     */
    private final Rect panelGestureRect = new Rect();
    private boolean panelGesture = false;
    /**
     * 当前手势是否从表情面板开始。如果是，本次手势不交给下拉刷新，
     * 避免外层控件中断面板的横向翻页。手指抬起或取消后恢复。
     */
    private boolean panelYield = false;
    /**
     * 视频浮层或看图器是否打开。打开时将系统栏区域改为黑色，
     * 避免系统栏与全屏内容之间出现其他颜色。状态由 nav.js 通过 setMediaBars 上报。
     */
    private boolean mediaBars = false;
    private ProgressBar progressBar;
    private View errorView;
    private ValueCallback<Uri[]> filePathCallback;
    private volatile String pageBundleLight;
    private volatile String pageBundleDark;
    private final Object bundleLock = new Object();
    private int scriptTokenSeq;
    private int currentScriptToken;
    private FrameLayout fullscreenContainer;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    // 进入全屏前保存屏幕方向，退出时恢复
    private int preFullscreenOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    // 最近操作的视频宽高，用于确定全屏方向
    private int lastVideoW;
    private int lastVideoH;
    private long lastVideoAt;
    private boolean loginSkipped;
    /**
     * 登录失效后分两步处理：先保留 Cookie 并打开登录页，尝试通过 SSO 恢复会话；
     * 如果登录页被重定向回首页，再清除 Cookie 并重新打开登录页。
     * 两步都失败后停止自动跳转，避免反复重定向。
     */
    private boolean loginSoftTried;
    private boolean loginHardTried;
    /** 主动打开登录页时，先完成 SSO，不根据已有 Cookie 立即返回首页 */
    private boolean loginEntry;
    /** 登录流程已进入过登录页，避免刚发起 loadUrl 时被旧页面的历史回调提前清掉 loginEntry */
    private boolean loginLeftEntry;

    // Activity 重建时需要保留的登录状态，键名加前缀，避免与 WebView.saveState 自身的键冲突
    private static final String STATE_LOGIN_SKIPPED = "bw:loginSkipped";
    private static final String STATE_LOGIN_SOFT_TRIED = "bw:loginSoftTried";
    private static final String STATE_LOGIN_HARD_TRIED = "bw:loginHardTried";
    private static final String STATE_LOGIN_ENTRY = "bw:loginEntry";

    private final ActivityResultLauncher<Intent> fileChooserLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                ValueCallback<Uri[]> callback = filePathCallback;
                filePathCallback = null;
                if (callback == null) {
                    return;
                }
                Uri[] uris = pickedUris(result.getResultCode(), result.getData());
                if (uris == null) {
                    // 取消选图时必须返回 null，空数组会被站点视为选择了 0 张图片
                    callback.onReceiveValue(null);
                    return;
                }
                callback.onReceiveValue(uris);
            });

    /**
     * 自行解析选图结果，不调用 {@code FileChooserParams.parseResult}。
     * 部分系统选择器只把 URI 放在 ClipData 中，因此同时检查 ClipData 和 Intent.getData()。
     */
    private static Uri[] pickedUris(int resultCode, Intent data) {
        if (resultCode != RESULT_OK || data == null) {
            return null;
        }
        ClipData clip = data.getClipData();
        if (clip != null) {
            int n = 0;
            for (int i = 0; i < clip.getItemCount(); i++) {
                if (clip.getItemAt(i).getUri() != null) {
                    n++;
                }
            }
            if (n > 0) {
                Uri[] uris = new Uri[n];
                int k = 0;
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) {
                        uris[k++] = u;
                    }
                }
                return uris;
            }
        }
        Uri single = data.getData();
        return single == null ? null : new Uri[]{single};
    }

    /** 分区存储之前（API ≤28）写入公共目录需要先获取写权限，批准后补存这一张 */
    private String[] pendingDownload;    private final ActivityResultLauncher<String> permissionLauncher =
            registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
                String[] job = pendingDownload;
                pendingDownload = null;
                if (granted && job != null) {
                    enqueueDownload(job[0], job[1], job[2], job[3]);
                } else if (!granted) {
                    Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show();
                }
            });

    private static final int MENU_SAVE_IMAGE = 1;
    private static final int MENU_COPY_URL = 2;

    /**
     * 提供长按图片菜单。
     *
     * 使用 WebView 的命中测试结果获取图片地址，不经过页面脚本。
     * 只在看图器中提供保存和复制地址，避免信息流中的长按被误认为保存操作。
     */
    @Override
    public void onCreateContextMenu(ContextMenu menu, View v,
                                    ContextMenu.ContextMenuInfo menuInfo) {
        super.onCreateContextMenu(menu, v, menuInfo);
        if (v != webView) {
            return;
        }
        /* 信息流中的长按用于查看、重播或调整倍速，不提供保存菜单。
           只有看图器中才显示保存和复制地址，避免误触，也避免把视频封面当成媒体文件保存。 */
        if (!galleryOpen) {
            return;
        }
        WebView.HitTestResult hit = webView.getHitTestResult();
        if (hit == null) {
            return;
        }
        int type = hit.getType();
        if (type != WebView.HitTestResult.IMAGE_TYPE
                && type != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE
                && type != WebView.HitTestResult.SRC_ANCHOR_TYPE) {
            return;
        }
        final String url = hit.getExtra();
        if (TextUtils.isEmpty(url) || !url.startsWith("http")) {
            return;
        }
        final boolean image = type != WebView.HitTestResult.SRC_ANCHOR_TYPE;
        if (image) {
            menu.add(0, MENU_SAVE_IMAGE, 0, R.string.menu_save_image)
                    .setOnMenuItemClickListener(item -> {
                        saveWithDownloadManager(url, null, guessType(url));
                        return true;
                    });
        }
        menu.add(0, MENU_COPY_URL, 1, R.string.menu_copy_image_url)
                .setOnMenuItemClickListener(item -> {
                    copyUrl(url);
                    return true;
                });
    }

    private void copyUrl(String url) {
        getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("pulse", url));
        Toast.makeText(this, R.string.menu_copied, Toast.LENGTH_SHORT).show();
    }

    /**
     * 在看图器中长按 live 图时显示保存菜单。
     * WebView 无法从 <video> 的命中结果中取得播放地址，因此由 media_save.js 上报。
     */
    private void showMediaMenu(String url) {
        CharSequence[] items = {getString(R.string.menu_save_media), getString(R.string.menu_copy_image_url)};
        new MaterialAlertDialogBuilder(this)
                .setItems(items, (dialog, which) -> {
                    if (which == 0) {
                        saveMediaUrl(url);
                    } else {
                        copyUrl(url);
                    }
                })
                .show();
    }

    private static String guessType(String url) {
        String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.parse(url).getPath());
        String mime = ext == null ? null
                : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
        return TextUtils.isEmpty(mime) ? "image/jpeg" : mime;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        webView = findViewById(R.id.web_view);
        swipeRefresh = findViewById(R.id.swipe_refresh);
        progressBar = findViewById(R.id.progress_bar);
        errorView = findViewById(R.id.error_view);

        swipeRefresh.setColorSchemeColors(0xFF2563EB);
        swipeRefresh.setOnRefreshListener(this::reloadPage);
        // WebView 被包进卡片容器后，SwipeRefreshLayout 无法自行判断是否滚动到顶部
        swipeRefresh.setOnChildScrollUpCallback((parent, child) -> webView.canScrollVertically(-1));
        yieldRefreshToPanelGesture();

        findViewById(R.id.btn_retry).setOnClickListener(v -> reloadPage());

        /* 注册 WebView 的上下文菜单，使长按图片可以显示保存和复制地址等操作。 */
        registerForContextMenu(webView);

        configureSystemBars();
        configureWebView();
        configureClients();
        configureBackNavigation();
        warmPageBundles();

        if (savedInstanceState != null) {
            loginSkipped = savedInstanceState.getBoolean(STATE_LOGIN_SKIPPED);
            loginSoftTried = savedInstanceState.getBoolean(STATE_LOGIN_SOFT_TRIED);
            loginHardTried = savedInstanceState.getBoolean(STATE_LOGIN_HARD_TRIED);
            loginEntry = savedInstanceState.getBoolean(STATE_LOGIN_ENTRY);
            if (webView.restoreState(savedInstanceState) == null) {
                // 恢复失败（保存的状态里没有可用的浏览记录）时，走首次启动的加载路径
                if (isLoggedIn()) {
                    webView.loadUrl(HOME_URL);
                } else {
                    // 未登录时打开登录页，并记录已尝试保留 Cookie 登录
                    // 如果登录页重定向回首页，下一次直接清除 Cookie
                    loginSoftTried = true;
                    enterLoginPage();
                }
            }
        } else if (isLoggedIn()) {
            webView.loadUrl(HOME_URL);
        } else {
            // 未登录时打开登录页，并记录已尝试保留 Cookie 登录
            // 如果登录页重定向回首页，下一次直接清除 Cookie
            loginSoftTried = true;
            enterLoginPage();
        }
    }

    private boolean isDarkTheme() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    /**
     * 根据系统栏和键盘占用的空间设置内边距，避免网页内容与状态栏、导航栏或键盘重叠。
     */
    private void configureSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        View content = findViewById(R.id.content_holder);
        ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsetsCompat.CONSUMED;
        });
        updateBarAppearance();
    }

    /**
     * 系统栏图标颜色跟随应用主题。视频浮层或看图器打开时，系统栏使用黑色背景和浅色图标。
     */
    private void updateBarAppearance() {
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(!mediaBars && !isDarkTheme());
        controller.setAppearanceLightNavigationBars(!mediaBars && !isDarkTheme());
    }

    /**
     * 视频浮层或看图器打开时，将系统栏区域改为黑色；关闭后恢复页面背景色。
     * 同时修改根视图和窗口颜色，兼容不同 Android 版本的系统栏绘制方式。
     */
    private void applyMediaBars(boolean on) {
        if (mediaBars == on) {
            return;
        }
        mediaBars = on;
        int bg = on ? Color.BLACK : ContextCompat.getColor(this, R.color.app_background);
        View holder = findViewById(R.id.content_holder);
        View root = holder != null && holder.getParent() instanceof View ? (View) holder.getParent() : null;
        if (root != null) {
            root.setBackgroundColor(bg);
        }
        getWindow().setStatusBarColor(bg);
        getWindow().setNavigationBarColor(bg);
        updateBarAppearance();
    }

    /**
     * 私信会话页使用内部容器滚动，WebView 文档本身基本不滚动。
     * 该页面禁用下拉刷新，避免下拉手势被外层刷新控件拦截。
     */
    private static boolean isInnerScrollerPage(String url) {
        if (url == null) {
            return false;
        }
        Uri uri = Uri.parse(url);
        return isWeiboHttpUri(uri) && pathHasPrefix(uri.getPath(), "/message/chat");
    }

    /**
     * 根据页面和弹层状态决定是否启用下拉刷新。
     * 私信会话、分组弹层、看图器和编辑页使用内部滚动或拖动手势，
     * 从表情面板开始的手势也交给页面处理。
     */
    private void syncRefreshGesture() {
        // 看图器、编辑页和表情面板的手势由页面处理，不触发下拉刷新
        swipeRefresh.setEnabled(!isInnerScrollerPage(webView.getUrl()) && !isEditorPage(webView.getUrl())
                && !groupDropOpen && !galleryOpen && !editorOpen && !panelYield);
    }

    /** 起手点（WebView 视图坐标，设备 px）是否位于表情面板矩形内 */
    private boolean touchStartsInPanel(float x, float y) {
        return panelGesture && panelGestureRect.contains(Math.round(x), Math.round(y));
    }

    /**
     * 监听 WebView 上的触摸起点。手势从表情面板开始时，本次不启用下拉刷新；
     * 只观察事件，不拦截页面操作。
     */
    @SuppressLint("ClickableViewAccessibility")
    private void yieldRefreshToPanelGesture() {
        webView.setOnTouchListener((view, ev) -> {
            switch (ev.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    boolean inside = touchStartsInPanel(ev.getX(), ev.getY());
                    if (inside != panelYield) {
                        panelYield = inside;
                        syncRefreshGesture();
                    }
                    break;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    if (panelYield) {
                        panelYield = false;
                        syncRefreshGesture();
                    }
                    break;
                default:
                    break;
            }
            return false;
        });
    }

    /** 撰写页整页为 .m-main 这类固定列布局，文档始终位于 y=0，下拉手势必然触发刷新 */
    private static boolean isEditorPage(String url) {
        if (url == null) {
            return false;
        }
        Uri uri = Uri.parse(url);
        return isWeiboHttpUri(uri) && pathHasPrefix(uri.getPath(), "/compose");
    }

    private static boolean isWeiboHttpUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme();
        String host = uri.getHost();
        return ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                && host != null && BRIDGE_HOST.matcher(host).matches();
    }

    private static boolean pathHasPrefix(String path, String prefix) {
        return path != null && (path.equals(prefix) || path.startsWith(prefix + "/"));
    }

    private static boolean isSubdomainOrSelf(String host, String domain) {
        return host.equals(domain) || host.endsWith("." + domain);
    }

    /**
     * 根据会话 Cookie 初步判断登录状态。SUB 用于本地判断，
     * 最终登录状态仍以页面查询 /api/config 的服务端结果为准。
     */
    private boolean isLoggedIn() {
        String cookie = CookieManager.getInstance().getCookie("https://m.weibo.cn/");
        if (cookie == null) {
            return false;
        }
        for (String pair : cookie.split(";")) {
            String p = pair.trim();
            if (p.startsWith("SUB=") && p.length() > 4) {
                return true;
            }
        }
        return false;
    }

    /**
     * 服务端会话失效后打开登录页。
     * 先保留 Cookie 尝试 SSO；如果仍返回首页，再清除 Cookie。
     * 用户已跳过登录或两步都失败时，不再自动跳转。
     */
    private void redirectToLogin() {
        // 避免同一登录流程重复处理；已尝试保留 Cookie 登录时，下一步清除 Cookie
        if (loginSkipped || loginEntry || isOnLoginPage()) {
            return;
        }
        if (!loginSoftTried) {
            loginSoftTried = true;
            enterLoginPage();
            return;
        }
        if (loginHardTried) {
            return;
        }
        loginHardTried = true;
        CookieManager.getInstance().removeAllCookies(
                ignored -> runOnUiThread(this::enterLoginPage));
    }

    /** 主动打开登录页时，等待 SSO 完成，不根据已有 Cookie 立即返回首页 */
    private void enterLoginPage() {
        loginEntry = true;
        loginLeftEntry = false;
        webView.loadUrl(LOGIN_URL);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        // 登录需要跨域 SSO（weibo.cn / weibo.com / sina.com.cn），必须允许第三方 Cookie
        cookies.setAcceptThirdPartyCookies(webView, true);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        // 跟随系统深色模式：应用主题为深色时，WebView 自动对网页应用算法加深
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, true);
        }

        // 网页调用原生一律通过该带来源校验的通道（见 configureBridge）
        configureBridge();

        // 加载期间 WebView 背景色与主题一致，避免深色模式下启动时出现白屏闪烁
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.web_surface));

        /* 关闭 WebView 自身的边缘光晕：下拉刷新已经由外层 SwipeRefreshLayout 负责，
           再叠加一层 Android 光晕会明显暴露内嵌网页的特征（触顶时还会与刷新指示器冲突）。
           这只会影响过度滚动的绘制，canChildScrollUp() 仍按滚动位置判定，刷新不受影响 */
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        // 仅调试包开放 DevTools,便于用 chrome://inspect 核对注入样式与布局
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        /* 上下文菜单中的“下载图片”最终调用这里。未处理时点击菜单项没有任何反应。
           站点的图片链接是带签名参数的直链，交给系统 DownloadManager 处理，
           进度与完成通知由系统显示，文件保存到相册的 Pictures/ 目录 */
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) ->
                saveWithDownloadManager(url, contentDisposition, mimeType));
    }

    private static boolean isAdUrl(String url) {
        if (url == null) {
            return false;
        }
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
            return false;
        }
        String host = uri.getHost();
        if (host == null) {
            return false;
        }
        host = host.toLowerCase(Locale.ROOT);
        String path = uri.getPath();
        if ("m.weibo.cn".equals(host)) {
            return pathHasPrefix(path, "/status/baiduad") || pathHasPrefix(path, "/status/banner");
        }
        return isSubdomainOrSelf(host, "cpro.baidustatic.com")
                || isSubdomainOrSelf(host, "pos.baidu.com")
                || isSubdomainOrSelf(host, "eclick.baidu.com");
    }

    private static boolean isAdJson(String url) {
        String path = url == null ? null : Uri.parse(url).getPath();
        return path != null && path.startsWith("/status/");
    }

    /** 将文件保存到公共相册或下载目录 */
    private void saveWithDownloadManager(String url, String contentDisposition, String mimeType) {
        // DownloadManager 只接受 http/https，blob:、content:、file: 会在构造时直接抛出异常
        if (TextUtils.isEmpty(url) || !URLUtil.isNetworkUrl(url)) {
            Toast.makeText(this, R.string.download_unsupported, Toast.LENGTH_SHORT).show();
            return;
        }
        String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
        String type = !TextUtils.isEmpty(mimeType) ? mimeType
                : MimeTypeMap.getSingleton().getMimeTypeFromExtension(
                        MimeTypeMap.getFileExtensionFromUrl(name));
        if (TextUtils.isEmpty(type)) {
            type = "application/octet-stream";
        }
        // 图片保存到相册目录，其余保存到“下载”
        String dir = type.startsWith("image/")
                ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && ContextCompat.checkSelfPermission(this,
                android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            // 分区存储之前，写入公共目录需要运行时权限；先申请权限，用户批准后再保存这一张
            pendingDownload = new String[]{url, name, type, dir};
            permissionLauncher.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE);
            return;
        }
        enqueueDownload(url, name, type, dir);
    }

    /**
     * 看图器中的视频 / live 图保存。
     *
     * live 图的直链形如 {@code video.weibo.com/media/play?livephoto=<编码后的 .mov>}，
     * 路径本身没有扩展名，因此文件名与 MIME 根据里层文件名推断，再交给现有的保存通道。
     */
    private void saveMediaUrl(String url) {
        if (TextUtils.isEmpty(url) || !url.startsWith("http")) {
            Toast.makeText(this, R.string.download_unsupported, Toast.LENGTH_SHORT).show();
            return;
        }
        int i = url.indexOf("livephoto=");
        String src = i >= 0 ? Uri.decode(url.substring(i + "livephoto=".length())) : url;
        String name = Uri.parse(src).getLastPathSegment();
        String ext = MimeTypeMap.getFileExtensionFromUrl(src);
        String mime = TextUtils.isEmpty(ext) ? null
                : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
        if (TextUtils.isEmpty(mime)) {
            mime = "video/mp4";
        }
        if (TextUtils.isEmpty(name)) {
            name = "pulse-" + System.currentTimeMillis();
        }
        saveWithDownloadManager(url, "attachment; filename=\"" + name + "\"", mime);
    }

    private void enqueueDownload(String url, String name, String mimeType, String dir) {
        try {
            // 构造器也会按 scheme 拒绝（IllegalArgumentException），必须在 try 内调用
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle(name);
            req.setMimeType(mimeType);
            req.addRequestHeader("Referer", HOME_URL);
            String cookie = CookieManager.getInstance().getCookie(url);
            if (!TextUtils.isEmpty(cookie)) {
                req.addRequestHeader("Cookie", cookie);
            }
            req.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            // API 29+ 由分区存储允许写入公共目录；更早版本在上面的权限检查中已获取写权限
            req.setDestinationInExternalPublicDir(dir,
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? "pulse/" + name : name);
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm == null) {
                throw new IllegalStateException("no DownloadManager");
            }
            dm.enqueue(req);
            Toast.makeText(this, getString(R.string.download_started, name),
                    Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Log.w(TAG, "download failed: " + url, e);
            Toast.makeText(this, R.string.download_failed, Toast.LENGTH_SHORT).show();
        }
    }

    /**
     * 配置页面调用原生的通道。
     * 优先使用 AndroidX 消息通道，按来源白名单注入对象，并校验消息来源和主框架。
     * 旧 WebView 不支持时退回 JS 接口，再由 {@link #fromPage} 校验主框架 URL。
     */
    private void configureBridge() {
        bridge = new NativeBridge();
        bridgeViaMessage = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        if (bridgeViaMessage) {
            WebViewCompat.addWebMessageListener(webView, BRIDGE_OBJECT, BRIDGE_ORIGINS,
                    (view, message, sourceOrigin, isMainFrame, reply) -> {
                        // 来源白名单只拦截跨站请求；同源 iframe 仍能获取对象，主框架需要自行判断
                        if (isMainFrame) {
                            dispatchBridge(message.getData());
                        }
                    });
        } else {
            webView.addJavascriptInterface(bridge, "BwNative");
        }
    }

    /** 上行报文是 bridge.js 编码的 JSON 数组：["方法名", 参数…]。无法识别的方法名一律丢弃 */
    private void dispatchBridge(String payload) {
        if (payload == null) {
            return;
        }
        try {
            JSONArray a = new JSONArray(payload);
            switch (a.optString(0, "")) {
                case "toast": bridge.toast(a.optString(1, "")); break;
                case "mediaMenu": bridge.mediaMenu(a.optString(1, "")); break;
                case "setVideoAspect": bridge.setVideoAspect(a.optInt(1), a.optInt(2)); break;
                case "needLogin": bridge.needLogin(); break;
                case "requestLogin": bridge.requestLogin(); break;
                case "setGroupDrop": bridge.setGroupDrop(a.optBoolean(1)); break;
                case "setGalleryOpen": bridge.setGalleryOpen(a.optBoolean(1)); break;
                case "setMediaBars": bridge.setMediaBars(a.optBoolean(1)); break;
                case "setEditorOpen": bridge.setEditorOpen(a.optBoolean(1)); break;
                case "setPanelGesture":
                    bridge.setPanelGesture(a.optInt(1), a.optInt(2), a.optInt(3), a.optInt(4));
                    break;
                default: break;
            }
        } catch (Exception e) {
            Log.w(TAG, "bad bridge message", e);
        }
    }

    private static boolean isAllowedOrigin(String url) {
        if (url == null) {
            return false;
        }
        Uri u = Uri.parse(url);
        String host = u.getHost();
        return "https".equals(u.getScheme()) && host != null && BRIDGE_HOST.matcher(host).matches();
    }

    /**
     * 统一校验页面调用。消息通道已校验来源和主框架；旧版 JS 接口按主框架 URL 判断。
     * getUrl 必须在 UI 线程读取，因此校验放在 runOnUiThread 中。
     */
    private void fromPage(Runnable action) {
        runOnUiThread(() -> {
            if (bridgeViaMessage || isAllowedOrigin(webView.getUrl())) {
                action.run();
            }
        });
    }

    private void configureClients() {
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String scheme = request.getUrl().getScheme();
                // http/https 一律在应用内加载（包括登录过程的 passport/SSO 跳转）；
                // 自定义协议（intent://、sinaweibo:// 等，登录成功后常用于唤起微博 App）
                // 一律拦截，避免任何跳转到外部浏览器的行为
                return !"http".equals(scheme) && !"https".equals(scheme);
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                errorView.setVisibility(View.GONE);
                progressBar.setVisibility(View.VISIBLE);
                progressBar.setProgress(5);
                // 整页跳转后页面侧的开合状态丢失，原生侧同步恢复默认状态，避免标记卡住后返回键失效
                galleryOpen = false;
                groupDropOpen = false;
                editorOpen = false;
                panelGesture = false;
                panelYield = false;
                applyPanelGesture();
                syncRefreshGesture();
                applyMediaBars(false);
                currentScriptToken = ++scriptTokenSeq;
                injectPageScripts(view);
            }

            /**
             * 站点通过 pushState 切换路由时不会触发 onPageStarted 或 onPageFinished，
             * 因此在这里同步私信会话和编辑页的下拉刷新状态。
             */
            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                // 登录页跳转可能携带包含 m.weibo.cn 的回跳参数，只有离开登录域回到主站后才结束等待
                if (loginEntry) {
                    if (isLoginUrl(url)) {
                        loginLeftEntry = true;
                    } else if (loginLeftEntry && isLoginFlowReturnUrl(url)) {
                        loginEntry = false;
                        CookieManager.getInstance().flush();
                    }
                }
                syncRefreshGesture();
                if (isHomeUrl(url)) repaintHomeView();
            }

            /**
             * 从正文页返回首页后补几次重绘，避免 WebView 保留上一页的部分画面。
             * 这里只触发重绘，不修改网页状态和滚动位置。
             */
            private void repaintHomeView() {
                if (webView == null) return;
                webView.post(webView::invalidate);
                webView.postDelayed(() -> {
                    if (!isFinishing() && !isDestroyed()) webView.invalidate();
                }, 120);
                webView.postDelayed(() -> {
                    if (!isFinishing() && !isDestroyed()) webView.invalidate();
                }, 420);
            }

            private boolean isHomeUrl(String url) {
                if (url == null) return false;
                Uri uri = Uri.parse(url);
                if (!"m.weibo.cn".equals(uri.getHost())) return false;
                String path = uri.getPath();
                return path == null || path.isEmpty() || "/".equals(path) || "/beta".equals(path);
            }

            /**
             * 按域名与路径段拦截广告请求，其他请求交给 WebView 处理。
             * 站点自身的 /status/* 广告接口返回空 JSON，避免回调因 404 进入错误处理。
             */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view,
                                                              WebResourceRequest request) {
                if (!request.isForMainFrame()) {
                    String url = request.getUrl() == null ? null : request.getUrl().toString();
                    if (isAdUrl(url)) {
                        boolean json = isAdJson(url);
                        return new WebResourceResponse(json ? "application/json" : "text/javascript",
                                "utf-8", new ByteArrayInputStream(json ? EMPTY_JSON_BODY : EMPTY_JS_BODY));
                    }
                }
                return null;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                swipeRefresh.setRefreshing(false);
                progressBar.setVisibility(View.GONE);
                syncRefreshGesture();
                if (resetScrollOnFinish) {
                    resetScrollOnFinish = false;
                    view.post(scrollToTop);
                    view.postDelayed(scrollToTop, 400);
                    view.postDelayed(scrollToTop, 900);
                }
                // 已登录却停留在登录页时返回首页；主动进入登录页时先等待 SSO 完成
                if (isLoginUrl(url) && isLoggedIn() && !loginEntry) {
                    view.loadUrl(HOME_URL);
                    return;
                }
                injectPageScripts(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    CharSequence detail = error == null ? null : error.getDescription();
                    showError(detail == null ? null : detail.toString());
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progressBar.setProgress(newProgress);
                progressBar.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            /** 网页视频全屏由原生容器渲染，方向按视频宽高比确定 */
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenContainer != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreenContainer = new FrameLayout(MainActivity.this);
                fullscreenContainer.setBackgroundColor(Color.BLACK);
                fullscreenContainer.addView(view,
                        new FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT));
                ((ViewGroup) getWindow().getDecorView()).addView(
                        fullscreenContainer,
                        new FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT));
                fullscreenCallback = callback;
                // 根据视频方向锁定对应朝向，并允许同侧方向随传感器旋转
                preFullscreenOrientation = getRequestedOrientation();
                setRequestedOrientation(fullscreenOrientation());
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                        .hide(WindowInsetsCompat.Type.systemBars());
            }

            @Override
            public void onHideCustomView() {
                exitFullscreen();
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    fileChooserLauncher.launch(params.createIntent());
                } catch (Exception e) {
                    // 设备上没有可处理该请求的选择器时，完成回调并结束本次上传
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    return true;
                }
                return true;
            }
        });
    }

    private void showError(String detail) {
        TextView desc = errorView.findViewById(R.id.error_desc);
        if (detail == null || detail.isEmpty()) {
            desc.setText(R.string.error_desc);
        } else {
            desc.setText(getString(R.string.error_desc_with_detail, detail));
        }
        errorView.setVisibility(View.VISIBLE);
        progressBar.setVisibility(View.GONE);
        swipeRefresh.setRefreshing(false);
    }

    /**
     * 下拉刷新或出错重试后回到页面顶部。
     * WebView 可能恢复 reload 前的滚动位置，因此在加载完成后分几次将滚动位置归零。
     * 不使用 history.scrollRestoration，避免影响从正文返回信息流时恢复原位置。
     */
    private boolean resetScrollOnFinish = false;

    private final Runnable scrollToTop = new Runnable() {
        @Override
        public void run() {
            if (webView != null) {
                webView.evaluateJavascript("try{window.scrollTo(0,0)}catch(e){}", null);
            }
        }
    };

    private void reloadPage() {
        resetScrollOnFinish = true;
        errorView.setVisibility(View.GONE);
        String url = webView.getUrl();
        if (url == null || url.startsWith("about:")) {
            webView.loadUrl(HOME_URL);
        } else {
            webView.reload();
        }
    }

    /** 后台预读并合并注入脚本，避免首次 onPageStarted 在 UI 线程读盘与执行多次 IPC */
    private void warmPageBundles() {
        Thread worker = new Thread(() -> {
            try {
                ensurePageBundles();
            } catch (Exception ignored) { /* 读取失败时在注入处回退重试 */ }
        }, "pulse-asset-bundle");
        worker.setDaemon(true);
        worker.start();
    }

    private void ensurePageBundles() {
        if (pageBundleLight != null && pageBundleDark != null) {
            return;
        }
        synchronized (bundleLock) {
            if (pageBundleLight != null && pageBundleDark != null) {
                return;
            }
            android.content.res.AssetManager am = getApplicationContext().getAssets();
            String bridge = readAsset(am, "bridge.js");
            String clip = readAsset(am, "clip_kind.js");
            String theme = readAsset(am, "theme.js");
            String nav = readAsset(am, "nav.js");
            String darkFix = readAsset(am, "dark_fix.js");
            String seek = readAsset(am, "swipe_seek.js");
            String media = readAsset(am, "media_save.js");
            // bridge 和 clip 必须在最前；dark_fix 保持原先在 nav 之后、播放器脚本之前的顺序
            pageBundleLight = joinScripts(bridge, clip, theme, nav, seek, media);
            pageBundleDark = joinScripts(bridge, clip, theme, nav, darkFix, seek, media);
        }
    }

    /** 每个脚本独立 try/catch，保留原先多次 evaluateJavascript 之间的错误隔离 */
    private static String joinScripts(String... parts) {
        StringBuilder sb = new StringBuilder();
        for (String part : parts) {
            if (part == null || part.isEmpty()) {
                continue;
            }
            sb.append("try{\n").append(part).append("\n}catch(e){}\n");
        }
        return sb.toString();
    }

    /**
     * 注入主题、导航、媒体分类、深色图片修复和播放器增强脚本。
     * onPageStarted 和 onPageFinished 对同一文档共用 token，第二次注入直接跳过主体执行；
     * 若 onPageStarted 落在旧文档上，新文档没有该 token，onPageFinished 会正常注入。
     */
    private void injectPageScripts(WebView view) {
        try {
            ensurePageBundles();
        } catch (Exception ignored) {
            return;
        }
        String body = isDarkTheme() ? pageBundleDark : pageBundleLight;
        if (body == null || body.isEmpty()) {
            return;
        }
        if (currentScriptToken <= 0) {
            currentScriptToken = ++scriptTokenSeq;
        }
        int token = currentScriptToken;
        String script = "window.__bwLoggedIn=" + isLoggedIn()
                + ";if(window.__bwScriptToken!==" + token + "){"
                + body
                + "\nwindow.__bwScriptToken=" + token + ";}";
        view.evaluateJavascript(script, null);
    }

    private static String readAsset(android.content.res.AssetManager am, String name) {
        try (InputStream in = am.open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return "";
        }
    }

    /** 退出网页全屏视频 */
    private void exitFullscreen() {
        if (fullscreenContainer == null) {
            return;
        }
        ViewGroup decor = (ViewGroup) getWindow().getDecorView();
        decor.removeView(fullscreenContainer);
        fullscreenContainer = null;
        setRequestedOrientation(preFullscreenOrientation);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                .show(WindowInsetsCompat.Type.systemBars());
        if (fullscreenCallback != null) {
            fullscreenCallback.onCustomViewHidden();
            fullscreenCallback = null;
        }
    }

    /**
     * 根据视频宽高比确定全屏方向：横屏视频使用横屏，竖屏视频保持竖屏。
     * 视频尺寸由 swipe_seek.js 通过 setVideoAspect 上报；无法取得时默认使用横屏。
     */
    private int fullscreenOrientation() {
        if (lastVideoW > 0 && lastVideoH > 0
                && SystemClock.uptimeMillis() - lastVideoAt < 10_000) {
            return lastVideoW >= lastVideoH
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    : ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT;
        }
        return ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
    }

    /** 页面可调用的原生功能 */
    private class NativeBridge {

        @JavascriptInterface
        public void toast(String message) {
            fromPage(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }

        /**
         * 在看图器中长按 live 图时显示保存菜单。
         * 地址由 media_save.js 上报，用户确认后再保存；普通视频的长按仍用于调整倍速。
         */
        @JavascriptInterface
        public void mediaMenu(final String url) {
            fromPage(() -> showMediaMenu(url));
        }

        /**
         * 页面在按下播放器或读取到视频元数据时上报宽高比。
         * 字段在 UI 线程读写，供 fullscreenOrientation 使用。
         */
        @JavascriptInterface
        public void setVideoAspect(int w, int h) {
            fromPage(() -> {
                lastVideoW = Math.max(0, w);
                lastVideoH = Math.max(0, h);
                lastVideoAt = SystemClock.uptimeMillis();
            });
        }

        /** 页面脚本查询到服务端登录态为“未登录”时回调，由原生决定跳转登录页 */
        @JavascriptInterface
        public void needLogin() {
            fromPage(MainActivity.this::redirectToLogin);
        }

        /**
         * 用户主动打开需要登录的入口时，直接进入登录页，
         * 不受之前跳过登录或自动处理次数的限制。
         */
        @JavascriptInterface
        public void requestLogin() {
            fromPage(() -> {
                loginSkipped = false;
                loginSoftTried = false;
                loginHardTried = false;
                redirectToLogin();
            });
        }

        /** 首页分组下拉的展开/收起：展开时把手势交给弹层自身的滚动 */
        @JavascriptInterface
        public void setGroupDrop(final boolean open) {
            fromPage(() -> {
                if (groupDropOpen == open) {
                    return;
                }
                groupDropOpen = open;
                syncRefreshGesture();
            });
        }

        /**
         * 同步看图器的开合状态。看图器不会产生历史记录，
         * 因此原生返回操作需要先通知页面关闭浮层。
         */
        @JavascriptInterface
        public void setGalleryOpen(final boolean open) {
            fromPage(() -> {
                if (galleryOpen == open) {
                    return;
                }
                galleryOpen = open;
                syncRefreshGesture();
            });
        }

        /**
         * 视频浮层或看图器打开时，将系统栏区域改为黑色。
         * 该状态同时用于系统栏样式，不与返回键和长按菜单共用一个标记。
         */
        @JavascriptInterface
        public void setMediaBars(final boolean on) {
            fromPage(() -> applyMediaBars(on));
        }

        /**
         * 同步撰写、转发和讨论页的开合状态。
         * SPA 路由变化不会触发原生页面回调，因此由页面脚本上报。
         */
        @JavascriptInterface
        public void setEditorOpen(final boolean open) {
            fromPage(() -> {
                if (editorOpen == open) {
                    return;
                }
                editorOpen = open;
                syncRefreshGesture();
            });
        }

        /**
         * 更新表情面板的视口矩形，并将该区域从系统返回手势中排除。
         * 宽高为 0 表示面板已关闭。页面只在矩形变化时上报。
         */
        @JavascriptInterface
        public void setPanelGesture(final int x, final int y, final int w, final int h) {
            fromPage(() -> {
                if (w <= 0 || h <= 0) {
                    if (!panelGesture) {
                        return;
                    }
                    panelGesture = false;
                    applyPanelGesture();
                    return;
                }
                float d = getResources().getDisplayMetrics().density;
                Rect r = new Rect(Math.round(x * d), Math.round(y * d),
                        Math.round((x + w) * d), Math.round((y + h) * d));
                if (panelGesture && r.equals(panelGestureRect)) {
                    return;
                }
                panelGestureRect.set(r);
                panelGesture = true;
                applyPanelGesture();
            });
        }
    }

    /** 将面板的 CSS 像素坐标换算为 WebView 视图坐标，再更新系统手势排除区 */
    private void applyPanelGesture() {
        if (Build.VERSION.SDK_INT < 29 || webView == null) {
            return;
        }
        webView.setSystemGestureExclusionRects(panelGesture
                ? java.util.Collections.singletonList(panelGestureRect)
                : java.util.Collections.emptyList());
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (fullscreenContainer != null) {
                    exitFullscreen(); // 先退出全屏视频
                } else if (galleryOpen) {
                    // 看图器是 DOM 浮层、不产生历史记录：返回时先关闭它，不直接离开当前页
                    webView.evaluateJavascript(
                            "try{window.__bwCloseGallery&&window.__bwCloseGallery()}catch(e){}", null);
                } else if (webView.canGoBack()) {
                    // 从登录页返回时记录跳过状态，避免页面立即再次打开登录页
                    if (isOnLoginPage()) {
                        loginSkipped = true;
                        loginEntry = false;
                    }
                    webView.goBack();
                } else if (isOnLoginPage()) {
                    // 未登录暂不登录：允许返回信息流浏览
                    loginSkipped = true;
                    loginEntry = false;
                    webView.loadUrl(HOME_URL);
                } else {
                    finish();
                }
            }
        });
    }

    private boolean isOnLoginPage() {
        return isLoginUrl(webView.getUrl());
    }

    /** 按域名与路径判断登录页，不因为其他 URL 的查询参数含 passport 或 /sso/signin 而误判 */
    private static boolean isLoginUrl(String url) {
        if (url == null) {
            return false;
        }
        Uri uri = Uri.parse(url);
        if (!isWeiboHttpUri(uri)) {
            return false;
        }
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        if (host.equals("passport.weibo.cn") || host.equals("passport.weibo.com")
                || host.equals("login.sina.com.cn")) {
            return true;
        }
        String path = uri.getPath();
        return path != null && path.startsWith("/sso/signin");
    }

    /** 登录回跳的完成标志：回到 m.weibo.cn 主站页面且不在 SSO/登录中转路径上 */
    private static boolean isLoginFlowReturnUrl(String url) {
        if (url == null) {
            return false;
        }
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (!"m.weibo.cn".equalsIgnoreCase(uri.getHost())
                || !("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))) {
            return false;
        }
        String path = uri.getPath();
        return path == null || (!path.startsWith("/sso")
                && !pathHasPrefix(path, "/login") && !pathHasPrefix(path, "/signin"));
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
        // 深浅色切换会重建 Activity，保存登录相关标记，避免重复跳转或重新登录
        outState.putBoolean(STATE_LOGIN_SKIPPED, loginSkipped);
        outState.putBoolean(STATE_LOGIN_SOFT_TRIED, loginSoftTried);
        outState.putBoolean(STATE_LOGIN_HARD_TRIED, loginHardTried);
        outState.putBoolean(STATE_LOGIN_ENTRY, loginEntry);
    }

    @Override
    protected void onPause() {
        // Cookie 异步写入磁盘，进入后台时再执行一次，避免进程回收后丢失登录会话
        CookieManager.getInstance().flush();
        webView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override
    protected void onDestroy() {
        // 从最近任务列表移除时 onPause 不一定执行，这里再补充一次
        CookieManager.getInstance().flush();
        if (filePathCallback != null) {
            ValueCallback<Uri[]> cb = filePathCallback;
            filePathCallback = null;
            cb.onReceiveValue(null);
        }
        if (webView != null) {
            webView.removeCallbacks(scrollToTop);
            webView.stopLoading();
            if (fullscreenContainer != null) {
                ((ViewGroup) getWindow().getDecorView()).removeView(fullscreenContainer);
                fullscreenContainer = null;
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                if (fullscreenCallback != null) {
                    try {
                        fullscreenCallback.onCustomViewHidden();
                    } catch (Exception ignored) { /* 销毁阶段忽略播放器回调异常 */ }
                    fullscreenCallback = null;
                }
            }
            ViewGroup parent = webView.getParent() instanceof ViewGroup
                    ? (ViewGroup) webView.getParent() : null;
            if (parent != null) {
                parent.removeView(webView);
            }
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.destroy();
        }
        super.onDestroy();
    }
}
