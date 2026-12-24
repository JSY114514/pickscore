# 谱刻 · 自动检查版本并推送最新版到 GitHub
# 双击「更新到GitHub.bat」即可：自动检查/同步版本号 → 按需打包 → 推 main → 同步 PWA → 发布 Release。
# 只检查不改文件：pwsh -File 推送到GitHub.ps1 -Rest --check
param(
    [string]$Token,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
if ($Token) { $env:GITHUB_TOKEN = $Token }
if (-not $env:GITHUB_TOKEN) {
    foreach ($f in @((Join-Path $root ".gh_token"), (Join-Path $root "server\.gh_token"))) {
        if (Test-Path -LiteralPath $f) {
            $env:GITHUB_TOKEN = (Get-Content -LiteralPath $f -Raw).Trim()
            if ($env:GITHUB_TOKEN) { break }
        }
    }
}

$py = Join-Path $root "server\.venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $py)) { $py = "python" }
& $py (Join-Path $root "tools\release.py") @Rest
exit $LASTEXITCODE