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
 * 验证哪些页面来源可以调用原生功能。
 *
 * 提取 MainActivity 中的 isAllowedOrigin 和 BRIDGE_HOST，用简化的 Uri 实现编译并执行，
 * 再逐条核对下面的 URL 用例。测试关注实际放行结果，不依赖 Android 设备。
 *
 * 在仓库根目录运行：java tests/BridgeOriginTest.java
 */
public class BridgeOriginTest {

    /** URL 用例及对应的预期放行结果 */
    private static final String[][] CASES = {
            {"https://m.weibo.cn/", "true"},
            {"https://passport.weibo.cn/signin/login", "true"},
            {"https://passport.weibo.com/sso/signin", "true"},
            {"https://login.sina.com.cn/", "true"},
            {"https://weibo.cn/", "true"},
            {"https://m.weibo.com/status/123", "true"},
            {"https://M.WEIBO.CN/", "true"},
            {"http://m.weibo.cn/", "false"},
            {"https://evil.com/", "false"},
            {"https://m.weibo.cn.evil.com/", "false"},
            {"https://weibo.cn.evil.com/", "false"},
            {"https://sina.cn.evil.com/", "false"},
            {"https://notweibo.cn/", "false"},
            {"https://evil.com/?u=https://m.weibo.cn", "false"},
            {"https://evil.com/#https://m.weibo.cn", "false"},
            {"https://m.weibo.cn@evil.com/", "false"},
            {"https://evil.com@m.weibo.cn/", "true"},
            {"javascript:alert(1)", "false"},
            {null, "false"},
    };

    public static void main(String[] args) throws Exception {
        Path src = Path.of(args.length > 0 ? args[0]
                : "app/src/main/java/com/noyllopa/pulse/MainActivity.java");
        String java = Files.readString(src, StandardCharsets.UTF_8);
        String pattern = extractCall(java, "BRIDGE_HOST =", "Pattern.compile(");
        String method = extractBlock(java, "private static boolean isAllowedOrigin(");

        String harness = String.join("\n",
                "import java.util.regex.Pattern;",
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
                "  }",
                "  private static final Pattern BRIDGE_HOST = " + pattern + ";",
                method,
                "  public static boolean call(String url) { return isAllowedOrigin(url); }",
                "}");

        Class<?> h = compile(harness);
        java.lang.reflect.Method call = h.getMethod("call", String.class);
        int bad = 0;
        for (String[] c : CASES) {
            boolean want = Boolean.parseBoolean(c[1]);
            boolean got = (boolean) call.invoke(null, c[0]);
            if (got != want) {
                bad++;
                System.out.println("FAIL " + c[0] + ": expected " + want + ", got " + got);
            }
        }
        System.out.println((CASES.length - bad) + "/" + CASES.length + " passed");
        if (bad > 0) {
            System.exit(1);
        }
    }

    /** 提取 marker 后从 open 开始的完整调用，支持参数中的字符串和嵌套括号 */
    private static String extractCall(String src, String marker, String open) {
        int at = src.indexOf(marker);
        if (at < 0) {
            throw new IllegalStateException("missing " + marker);
        }
        int start = src.indexOf(open, at);
        return src.substring(start, endOf(src, start + open.length() - 1, '(', ')') + 1);
    }

    /** 提取从 marker 开始的方法，直到方法体的右花括号 */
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

    private static Class<?> compile(String source) throws IOException, ClassNotFoundException {
        Path dir = Files.createTempDirectory("bw-origin");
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
        // 保持加载器打开，确保调用期间可以加载 Harness$Uri
        java.net.URLClassLoader loader = new java.net.URLClassLoader(
                new java.net.URL[]{dir.toUri().toURL()}, BridgeOriginTest.class.getClassLoader());
        return loader.loadClass("Harness");
    }
}