import groovy.json.JsonOutput
import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val rawAbi = ((project.findProperty("abi") ?: project.findProperty("android.injected.build.abi")) as String?)
    ?.split(",")
    ?.firstOrNull()
    ?.trim()
    ?.ifEmpty { null }
val targetAbi = when (rawAbi) {
    "x86_64" -> "x86_64"
    "armeabi-v7a" -> "armeabi-v7a"
    else -> "arm64-v8a"
}
val geckoviewVersion = "138.0.20250517143237"
val geckoviewArtifact = when (targetAbi) {
    "x86_64" -> "geckoview-x86_64"
    "armeabi-v7a" -> "geckoview-armeabi-v7a"
    else -> "geckoview-arm64-v8a"
}

val generatedExtDir = layout.buildDirectory.dir("generated/extensionAssets")

val syncExtensionAssets by tasks.registering {
    val rootExtDir = rootProject.projectDir.parentFile
    val manifestFile = File(rootExtDir, "manifest.json")
    val srcDir = File(rootExtDir, "src")
    val iconsDir = File(rootExtDir, "icons")
    val mobileExtDir = project.file("src/main/extension")

    inputs.file(manifestFile)
    inputs.dir(srcDir)
    inputs.dir(iconsDir)
    inputs.dir(mobileExtDir)
    outputs.dir(generatedExtDir)

    doLast {
        val outRoot = generatedExtDir.get().asFile
        val extOut = File(outRoot, "extension")
        if (outRoot.exists()) outRoot.deleteRecursively()
        extOut.mkdirs()

        srcDir.copyRecursively(File(extOut, "src"), overwrite = true)
        iconsDir.copyRecursively(File(extOut, "icons"), overwrite = true)
        File(mobileExtDir, "gecko-bridge.js").copyTo(File(extOut, "src/background/gecko-bridge.js"), overwrite = true)
        File(mobileExtDir, "mobile-selection.js").copyTo(File(extOut, "src/content/mobile-selection.js"), overwrite = true)
        File(mobileExtDir, "mobile-bg-play.js").copyTo(File(extOut, "src/main-world/mobile-bg-play.js"), overwrite = true)
        File(mobileExtDir, "mobile-bg-sync.js").copyTo(File(extOut, "src/content/mobile-bg-sync.js"), overwrite = true)
        File(mobileExtDir, "mobile-net.js").copyTo(File(extOut, "src/content/mobile-net.js"), overwrite = true)
        File(mobileExtDir, "mobile-live-chat.js").copyTo(File(extOut, "src/content/mobile-live-chat.js"), overwrite = true)

        // 为移动端抽屉中的 popup.html 补齐响应式 viewport 与全宽样式（不改动桌面端源文件）
        val popupHtml = File(extOut, "src/ui/popup.html")
        if (popupHtml.exists()) {
            val html = popupHtml.readText(Charsets.UTF_8)
            if (!html.contains("name=\"viewport\"")) {
                popupHtml.writeText(
                    html.replace(
                        "<meta charset=\"utf-8\" />",
                        "<meta charset=\"utf-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />"
                    ),
                    Charsets.UTF_8
                )
            }
        }
        val popupCss = File(extOut, "src/ui/popup.css")
        if (popupCss.exists()) {
            popupCss.appendText(
                """
                /* Android 半屏抽屉原生融合样式：消除双层重复标题栏，放大触控热区 */
                html, body { width: 100%; max-width: 100%; max-height: none; min-height: 100vh; overscroll-behavior: contain; }
                header, #hint { display: none !important; }
                #body { padding: 12px 16px 28px; }
                .quick, .live-card, .vs, .text-box, .context-box, .mode-tile { border-radius: 16px; }
                .quick { padding: 12px 14px; margin-bottom: 12px; }
                .quick select { min-height: 38px; font-size: 14px; border-radius: 10px; }
                .toggle { min-height: 44px; border-radius: 13px; font-size: 14.5px; font-weight: 600; }
                .vs-actions button { min-height: 40px; border-radius: 11px; font-size: 13.5px; }
                .text-check { min-height: 42px; padding: 9px 0; font-size: 13.5px; }
                .context-box summary { padding: 4px 0; font-size: 13.5px; }
                """.trimIndent() + "\n",
                Charsets.UTF_8
            )
        }
        val optionsHtml = File(extOut, "src/ui/options.html")
        if (optionsHtml.exists()) {
            val html = optionsHtml.readText(Charsets.UTF_8)
            if (!html.contains("mobile-net.js")) {
                optionsHtml.writeText(
                    html.replace(
                        "<script src=\"../subs/net.js\"></script>",
                        "<script src=\"../subs/net.js\"></script>\n    <script src=\"../content/mobile-net.js\"></script>"
                    ),
                    Charsets.UTF_8
                )
            }
        }
        val optionsCss = File(extOut, "src/ui/options.css")
        if (optionsCss.exists()) {
            optionsCss.appendText(
                """
                /* Android 全屏设置原生融合：隐藏重复品牌栏与桌面快捷键，吸顶分区导航并放大触控尺寸 */
                .form-row:has(#openShortcuts) { display: none !important; }
                @media (max-width: 680px) {
                  .mobile-nav { position: sticky; top: 0; z-index: 30; padding: 10px 16px; backdrop-filter: blur(16px); }
                  .mobile-nav .mobile-brand { display: none !important; }
                  #mobilePageSelect { min-height: 42px; border-radius: 11px; font-size: 14.5px; font-weight: 600; padding: 8px 12px; }
                  .pages { padding: 18px 16px 56px; }
                  .card { border-radius: 16px; padding: 16px; }
                  .card-rows { padding: 4px 16px; }
                  input[type='text'], input[type='password'], input[type='number'], select { min-height: 42px; border-radius: 10px; font-size: 14px; }
                  button { min-height: 38px; border-radius: 10px; }
                }
                """.trimIndent() + "\n",
                Charsets.UTF_8
            )
        }

        @Suppress("UNCHECKED_CAST")
        val raw = JsonSlurper().parse(manifestFile, "UTF-8") as MutableMap<String, Any?>
        val manifest = LinkedHashMap<String, Any?>(raw)

        // GeckoView 内置扩展要求固定扩展 ID
        manifest["browser_specific_settings"] = mapOf(
            "gecko" to mapOf(
                "id" to "liuyi@live-translate.local",
                "strict_min_version" to "128.0"
            ),
            "gecko_android" to mapOf(
                "strict_min_version" to "128.0"
            )
        )

        // Gecko MV3 使用后台事件页 scripts，顺序对齐 service-worker.js 的 importScripts，并在末尾追加原生桥
        manifest["background"] = mapOf(
            "scripts" to listOf(
                "src/common/constants.js",
                "src/common/settings.js",
                "src/common/selection.js",
                "src/subs/net.js",
                "src/subs/text-model.js",
                "src/tts/audio.js",
                "src/tts/microsoft.js",
                "src/tts/gemini.js",
                "src/background/selection.js",
                "src/background/service-worker.js",
                "src/background/gecko-bridge.js"
            )
        )

        // 过滤 Chrome 专属权限，补充 GeckoView 原生通信与请求头改写权限；内置扩展直接授予全域名权限免弹窗拦截
        manifest["permissions"] = listOf(
            "storage",
            "unlimitedStorage",
            "declarativeNetRequest",
            "webRequest",
            "webRequestBlocking",
            "activeTab",
            "scripting",
            "tabs",
            "geckoViewAddons",
            "nativeMessaging"
        )
        manifest["host_permissions"] = listOf("<all_urls>")
        manifest.remove("optional_host_permissions")
        manifest.remove("commands")
        manifest.remove("options_page")
        manifest["options_ui"] = mapOf(
            "page" to "src/ui/options.html",
            "open_in_tab" to true
        )

        // 同时匹配桌面版 www.youtube.com 与手机版 m.youtube.com，并注入后台防暂停与触屏选词脚本
        @Suppress("UNCHECKED_CAST")
        val contentScripts = (manifest["content_scripts"] as? List<Map<String, Any?>>).orEmpty().map { entry ->
            val copy = LinkedHashMap<String, Any?>(entry)
            @Suppress("UNCHECKED_CAST")
            val matches = (copy["matches"] as? List<String>).orEmpty()
            copy["matches"] = matches.flatMap { pattern ->
                when (pattern) {
                    "https://www.youtube.com/*" -> listOf("https://www.youtube.com/*", "https://m.youtube.com/*")
                    "https://www.youtube.com/live_chat*" -> listOf("https://www.youtube.com/live_chat*", "https://m.youtube.com/live_chat*")
                    else -> listOf(pattern)
                }
            }.distinct()
            @Suppress("UNCHECKED_CAST")
            val excludes = (copy["exclude_matches"] as? List<String>).orEmpty()
            if (excludes.isNotEmpty()) {
                copy["exclude_matches"] = excludes.flatMap { pattern ->
                    if (pattern == "https://www.youtube.com/live_chat*") {
                        listOf("https://www.youtube.com/live_chat*", "https://m.youtube.com/live_chat*")
                    } else listOf(pattern)
                }.distinct()
            }
            @Suppress("UNCHECKED_CAST")
            val jsList = (copy["js"] as? List<String>).orEmpty().toMutableList()
            val netIndex = jsList.indexOf("src/subs/net.js")
            if (netIndex >= 0) {
                jsList.add(netIndex + 1, "src/content/mobile-net.js")
            }
            if (copy["world"] == "MAIN") {
                jsList.add(0, "src/main-world/mobile-bg-play.js")
            } else if (jsList.contains("src/content/main.js")) {
                jsList.addAll(
                    listOf(
                        "src/common/selection.js",
                        "src/content/selection.js",
                        "src/content/mobile-selection.js",
                        "src/content/mobile-bg-sync.js",
                        "src/content/mobile-live-chat.js"
                    )
                )
            }
            copy["js"] = jsList.distinct()
            copy
        }
        manifest["content_scripts"] = contentScripts

        @Suppress("UNCHECKED_CAST")
        val war = (manifest["web_accessible_resources"] as? List<Map<String, Any?>>).orEmpty().map { entry ->
            val copy = LinkedHashMap<String, Any?>(entry)
            copy["matches"] = listOf("https://www.youtube.com/*", "https://m.youtube.com/*")
            copy
        }
        manifest["web_accessible_resources"] = war

        File(extOut, "manifest.json").writeText(
            JsonOutput.prettyPrint(JsonOutput.toJson(manifest)),
            Charsets.UTF_8
        )
    }
}

android {
    namespace = "io.liuyi.browser"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "io.liuyi.browser"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "0.4.9"

        ndk {
            abiFilters += targetAbi
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    sourceSets {
        getByName("main") {
            assets.srcDir(generatedExtDir)
        }
    }
}

tasks.named("preBuild") {
    dependsOn(syncExtensionAssets)
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("org.mozilla.geckoview:$geckoviewArtifact:$geckoviewVersion")
}
