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
 * m.weibo.cn 的 WebView 套壳。
 *
 * 深色模式：应用使用 DayNight 主题与沉浸式系统栏，网页内容使用
 * androidx.webkit 的算法加深，并在深色时注入 assets/dark_fix.js，
 * 为大尺寸透明图片（如微博 logo）添加白色徽章底，避免被反色破坏。
 * 系统栏不再由框架自动避让（部分平板横屏下状态栏为悬浮层），
 * 统一由 configureSystemBars() 以内边距形式让网页避开状态栏/导航栏/键盘。
 * 平板等宽屏设备的布局差异由注入的 theme.js 处理。
 *
 * 所有 http/https 链接一律在应用内打开，自定义协议一律拦截，
 * 登录等流程不会跳转到外部浏览器。
 */
public class MainActivity extends AppCompatActivity {

    private static final String TAG = "pulse";

    private static final String HOME_URL = "https://m.weibo.cn/";
    private static final String LOGIN_URL = "https://passport.weibo.cn/signin/login";

    /** 消息通道在页面中的对象名，bridge.js 按它把 window.BwNative 的调用转换为上行报文 */
    private static final String BRIDGE_OBJECT = "BwBridge";
    /**
     * 可调用原生能力的来源。所有 http/https 链接都在应用内打开（见 shouldOverrideUrlLoading），
     * 因此外部链接也在同一个 WebView 中加载，桥必须只对微博/新浪这一族域名开放，否则第三方页面
     * 可以清除 Cookie 并跳转登录、向相册写入文件、修改手势排除区。
     * 通配符不匹配主域名，两种写法都需要列出；host 判据与 nav.js 的注入白名单同一族。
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
     * 内置广告规则（子资源请求一律拦截，主文档导航不拦截）。
     *
     * 正文页会内联一段百度联盟槽位：`<div class="ad-wrap">` + `cpro/ui/cm.js` +
     * `slotbydup.push({id:'u6731129',container:'_xxxx'})`。实测三层都会发起请求：
     * `m.weibo.cn/status/baiduad`、`m.weibo.cn/status/banner?position=5`（询问服务端
     * “这个位置是否投放”）、`cpro.baidustatic.com/cpro/ui/cm.js`（拉取创意）。
     * 拦截前两个组件后广告组件不会激活，DOM 中只剩一个 0 高的空容器（theme.js 再处理一次）；
     * 拦截第三个作为保底，防止站点更换配置来源后再次出现。
     * wn.pos.baidu.com / eclick 等子域都落在对应前缀内，无需单独列出。
     */
    private static final String[] AD_HOSTS = {
            "m.weibo.cn/status/baiduad",
            "m.weibo.cn/status/banner",
            "cpro.baidustatic.com",
            "pos.baidu.com",
            "eclick.baidu.com",
    };

    private WebView webView;
    private SwipeRefreshLayout swipeRefresh;
    /** 网页调过来的原生能力入口,两条通道共用同一份实现(见 configureBridge) */
    private NativeBridge bridge;
    /** true = 走带来源白名单的消息通道;false = 老 WebView 退回 JS 接口,由 fromPage 自己判来源 */
    private boolean bridgeViaMessage;
    /** 网页 nav.js 报上来的分组弹层展开状态,只在展开期间禁掉下拉刷新 */
    private boolean groupDropOpen = false;
    /** 站点看图器(.pswp 浮层,不产生历史记录)是否开着 —— 返回键要先关它 */
    private boolean galleryOpen = false;
    /** 撰写/转发/讨论这类编辑页:整页不滚文档,下拉刷新要交还手势(见 syncRefreshGesture) */
    private boolean editorOpen = false;
    /**
     * 表情面板打开时从系统返回手势中排除的矩形（WebView 视图坐标，设备 px）。
     * 面板左缘距屏幕边只有 ~6dp，起手偏左的右滑会进入手势导航的返回区：
     * 轻则触发 touchcancel 中断翻页，重则直接触发系统返回退出页面（2026-10-07
     * 实测 x=20 CSS 起手的右滑导致整页导航返回）。矩形由 nav.js 按面板开合上报
     * （见 setPanelGesture）；超过 200dp 的排除区域系统会自动忽略，面板位置在限制范围内。
     */
    private final Rect panelGestureRect = new Rect();
    private boolean panelGesture = false;
    /**
     * 本次手势是否起于表情面板（是则本次手势不交给下拉刷新处理，见 onCreate 中的
     * OnTouchListener）。面板里的横滑只要带 6dp 的竖向分量，外层就会截取整个事件序列：
     * 页面收到 ACTION_CANCEL，站点不会触发 panend，这一半行程没有生效。用户反馈的
     * “左右滑面板偶尔没反应”即此问题（2026-10-07 实测：dy=40 设备 px 即 cancel=1、
     * panend=0、页面不翻页）。此前“连续滑动翻不动”那一轮没有测到，是因为对照手势起止 y 相同，
     * 竖向分量为 0，没有触发这个拦截。按起手点放行，不整块禁用刷新：面板只占屏幕底部一小条。
     */
    private boolean panelYield = false;
    /**
     * 黑底满屏的两层（站点视频浮层 .mwb-layer / 看图器 .pswp）是否打开。
     * 打开时系统栏两条区域需要同步改为黑色：网页被 content_holder 的 padding 放在
     * 状态栏下方，黑屏上方那条区域由原生绘制，不修改会显示一条页面底色（实测深色 17 在 0 上、
     * 浅色 241 在 0 上）。由 nav.js 按这两层的开合上报（见 setMediaBars）。
     */
    private boolean mediaBars = false;
    private ProgressBar progressBar;
    private View errorView;
    private ValueCallback<Uri[]> filePathCallback;
    private String darkFixJs;
    private String bridgeJs;
    private String clipJs;
    private String seekJs;
    private String mediaJs;
    private String themeJs;
    private String navJs;
    private FrameLayout fullscreenContainer;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    // 进入全屏前应用指定的方向，退出时按它恢复（不固定写为 UNSPECIFIED，避免覆盖以后可能添加的锁定）
    private int preFullscreenOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    // 最近一次按到的视频的真实宽高比，全屏方向按此确定（见 NativeBridge#setVideoAspect）
    private int lastVideoW;
    private int lastVideoH;
    private long lastVideoAt;
    private boolean loginSkipped;
    /**
     * 会话失效后的纠正分两个阶段：第一阶段只导航到登录页、保留 Cookie，让 passport 用 SSO
     * 尝试续登（SSO 仍有效时用户无需重新输入密码）；如果被 302 返回首页，说明本地只剩访客会话，
     * 第二阶段清除全部 Cookie 后再进入。两个阶段都尝试过仍回到首页时不再自动跳转，避免循环。
     */
    private boolean loginSoftTried;
    private boolean loginHardTried;
    /** 这一次登录页是由应用主动进入的：首帧先让 passport 完成 SSO，不根据本地 Cookie 弹回首页 */
    private boolean loginEntry;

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
                    // 取消时返回 null，符合文档语义“未发生任何操作”。
                    // 返回空数组会被站点当成“选择了 0 张图片”，撰写页因此提示“图片选择失败”。
                    callback.onReceiveValue(null);
                    return;
                }
                callback.onReceiveValue(uris);
            });

    /**
     * 自行解析选图结果，不调用 {@code FileChooserParams.parseResult}。
     *
     * 实测（系统媒体选择器）：结果为 RESULT_OK，但 URI 只存在于 ClipData 中，
     * {@code Intent.getData()} 为 null，这种情况下 parseResult 返回 0 个文件，
     * 网页 input.files 为空，撰写页没有预览。自行收集 ClipData 后，单张、三张都正常。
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
     * 长按图片的菜单项。
     *
     * WebView 不像 Chrome 那样自带“下载图片”菜单，{@code onCreateContextMenu}
     * 需要应用自行实现，只调用 {@code registerForContextMenu} 时菜单为空。
     * 这里使用平台现成的命中测试（{@link WebView#getHitTestResult()}）获取图片直链，
     * 不经过网页脚本，也不新增 JS 桥。
     */
    @Override
    public void onCreateContextMenu(ContextMenu menu, View v,
                                    ContextMenu.ContextMenuInfo menuInfo) {
        super.onCreateContextMenu(menu, v, menuInfo);
        if (v != webView) {
            return;
        }
        /**
         * 缩略图状态（不在全屏看图中）长按一律不提供下载菜单：信息流卡片上的图片/视频/live 图
         * 长按用途是“放大查看/重播/倍速”，弹出“保存”菜单会把误触当作确认；而且视频与
         * live 图在卡片中就是一个 <video>，命中测试无法获取直链，菜单只能保存封面。
         * 只有看图浮层中（galleryOpen 由 nav.js 上报）才保留该菜单，此时用户意图是保存。
         */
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
     * 看图器中长按 live 图：显示菜单，不直接保存。
     *
     * live 图是一个 &lt;video&gt;，WebView 的命中测试无法提供可用类型
     * （IMAGE_TYPE 获取不到播放直链），因此直链由 media_save.js 上报；
     * 菜单项与图片长按菜单使用同一组文字（下载 / 复制地址）。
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

        /* 长按图片需要支持“下载图片”。WebView 的上下文菜单（下载图片 / 复制图片地址 / 打开图片）
           默认无效：View.showContextMenu() 在未注册菜单时直接返回 false，
           因此长按图片没有任何反应。注册后 Chromium 会按命中类型（HIT_TEST 的
           SRC_IMAGE_ANCHOR_TYPE / IMAGE_ANCHOR_TYPE）自动填充菜单项，不另写一套长按逻辑。 */
        registerForContextMenu(webView);

        configureSystemBars();
        configureWebView();
        configureClients();
        configureBackNavigation();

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
                    // 未登录：直接进入登录界面。首屏已位于登录页，第一档计为已使用；
                    // 若被 302 返回首页，下一次自动纠正直接执行“清除 Cookie”阶段
                    loginSoftTried = true;
                    enterLoginPage();
                }
            }
        } else if (isLoggedIn()) {
            webView.loadUrl(HOME_URL);
        } else {
            // 未登录：直接进入登录界面。首屏已位于登录页，软档计为已使用；
            // 若被 302 返回首页，下一次自动纠正直接执行“清除 Cookie”阶段
            loginSoftTried = true;
            enterLoginPage();
        }
    }

    private boolean isDarkTheme() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    /**
     * 自行按系统栏内边距避让：部分设备（尤其平板横屏）状态栏为悬浮层，
     * 框架不会把网页内容下移，导致顶栏 logo 与状态栏重叠。
     * 键盘弹出时同样通过底部内边距收缩 WebView，实现 adjustResize 的效果。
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

    /** 系统栏图标深浅跟随应用主题（状态栏透明后只能通过 appearance 控制）；
     *  黑底两层打开时整条区域为黑色，图标一律改为浅色，见 applyMediaBars */
    private void updateBarAppearance() {
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(!mediaBars && !isDarkTheme());
        controller.setAppearanceLightNavigationBars(!mediaBars && !isDarkTheme());
    }

    /**
     * 将系统栏两条区域改为黑色（视频层/看图器打开时）或恢复为页面底色。
     * 两处都要设置：API 35 起窗口自身的 statusBarColor 对 edge-to-edge 应用不再生效，
     * 实际显示的是布局根 View 的背景（它位于 content_holder 让出的 padding 下方）；
     * 而 API 29~34 上窗口设置的仍会覆盖在上面，所以两处一起修改，避免只在部分设备上有效。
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
     * 私信会话页的滚动条不在文档上：实测 /message/chat 的 document 为
     * scrollHeight 858 / clientHeight 838（基本不滚动），真正的历史列表在内部容器
     * div.main-wrap（overflow-y:scroll、1270/658）。而 SwipeRefreshLayout 的
     * canChildScrollUp 使用 webView.canScrollVertically(-1)，只检查文档位置，
     * 这类页面始终判定为“已在顶部”，因此每次下拉都被刷新手势拦截，聊天记录无法滚动
     * （实测一次系统级下拉直接触发了 reload）。会话页的“刷新”本身也没有语义
     * （新消息会自行推送），因此该路由关闭下拉刷新，离开时恢复。
     */
    private static boolean isInnerScrollerPage(String url) {
        return url != null && url.contains("/message/chat");
    }

    /**
     * 首页分组下拉展开期间也要让出该手势：弹层是 position:fixed 的内部滚动列表，文档始终
     * 位于 y=0，因此 canChildScrollUp 恒为「已在顶部」。用户在弹层中向上翻回列表头时手指
     * 实际向下拖动，正好触发下拉刷新（实测手势被拦截、弹层无法滚回，还触发了 reload）。
     * 两个条件需同时判断：离开弹层时不能把 /message/chat 那条规则一并解除。
     */
    private void syncRefreshGesture() {
        // 看图浮层打开时同样禁用下拉刷新：它覆盖整屏，向下拖动是在拖动图片，不是刷新
        // 编辑页（/compose 及其转发/讨论变体）同理：文档不滚动，滚动的是卡片自身
        // panelYield：本次手势起于表情面板，本次交由页面处理（见 onCreate 的 OnTouchListener）
        swipeRefresh.setEnabled(!isInnerScrollerPage(webView.getUrl()) && !isEditorPage(webView.getUrl())
                && !groupDropOpen && !galleryOpen && !editorOpen && !panelYield);
    }

    /** 起手点（WebView 视图坐标，设备 px）是否位于表情面板矩形内 */
    private boolean touchStartsInPanel(float x, float y) {
        return panelGesture && panelGestureRect.contains(Math.round(x), Math.round(y));
    }

    /**
     * 起手落在表情面板内的手势，不交给下拉刷新处理（见 panelYield）。
     * 监听挂在 **WebView** 上而不是外层容器上：ViewGroup 在子视图消费 ACTION_DOWN 时
     * 不会经过 View.dispatchTouchEvent，挂在 SwipeRefreshLayout 上的监听收不到这一帧
     * （实测挂上后 DOWN 一次都没有进入）。WebView 本身不设置 OnTouchListener，这里只做
     * 观察不拦截（返回 false），坐标与 panelGestureRect 处于同一坐标系，无需换算。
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
        return url != null && url.contains("/compose");
    }

    /**
     * 通过会话 Cookie 判断微博登录态。只认 SUB：MLOGIN 更接近页面标记，有效时间比会话长，
     * 只有 MLOGIN=1 时首屏会先进入首页、再由 /api/config 纠正，多一次闪动；
     * 访客 SUB 也可能满足长度条件，因此服务端口径仍以 /api/config 为准。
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
     * 保底处理：本地 Cookie 判定为已登录、但服务端会话实际已失效时，
     * 由页面脚本查询 /api/config 后回调，本次会话内纠正到登录页
     * （用户按返回键跳过后不再强制）。
     *
     * 第一阶段不清除 Cookie：passport 可以使用残留的 SSO 会话直接续登，
     * 用户无需重新输入账号密码；只有登录页被 302 返回首页（本地只剩访客会话、
     * 登录界面无法停留）时，才执行第二阶段清除全部 Cookie 后重新进入。
     * 两个阶段都尝试过仍回到首页时不再自动跳转，下一次由用户主动点击“我的”触发。
     */
    private void redirectToLogin() {
        // loginEntry：登录页已经推送（或正在跳转），避免同一流程中的第二次回调
        // 跳过软档直接清除 Cookie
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

    /** 主动进入登录页：记录本次操作，首帧不被 onPageFinished 的 Cookie 自动纠正逻辑弹回首页 */
    private void enterLoginPage() {
        loginEntry = true;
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
        String u = url.toLowerCase(Locale.ROOT);
        for (String ad : AD_HOSTS) {
            if (u.contains(ad)) {
                return true;
            }
        }
        return false;
    }

    /** 使用系统 DownloadManager 将网页文件保存到公共目录（相册 / 下载） */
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
     * 页面调用原生的通道。
     *
     * {@code addJavascriptInterface} 把对象暴露给**所有框架、所有来源**：外部链接也在
     * 同一个 WebView 中打开，那个页面同样可以调用 requestLogin（清除 Cookie）、mediaMenu（向相册写
     * 文件）、setPanelGesture（修改系统手势排除区）。因此优先使用 AndroidX 的消息通道，
     * 它按来源白名单注入对象，每条消息都携带来源与是否主框架。
     * 旧 WebView 不支持该特性时退回 JS 接口，由 {@link #fromPage} 按主框架当前 URL 补充校验。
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
     * 页面调用的动作统一在这里校验。消息通道已在监听器中校验来源与主框架，
     * 退回 JS 接口的旧 WebView 只能按主框架当前 URL 判断。getUrl 必须在 UI 线程读取，
     * 因此校验放在 runOnUiThread 中，而不是桥方法入口（入口位于 JavaBridge 线程）。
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
                syncRefreshGesture();
                // 整页重载后页面侧的开合状态丢失，原生侧也需要恢复默认状态
                applyMediaBars(false);
                injectPageScripts(view);
            }

            /**
             * 站点是 Vue SPA,路由跳转走 pushState,不会触发 onPageStarted/Finished,
             * 进/出私信会话页时要在这里同步下拉刷新的开关
             */
            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                // 登录流程结束、返回站内页面：下一次进入登录页时，首帧自动纠正照常生效。
                // 刚登录得到的 Cookie 先写入磁盘，不等下一次 onPause
                if (url != null && url.contains("m.weibo.cn")) {
                    if (loginEntry) {
                        loginEntry = false;
                        CookieManager.getInstance().flush();
                    }
                }
                syncRefreshGesture();
                if (isHomeUrl(url)) repaintHomeView();
            }

            /**
             * 从正文页返回首页后补几次视图重绘。网页切换路由是同一文档内的 DOM 替换，
             * WebView 有时会保留上一页画面的一部分，直到下一次触摸滚动才重新绘制；
             * 这里只触发重绘，不改网页状态和滚动位置。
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
             * 广告请求按 AD_HOSTS 拦截，其余返回 null 交给 WebView 自行处理
             * （网络栈、HTTP 缓存、Range 请求都不受影响）。
             * 被拦截的两条 /status/* 是站点自身的 JSON 接口，返回空 JSON 而不是 404：
             * 站点回调会读取返回体，返回空数据比报错更合适。
             */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view,
                                                              WebResourceRequest request) {
                if (!request.isForMainFrame() && isAdUrl(request.getUrl().toString())) {
                    boolean json = request.getUrl().toString().contains("/status/");
                    return new WebResourceResponse(json ? "application/json" : "text/javascript",
                            "utf-8", new ByteArrayInputStream(
                            (json ? "{}" : "").getBytes(StandardCharsets.UTF_8)));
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
                // Cookie 状态自动纠正：实际已登录但停留在登录页时返回主页。
                // 但本次若是应用主动进入的，先让 passport 完成 SSO：
                // 本地残留的 MLOGIN/SUB 会让它立即弹回首页，登录界面始终无法停留
                if (isOnLoginPage() && isLoggedIn() && !loginEntry) {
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

            /** 网页视频全屏：交给原生容器渲染，并将方向设为横屏 */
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
                // 网页只会 requestFullscreen，横竖屏由容器决定：不主动设置方向的话，
                // 视频只铺满竖屏（实测锁定后 screen.orientation 仍是 portrait-primary）。
                // 使用 SENSOR_* 而不是 *_PORTRAIT/LANDSCAPE 单值：同侧两个朝向都跟随传感器。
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
                    // 设备上没有可处理该请求的选择器时，取消本次上传
                    filePathCallback = null;
                    return false;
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
     * 下拉刷新 / 出错重试都会整页 reload，而 WebView 会**恢复** reload 前的滚动位置：
     * 实测刷新后停在 scrollY=1767 而不是顶部（信息流本身是全新的、可滚动高度为 0，
     * 因此用户看到“刷新完停在中间”）。刷新的语义是回到顶部查看新内容，
     * 所以加载完成后显式归零。
     * 不能统一使用 history.scrollRestoration='manual'：那会连带破坏
     * “从正文返回信息流时回到上次位置”。恢复动作可能发生在 load 事件之后，因此补三次，
     * 已经在顶部时后续调用都是空操作。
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

    /** 注入页面增强脚本:网页主题 + 悬浮导航 + 深色图片修复 + 视频滑动快进快退;幂等 */
    private void injectPageScripts(WebView view) {
        // 必须排在最前：后续脚本都要使用 window.BwNative
        if (bridgeJs == null) {
            bridgeJs = readAsset("bridge.js");
        }
        if (!bridgeJs.isEmpty()) {
            view.evaluateJavascript(bridgeJs, null);
        }
        // 媒体分类(真视频 / 动图 / live 图):swipe_seek 与 media_save 共用,必须先于它们
        if (clipJs == null) {
            clipJs = readAsset("clip_kind.js");
        }
        if (!clipJs.isEmpty()) {
            view.evaluateJavascript(clipJs, null);
        }
        if (themeJs == null) {
            themeJs = readAsset("theme.js");
        }
        if (!themeJs.isEmpty()) {
            view.evaluateJavascript(themeJs, null);
        }
        if (navJs == null) {
            navJs = readAsset("nav.js");
        }
        if (!navJs.isEmpty()) {
            // 同时告知页面当前登录态：第三方授权页的返回入口按此决定去向
            view.evaluateJavascript("window.__bwLoggedIn=" + isLoggedIn() + ";" + navJs, null);
        }
        if (isDarkTheme()) {
            if (darkFixJs == null) {
                darkFixJs = readAsset("dark_fix.js");
            }
            if (!darkFixJs.isEmpty()) {
                view.evaluateJavascript(darkFixJs, null);
            }
        }
        if (seekJs == null) {
            seekJs = readAsset("swipe_seek.js");
        }
        if (!seekJs.isEmpty()) {
            view.evaluateJavascript(seekJs, null);
        }
        if (mediaJs == null) {
            mediaJs = readAsset("media_save.js");
        }
        if (!mediaJs.isEmpty()) {
            view.evaluateJavascript(mediaJs, null);
        }
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return out.toString("UTF-8");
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
     * 全屏使用哪个方向：横屏视频转横屏，竖屏视频保持竖屏。
     *
     * 比例只能由网页上报：onShowCustomView 时原生侧无法看到视频尺寸
     * （实测容器树只有一个 FrameLayout[0x0] 加一个混淆的渲染视图，VideoView 的
     * getVideoWidth 在这里既不存在也不公开），而 swipe_seek.js 在按到播放器时会把
     * `videoWidth/videoHeight` 传过来。无法判断时仍按原有行为横屏。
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

    /** 提供给网页 JS 的原生能力桥 */
    private class NativeBridge {

        @JavascriptInterface
        public void toast(String message) {
            fromPage(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }

        /**
         * 全屏看图中长按 live 图：弹出下载菜单。
         *
         * 平台的命中测试没有媒体类型（只有 IMAGE/ANCHOR 等类别），`<video>` 上的长按原生
         * 无法识别，只能由 media_save.js 上报直链。上报后**不直接保存**：
         * 2026-09-28 用户要求：长按显示菜单，与长按图片一致；
         * 直接保存会把长按当作确认，误触一次相册中就多一段视频。
         * （看图器中的真视频长按不弹出菜单，由页面自己按住切换倍速，同一条要求。）
         */
        @JavascriptInterface
        public void mediaMenu(final String url) {
            fromPage(() -> showMediaMenu(url));
        }

        /**
         * 播放器被按到的那一刻，上报该视频的真实宽高比，供全屏方向使用。
         *
         * 与其他桥方法一样在 UI 线程执行：读取侧 fullscreenOrientation 也在同一线程，
         * 三个字段无需再考虑跨线程读取旧值的问题。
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
         * 用户主动点击了只有登录后才可用的入口（“我的”）。这是明确的用户意图，
         * 不受“按返回键跳过登录”和“本次会话已纠正过”这两项自动限制。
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
         * 站点看图浮层(.pswp)的开/合。它不产生历史记录,所以系统返回手势必须被原生
         * 截下来交给页面关它,否则会直接跳出撰写页/信息流。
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
         * 黑底满屏那两层(视频浮层 / 看图器)的开/合:开着就把系统栏那两条带换成黑。
         * 与 setGalleryOpen 分开报,是因为那条只管"返回键先关谁"和长按存图,
         * 而这一层判定还包含视频浮层,两种用途的开关时机不一样。
         */
        @JavascriptInterface
        public void setMediaBars(final boolean on) {
            fromPage(() -> applyMediaBars(on));
        }

        /**
         * 撰写/转发/讨论这类编辑页的开/合。SPA 换路由不会重走 onPageStarted,
         * 原生自己看不到 URL 变化,所以由页面脚本按路由报过来(与 setGalleryOpen 同一条路子)。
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
         * 表情面板的视口矩形（CSS px）。面板打开时将该区域从系统返回手势中排除：
         * 面板左缘距屏幕边只有 ~6dp，起手偏左的右滑会进入手势导航的返回区，轻则
         * touchcancel 中断翻页，重则整页被返回（见 panelGestureRect 注释）。
         * w/h 为 0 表示面板已关闭，恢复手势。JS 侧已去重，仅在矩形变化时上报。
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

    /** 把面板矩形落到 WebView 的手势排除区(视图坐标在 setPanelGesture 里已换算好) */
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
                    // 从登录页返回表示本次暂不登录。不记录这一状态时，页面下一次自动纠正会
                    // 再次把登录页推回来（登录页多半是由应用从首页推进的，历史中存在首页），
                    // 用户看到“按返回键没有反应，无法退出”
                    if (isOnLoginPage()) {
                        loginSkipped = true;
                    }
                    webView.goBack();
                } else if (isOnLoginPage()) {
                    // 未登录暂不登录：允许返回信息流浏览
                    loginSkipped = true;
                    webView.loadUrl(HOME_URL);
                } else {
                    finish();
                }
            }
        });
    }

    private boolean isOnLoginPage() {
        String url = webView.getUrl();
        // 登录流程会在 passport.weibo.cn / passport.weibo.com(SSO) 之间跳转
        return url != null && (url.contains("passport.weibo.cn")
                || url.contains("passport.weibo.com") || url.contains("/sso/signin"));
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
        // 深浅色切换会重建 Activity（uiMode 不在 configChanges 中）。这四个标记丢失后，
        // “暂不登录”会被自动纠正逻辑覆盖、两个阶段的纠正防循环计数归零、正在进行的 SSO 流程
        // 会被首帧自动纠正弹回首页，用户表现为切换深色模式后被送去重新登录
        outState.putBoolean(STATE_LOGIN_SKIPPED, loginSkipped);
        outState.putBoolean(STATE_LOGIN_SOFT_TRIED, loginSoftTried);
        outState.putBoolean(STATE_LOGIN_HARD_TRIED, loginHardTried);
        outState.putBoolean(STATE_LOGIN_ENTRY, loginEntry);
    }

    @Override
    protected void onPause() {
        // Cookie 写入磁盘是异步的：退到后台时补充一次，避免进程被系统回收时刚登录的会话尚未写入磁盘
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
        webView.destroy();
        super.onDestroy();
    }
}
