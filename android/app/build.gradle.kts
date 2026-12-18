plugins {
    id("com.android.application")
}

// The game itself lives in the repository root; it is copied into the APK assets.
val webDir = rootProject.projectDir.parentFile
val webAssets = layout.buildDirectory.dir("generated/webassets")
val copyWeb by tasks.registering(Copy::class) {
    from(webDir) {
        include("index.html", "app.js", "engine.js", "worker.js", "style.css", "*.png", "manifest.webmanifest")
    }
    into(webAssets.map { it.dir("web") })
}

val ksFile = System.getenv("ANDROID_KEYSTORE_FILE")

android {
    namespace = "io.github.gulivan.shashki"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.gulivan.shashki"
        minSdk = 24
        targetSdk = 34
        versionCode = (findProperty("versionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("versionName") as String?) ?: "1.0"
    }

    signingConfigs {
        if (ksFile != null) {
            create("release") {
                storeFile = file(ksFile)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // without a keystore (forks, local builds) fall back to the debug key
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets["main"].assets.srcDir(webAssets)
}

tasks.named("preBuild") { dependsOn(copyWeb) }

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.13.1")
}
