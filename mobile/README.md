# 谱刻 PICKSCORE 原生 App（Android / iOS）

v0.66.0 起，谱刻在手机 PWA 之外增加了 **Capacitor 8 原生壳**：

- **Android**：可直接构建签名的 APK，安装后是独立 App（不是浏览器快捷方式），内置完整离线版网页资源（五线谱 / 简谱 / 专业谱面 / 试听 / 跟弹 / 本地曲谱库 / 简谱长图导出）。
- **iOS**：工程已生成（Swift Package Manager 版，`ios/App/App.xcodeproj`），需在 macOS + Xcode 上签名构建 ipa。
- 网页源码仍只有一份：`../web`；`npx cap sync` 会把 `web/` 复制进原生工程（复制产物不入库）。

## 目录

```
mobile/
├─ capacitor.config.json     # appId=com.pickscore.app，webDir=../web，cleartext=true
├─ package.json              # @capacitor/core|cli|android|ios|app 8.x
├─ android/                  # Android 原生工程（Gradle 8.14.3 / AGP 8.13.0 / compileSdk 36）
│  ├─ app/src/main/AndroidManifest.xml   # 麦克风 / 蓝牙 / 网络权限，usesCleartextTraffic
│  ├─ app/src/main/res/                  # 深色主题 + 启动图标 / 启动图（由 tools/gen_assets.py 生成）
│  └─ keystore/              # 本机发布签名密钥（不入库）
├─ ios/                      # iOS 原生工程（Xcode + SPM）
└─ tools/
   ├─ gen_assets.py          # 生成 Android 图标 / 启动图
   ├─ gen_ios_assets.py      # 生成 iOS AppIcon / 启动图
   └─ build_android.ps1      # 一键同步 + 构建 Release APK + 复制到 dist/
```

## Android 构建（Windows）

本机已装好的离线工具链（不占 C 盘）：

| 工具 | 路径 |
| --- | --- |
| JDK 21（Temurin） | `D:\android-tools\jdk21\jdk-21.0.13.1+2` |
| Android SDK（platform 36 / build-tools 36.0.0 / platform-tools） | `D:\android-tools\sdk` |
| Gradle 缓存 | `D:\android-tools\gradle-home` |

一键构建（会先 `cap sync`，再打 Release 包，复制到 `dist\谱刻PICKSCORE-v<版本>-Android.apk`）：

```powershell
powershell -ExecutionPolicy Bypass -File D:\拾谱\mobile\tools\build_android.ps1
```

手动构建：

```powershell
$env:JAVA_HOME = 'D:\android-tools\jdk21\jdk-21.0.13.1+2'
$env:ANDROID_HOME = 'D:\android-tools\sdk'
$env:GRADLE_USER_HOME = 'D:\android-tools\gradle-home'
$env:Path = "$env:JAVA_HOME\bin;" + $env:Path
cd D:\拾谱\mobile
npx cap sync android
cd android
.\gradlew.bat assembleRelease --no-daemon
```

- 输出：`mobile\android\app\build\outputs\apk\release\app-release.apk`（v0.79.0 约 58 MB，含离线音色与识别模型）。
- 版本号在 `mobile/android/app/build.gradle` 的 `versionCode` / `versionName` 与 `mobile/package.json`、`ios/App/App.xcodeproj/project.pbxproj` 同步维护；发布前用 `_v66_mobile_app_test.js` 校验 APK 内版本。
- Debug 包：`.\gradlew.bat assembleDebug`。
- 发布签名：`android/keystore/pickscore-release.jks` + `android/keystore.properties`（均被 `.gitignore` 忽略，不入库）。换机器构建时需重新生成密钥；同一密钥才能覆盖安装旧版本。
- 首次构建需要 `android.overridePathCheck=true`（工程路径含中文 `D:\拾谱`），已写入 `android/gradle.properties`。
- 如缺少工具链：下载 JDK 21 与 `commandlinetools-win-*_latest.zip`，用 `sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"` 安装即可。

## iOS 构建（需要 macOS）

iOS 原生工程可以在 Windows 上生成 / 同步资源，但 **编译、签名、安装 ipa 必须在 macOS + Xcode 上完成**（本机没有 macOS，因此 v0.66.0 未产出 ipa）。

```bash
cd mobile
npm install
npx cap sync ios
npx cap open ios          # 或直接用 Xcode 打开 ios/App/App.xcodeproj
```

1. Xcode 选中 `App` target → Signing & Capabilities 选自己的 Team，Bundle Identifier 改为自己的（如 `com.pickscore.app` 已被占用则换一个）。
2. 真机运行或 Product → Archive 导出 ipa。
3. `Info.plist` 已配置麦克风、本地网络、蓝牙用途说明和 ATS（允许连电脑局域网 HTTP 后端）。

## v0.66.0 原生适配要点

- `web/app.js` 的 `_isNativeApp()` 通过 `window.Capacitor.isNativePlatform()` 识别原生壳：
  - 隐藏「安装 App」按钮、`beforeinstallprompt` 不再显示安装入口，不注册 Service Worker；
  - `_backendMixedBlocked()` 对原生壳返回 `false`（WebView 已开启 `allowMixedContent` + `usesCleartextTraffic`），可在 App 内填 `http://电脑IP:8000` 连接电脑后端；
  - 「连接电脑」弹窗显示原生 App 专用说明；
  - `initNativeShell()` 监听 `@capacitor/app` 返回键：先关录音 / 分享 / 歌词反复 / 连接电脑 / MIDI 面板，没有可关面板再退出 App。
- `AndroidManifest.xml`：`INTERNET`、`ACCESS_NETWORK_STATE`、`RECORD_AUDIO`、`MODIFY_AUDIO_SETTINGS`、`BLUETOOTH*`、`usesCleartextTraffic="true"`、`hardwareAccelerated`、`largeHeap`。
- 主题与网站一致：背景 / 状态栏 / 导航栏 `#070A12`，强调色 `#59D8B4`；图标由 `web/icons/icon-512.png` 生成自适应图标，启动图为深色底 + 居中图标 + 「谱刻 PICKSCORE / 把声音变成谱子」。

## 已知限制 / 下一步

- 当前原生壳使用 WebView 承载现有网页：**Web MIDI / Web Bluetooth（BLE MIDI 键盘）在 Android WebView 中支持不完整**，原生 App 的 USB / 蓝牙 MIDI 直连需要在下一步通过原生插件桥接（Android MIDI API / BLE GATT / iOS CoreMIDI）。
- iOS 只完成了工程、配置、图标与资源同步；ipa 需在 macOS 上构建与签名。
- 当前 APK 通过「连接电脑」使用电脑后端算力；手机本地只做离线看谱 / 试听 / 跟弹 / 曲库 / 移调 / 导出。把转谱模型塞进手机本地推理是后续独立课题。