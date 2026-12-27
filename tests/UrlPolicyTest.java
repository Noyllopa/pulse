import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import javax.tools.JavaCompiler;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

/**
 * 验证 MainActivity 中的 URL、广告与登录流程判断函数，不依赖 Android 设备。
 * 在 pulse 目录运行：java tests/UrlPolicyTest.java
 */
public class UrlPolicyTest {

    private static final String[][] INNER_SCROLLER_CASES = {
            {"https://m.weibo.cn/message/chat", "true"},
            {"https://m.weibo.cn/message/chat/123", "true"},
            {"https://m.weibo.cn/message/chatlist", "false"},
            {"https://m.weibo.cn/search?q=/message/chat", "false"},
            {"https://m.weibo.cn/status/123?next=/message/chat", "false"},
            {"https://evil.com/message/chat", "false"},
            {null, "false"},
    };

    private static final String[][] EDITOR_CASES = {
            {"https://m.weibo.cn/compose", "true"},
            {"https://m.weibo.cn/compose?type=repost", "true"},
            {"https://m.weibo.cn/compose/comment", "true"},
            {"https://m.weibo.cn/status/123?text=/compose", "false"},
            {"https://m.weibo.cn/search?q=/compose", "false"},
            {"https://example.com/compose", "false"},
            {null, "false"},
    };

    private static final String[][] AD_CASES = {
            {"https://m.weibo.cn/status/baiduad?containerid=1", "true", "true"},
            {"https://m.weibo.cn/status/banner", "true", "true"},
            {"https://m.weibo.cn/status/baiduad_extra", "false", "false"},
            {"https://m.weibo.cn/statuses/show?id=1&ref=https://m.weibo.cn/status/baiduad", "false", "false"},
            {"https://cpro.baidustatic.com/cpro/ui/cm.js", "true", "false"},
            {"https://sub.pos.baidu.com/a", "true", "false"},
            {"https://eclick.baidu.com/clk?u=1", "true", "false"},
            {"https://cpro.baidustatic.com.evil.com/a", "false", "false"},
            {"https://m.weibo.cn/api?u=https%3A%2F%2Fpos.baidu.com%2F", "false", "false"},
            {null, "false", "false"},
    };

    private static final String[][] LOGIN_CASES = {
            {"https://passport.weibo.cn/signin/login", "true"},
            {"https://passport.weibo.com/sso/signin?url=https%3A%2F%2Fm.weibo.cn", "true"},
            {"https://login.sina.com.cn/sso/login.php", "true"},
            {"https://weibo.com/sso/signin?x=1", "true"},
            {"https://m.weibo.cn/status/123?redirect=https%3A%2F%2Fpassport.weibo.cn%2F", "false"},
            {"https://m.weibo.cn/status/123?next=/sso/signin", "false"},
            {"https://evil.com/?next=/sso/signin", "false"},
            {"https://passport.weibo.cn.evil.com/signin", "false"},
            {null, "false"},
    };

    private static final String[][] LOGIN_RETURN_CASES = {
            {"https://m.weibo.cn/", "true"},
            {"https://m.weibo.cn/?from=passport", "true"},
            {"https://m.weibo.cn/sso/redirect?url=x", "false"},
            {"https://m.weibo.cn/login", "false"},
            {"https://passport.weibo.cn/sso/crossdomain?redirect=https%3A%2F%2Fm.weibo.cn", "false"},
            {"https://weibo.cn/", "false"},
            {null, "false"},
    };

    public static void main(String[] args) throws Exception {
        Path src = Path.of(args.length > 0 ? args[0]
                : "app/src/main/java/com/noyllopa/pulse/MainActivity.java");
        String java = Files.readString(src, StandardCharsets.UTF_8);
        String pattern = extractCall(java, "BRIDGE_HOST =", "Pattern.compile(");
        StringBuilder methods = new StringBuilder();
        for (String sig : new String[]{
                "private static boolean isWeiboHttpUri(",
                "private static boolean pathHasPrefix(",
                "private static boolean isSubdomainOrSelf(",
                "private static boolean isInnerScrollerPage(",
                "private static boolean isEditorPage(",
                "private static boolean isAdUrl(",
                "private static boolean isAdJson(",
                "private static boolean isLoginUrl(",
                "private static boolean isLoginFlowReturnUrl("}) {
            methods.append(extractBlock(java, sig)).append('\n');
        }

        String harness = String.join("\n",
                "import java.util.regex.Pattern;",
                "import java.util.Locale;",
                "public class Harness {",
                "  static class Uri {",
                "    private final java.net.URI u;",
                "    private Uri(java.net.URI u) { this.u = u; }",
                "    static Uri parse(String s) {",
                "      try { return new Uri(new java.net.URI(s)); }",
                "      catch (Exception e) { return new Uri(null); }",
                "    }",
                "    String getScheme() { return u == null ? null : u.getScheme(); }",
                "    String getHost() { return u == null ? null : u.getHost(); }",
                "    String getPath() { return u == null ? null : u.getPath(); }",
                "  }",
                "  private static final Pattern BRIDGE_HOST = " + pattern + ";",
                methods,
                "  public static boolean inner(String url) { return isInnerScrollerPage(url); }",
                "  public static boolean editor(String url) { return isEditorPage(url); }",
                "  public static boolean ad(String url) { return isAdUrl(url); }",
                "  public static boolean adJson(String url) { return isAdJson(url); }",
                "  public static boolean login(String url) { return isLoginUrl(url); }",
                "  public static boolean loginReturn(String url) { return isLoginFlowReturnUrl(url); }",
                "}");

        Class<?> h = compile(harness);
        java.lang.reflect.Method inner = h.getMethod("inner", String.class);
        java.lang.reflect.Method editor = h.getMethod("editor", String.class);
        java.lang.reflect.Method ad = h.getMethod("ad", String.class);
        java.lang.reflect.Method adJson = h.getMethod("adJson", String.class);
        java.lang.reflect.Method login = h.getMethod("login", String.class);
        java.lang.reflect.Method loginReturn = h.getMethod("loginReturn", String.class);

        int total = 0, bad = 0;
        bad += check(inner, INNER_SCROLLER_CASES);
        total += INNER_SCROLLER_CASES.length;
        bad += check(editor, EDITOR_CASES);
        total += EDITOR_CASES.length;
        for (String[] c : AD_CASES) {
            total++;
            boolean wantAd = Boolean.parseBoolean(c[1]), wantJson = Boolean.parseBoolean(c[2]);
            boolean gotAd = (boolean) ad.invoke(null, c[0]);
            boolean gotJson = gotAd && (boolean) adJson.invoke(null, c[0]);
            if (gotAd != wantAd || gotJson != wantJson) {
                bad++;
                System.out.println("FAIL ad " + c[0] + ": expected " + wantAd + "/" + wantJson + ", got " + gotAd + "/" + gotJson);
            }
        }
        bad += check(login, LOGIN_CASES);
        total += LOGIN_CASES.length;
        bad += check(loginReturn, LOGIN_RETURN_CASES);
        total += LOGIN_RETURN_CASES.length;

        System.out.println((total - bad) + "/" + total + " passed");
        if (bad > 0) {
            System.exit(1);
        }
    }

    private static int check(java.lang.reflect.Method m, String[][] cases) throws Exception {
        int bad = 0;
        for (String[] c : cases) {
            boolean want = Boolean.parseBoolean(c[1]);
            boolean got = (boolean) m.invoke(null, c[0]);
            if (got != want) {
                bad++;
                System.out.println("FAIL " + m.getName() + " " + c[0] + ": expected " + want + ", got " + got);
            }
        }
        return bad;
    }

    private static String extractCall(String src, String marker, String open) {
        int at = src.indexOf(marker);
        if (at < 0) {
            throw new IllegalStateException("missing " + marker);
        }
        int start = src.indexOf(open, at);
        return src.substring(start, endOf(src, start + open.length() - 1, '(', ')') + 1);
    }

    private static String extractBlock(String src, String marker) {
        int start = src.indexOf(marker);
        if (start < 0) {
            throw new IllegalStateException("missing " + marker);
        }
        int brace = src.indexOf('{', start);
        return src.substring(start, endOf(src, brace, '{', '}') + 1);
    }

    private static int endOf(String src, int open, char o, char c) {
        int depth = 0;
        boolean str = false, chr = false, esc = false;
        for (int i = open; i < src.length(); i++) {
            char ch = src.charAt(i);
            if (esc) { esc = false; continue; }
            if (ch == '\\') { esc = true; continue; }
            if (str) { if (ch == '"') str = false; continue; }
            if (chr) { if (ch == '\'') chr = false; continue; }
            if (ch == '"') { str = true; continue; }
            if (ch == '\'') { chr = true; continue; }
            if (ch == o) depth++;
            else if (ch == c && --depth == 0) return i;
        }
        throw new IllegalStateException("unbalanced " + o);
    }

    private static Class<?> compile(String source) throws IOException {
        Path dir = Files.createTempDirectory("bw-url-policy");
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        SimpleJavaFileObject file = new SimpleJavaFileObject(
                URI.create("string:///Harness.java"), javax.tools.JavaFileObject.Kind.SOURCE) {
            @Override
            public CharSequence getCharContent(boolean ignore) {
                return source;
            }
        };
        List<String> opts = List.of("-d", dir.toString());
        boolean ok = javac.getTask(null, null, null, opts, null, List.of(file)).call();
        if (!ok) {
            throw new IllegalStateException("harness did not compile");
        }
        try {
            java.net.URLClassLoader loader = new java.net.URLClassLoader(
                    new java.net.URL[]{dir.toUri().toURL()}, UrlPolicyTest.class.getClassLoader());
            return loader.loadClass("Harness");
        } catch (ClassNotFoundException e) {
            throw new IOException(e);
        }
    }
}
