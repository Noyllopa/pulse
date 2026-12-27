import com.android.build.api.artifact.SingleArtifact
import java.util.Locale
import java.util.Properties

plugins {
    id("com.android.application")
}

/* 版本号格式：主版本.次版本.修订号[-预发布类型.序号]。
   正式版不带后缀，预发布类型只支持 alpha、beta 和 rc。修改版本时只需改这一行。 */
val pulseVersion = "1.0.11-alpha.4"

/* 将版本号转换为 Android 使用的整数 versionCode：
   主版本 * 1000000 + 次版本 * 10000 + 修订号 * 100 + 发布阶段编号。
   alpha、beta、rc 各占 32 个编号，正式版使用 99。
   因此同一修订号的预发布版可以升级到正式版。 */
fun versionCodeOf(v: String): Int {
    val m = Regex("""^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$""").matchEntire(v)
        ?: error("版本号格式应为 主.次.修订[-alpha|beta|rc.N],当前为 $v")
    val major = m.groupValues[1].toInt()
    val minor = m.groupValues[2].toInt()
    val patch = m.groupValues[3].toInt()
    val stage = m.groupValues[4]
    val n = m.groupValues[5]
    require(minor < 100 && patch < 100) { "次版本与修订号需小于 100:$v" }
    val slot = when {
        stage.isEmpty() -> 99
        n.toInt() in 1..31 -> when (stage) {
            "alpha" -> n.toInt()
            "beta" -> 32 + n.toInt()
            else -> 64 + n.toInt()
        }
        else -> error("预发布序号需在 1..31:$v")
    }
    return major * 1_000_000 + minor * 10_000 + patch * 100 + slot
}

/* 仓库根目录存在 keystore.properties 时，使用其中的配置签名 release 包；
   否则生成未签名 APK。配置项包括 storeFile、storePassword、keyAlias 和 keyPassword。
   配置文件和密钥文件都不要提交到仓库。 */
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val releaseSigned = keystoreProps.isNotEmpty()

android {
    namespace = "com.noyllopa.pulse"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.noyllopa.pulse"
        minSdk = 24
        targetSdk = 34
        versionCode = versionCodeOf(pulseVersion)
        versionName = pulseVersion
    }

    signingConfigs {
        if (releaseSigned) {
            create("local") {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (releaseSigned) {
                signingConfig = signingConfigs.getByName("local")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("androidx.webkit:webkit:1.12.1")
}

/* assemble 完成后，将 APK 命名为 pulse-<版本>-<变体>.apk 并复制到产物目录。
   默认目录是仓库旁的 ../release，可通过 -Ppulse.outDir=<路径> 修改。 */
val outDir = rootProject.file(findProperty("pulse.outDir") ?: "../release")

androidComponents {
    onVariants { variant ->
        val capitalised = variant.name.replaceFirstChar { it.titlecase(Locale.ROOT) }
        /* 未签名的 release 包无法安装，在文件名中明确标出。 */
        val artifactName =
            if (variant.name == "release" && !releaseSigned) "release-unsigned" else variant.name
        val copy = tasks.register("copy${capitalised}Apk", Copy::class.java) {
            description = "把 ${variant.name} 的 APK 复制到 $outDir"
            group = "build"
            /* 只复制 APK，避免 output-metadata.json 被重命名为同一文件。 */
            include("*.apk")
            from(variant.artifacts.get(SingleArtifact.APK))
            into(outDir)
            rename { "pulse-$pulseVersion-$artifactName.apk" }
        }
        /* 此时尚未创建 assemble 任务。使用 matching 和 configureEach，
           等任务创建后再关联复制任务。 */
        val assemble = "assemble$capitalised"
        tasks.matching { it.name == assemble }.configureEach { finalizedBy(copy) }
    }
}
