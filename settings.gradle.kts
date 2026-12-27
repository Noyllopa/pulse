/* 阿里云镜像只用于国内本地构建，GitHub Actions 不使用。
   镜像曾返回 502，导致 Gradle 停用该仓库，后续的 google() 和 mavenCentral()
   也无法继续解析依赖。 */
pluginManagement {
    /* 这里解析插件及其依赖，不受下面 dependencyResolutionManagement 的配置影响，
       因此需要单独判断是否使用镜像。pluginManagement 中无法读取 Settings 的 providers，
       所以只检查 PULSE_NO_MIRROR 环境变量。 */
    val mirrorForPlugins = System.getenv("PULSE_NO_MIRROR") == null
    repositories {
        if (mirrorForPlugins) {
            maven("https://maven.aliyun.com/repository/google")
            maven("https://maven.aliyun.com/repository/central")
            maven("https://maven.aliyun.com/repository/gradle-plugin")
        }
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

/* 设置 -Ppulse.noMirror 或 PULSE_NO_MIRROR 环境变量时，不使用镜像。 */
val useMirror = !providers.gradleProperty("pulse.noMirror").isPresent &&
        System.getenv("PULSE_NO_MIRROR") == null

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        if (useMirror) {
            maven("https://maven.aliyun.com/repository/google")
            maven("https://maven.aliyun.com/repository/central")
        }
        google()
        mavenCentral()
    }
}

rootProject.name = "pulse"
include(":app")
