# 拾谱 PICKSCORE · 一键构建 Android Release APK（Windows）
# 用法：powershell -ExecutionPolicy Bypass -File D:\拾谱\mobile\tools\build_android.ps1
$ErrorActionPreference = 'Stop'
$Mobile = Split-Path (Split-Path $MyInvocation.MyCommand.Path -Parent) -Parent   # ...\mobile
$Root = Split-Path $Mobile -Parent                                               # ...\拾谱

# --- 版本号：以 server/main.py 的 CACHE_VERSION 为准 ---
$mainPy = Join-Path $Root 'server\main.py'
$ver = [regex]::Match((Get-Content $mainPy -Raw), 'CACHE_VERSION\s*=\s*"([\d.]+)"').Groups[1].Value
if (-not $ver) { throw '没找到 CACHE_VERSION' }
# 注意：必须转成十进制整数，并包含补丁号，否则补丁版本会与次版本撞号，导致 Android 拒绝覆盖安装。
# 方案：versionCode = 主版本*10000 + 次版本*100 + 补丁号（0.67.1 -> 6701，0.68.0 -> 6800）。
$parts = $ver -split '\.'
$code = [int]$parts[0] * 10000 + [int]$parts[1] * 100 + [int]$parts[2]
"构建版本 v$ver（versionCode $code）"

# --- 环境 ---
$jdk = Get-ChildItem 'D:\android-tools\jdk21' -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path (Join-Path $_.FullName 'bin\java.exe') } | Select-Object -First 1
if (-not $jdk) { throw '未找到 JDK 21（D:\android-tools\jdk21\*）' }
$env:JAVA_HOME = $jdk.FullName
$env:ANDROID_HOME = 'D:\android-tools\sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = 'D:\android-tools\gradle-home'
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { $nodeDir = Split-Path $node.Source -Parent }
elseif (Test-Path 'C:\Users\江勇\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node') {
  $nodeDir = 'C:\Users\江勇\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node'
}
if ($nodeDir) { $env:Path = "$nodeDir;$env:JAVA_HOME\bin;$env:Path" }
$env:Path = "$env:JAVA_HOME\bin;$env:Path"

# --- 同步版本到原生工程 ---
$buildGradle = Join-Path $Mobile 'android\app\build.gradle'
$bg = Get-Content $buildGradle -Raw
$bg = [regex]::Replace($bg, 'versionCode\s+\d+', "versionCode $code")
$bg = [regex]::Replace($bg, 'versionName\s+"[^"]+"', "versionName `"$ver`"")
Set-Content $buildGradle $bg -Encoding utf8NoBOM -NoNewline

# --- 同步网页资源 + 构建 ---
Push-Location $Mobile
try {
  & "$nodeDir\npx.cmd" cap sync android
  if ($LASTEXITCODE -ne 0) { throw "cap sync 失败（$LASTEXITCODE）" }
  Push-Location (Join-Path $Mobile 'android')
  try {
    & '.\gradlew.bat' assembleRelease --no-daemon --console=plain
    if ($LASTEXITCODE -ne 0) { throw "Gradle 构建失败（$LASTEXITCODE）" }
  } finally { Pop-Location }
} finally { Pop-Location }

$apk = Join-Path $Mobile 'android\app\build\outputs\apk\release\app-release.apk'
if (-not (Test-Path $apk)) { throw "未找到构建产物 $apk" }
$dist = Join-Path $Root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$dest = Join-Path $dist "拾谱PICKSCORE-v$ver-Android.apk"
Copy-Item $apk $dest -Force
$mb = [math]::Round((Get-Item $dest).Length / 1MB, 2)
"完成：$dest（$mb MB）"