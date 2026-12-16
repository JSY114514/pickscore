# 拾谱 · 一键推送到 GitHub
# 用法：双击「更新到GitHub.bat」，或  pwsh -File 推送到GitHub.ps1 -Token ghp_xxx
# 只推源码，.venv / tmp / logs / models / 曲谱 / _debug 一律不碰。

param([string]$Token)

$ErrorActionPreference = "Stop"
$root   = $PSScriptRoot
$owner  = "JSY114514"
$repo   = "pickscore"
$branch = "main"
$api    = "https://api.github.com/repos/$owner/$repo"
$msg    = "更新：$(Get-Date -Format 'yyyy-MM-dd HH:mm')"

# ---------- 1. 拿 token ----------
$tokenFile = Join-Path $root ".gh_token"
if (-not $Token) { $Token = $env:GITHUB_TOKEN }
if (-not $Token -and (Test-Path -LiteralPath $tokenFile)) {
    $Token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
}
if (-not $Token) {
    $sec  = Read-Host "粘贴 GitHub Token（输入不显示）" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    $Token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    if ((Read-Host "存到本机 .gh_token 下次免输入？(y/N)") -eq "y") {
        Set-Content -LiteralPath $tokenFile -Value $Token -Encoding ascii
        Write-Host "已保存到 .gh_token（此文件不进仓库）" -ForegroundColor DarkGray
    }
}
if (-not $Token) { throw "没有 token，退出。" }

$H = @{
    Authorization = "token $Token"
    "User-Agent"  = "pickscore-deploy"
    Accept        = "application/vnd.github+json"
}
function PostJson($uri, $obj) {
    $body = $obj | ConvertTo-Json -Depth 8 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($body)
    $last = $null
    for ($try = 1; $try -le 8; $try++) {
        try {
            return Invoke-RestMethod -Method Post -Uri $uri -Headers $H -Body $bytes `
                -ContentType "application/json; charset=utf-8" -TimeoutSec 180
        } catch {
            $last = $_
            Write-Host ("  第 $try 次失败（" + ($bytes.Length/1KB).ToString("0.0") + " KB）：" + $_.Exception.Message) -ForegroundColor Yellow
            Start-Sleep -Seconds (2 * $try)
        }
    }
    throw "POST $uri 连续 8 次失败：$($last.Exception.Message)"
}

# ---------- 2. 本地要管的文件 ----------
$skipDirs = @('.venv', 'tmp', 'logs', 'models', 'bin', '_debug', '曲谱', '__pycache__', 'cache', '_ref', 'maestro', 'node_modules')
$local = @{}
Get-ChildItem -LiteralPath $root -Recurse -File | ForEach-Object {
    $rel   = $_.FullName.Substring($root.Length).TrimStart('\') -replace '\\', '/'
    $parts = $rel -split '/'
    $inSkip = $false
    if ($parts.Count -gt 1) {
        foreach ($d in $parts[0..($parts.Count - 2)]) { if ($skipDirs -contains $d) { $inSkip = $true } }
    }
    if ($inSkip) { return }
    if ($_.Name -in @('.gh_token', 'tmp_jianpu.html', 'full_jianpu_preview.html', 'Thumbs.db', 'desktop.ini', 'settings.json')) { return }
    if ($_.Extension -in @('.pyc', '.onnx', '.pth', '.pt', '.log', '.err')) { return }
    $local[$rel] = $_.FullName
}
Write-Host ("本地文件 " + $local.Count + " 个") -ForegroundColor DarkGray

# ---------- 3. 远端现状 ----------
$ref     = Invoke-RestMethod -Uri "$api/git/ref/heads/$branch" -Headers $H -TimeoutSec 60
$headSha = $ref.object.sha
$head    = Invoke-RestMethod -Uri "$api/git/commits/$headSha" -Headers $H -TimeoutSec 60
$remote  = @{}
(Invoke-RestMethod -Uri "$api/git/trees/$($head.tree.sha)?recursive=1" -Headers $H -TimeoutSec 60).tree |
    Where-Object { $_.type -eq 'blob' } | ForEach-Object { $remote[$_.path] = $_.sha }

# ---------- 4. 算差异 ----------
function Get-BlobSha($path) {
    $bytes  = [IO.File]::ReadAllBytes($path)
    $header = [Text.Encoding]::UTF8.GetBytes("blob $($bytes.Length)`0")
    $sha1   = [Security.Cryptography.SHA1]::Create()
    $all    = New-Object byte[] ($header.Length + $bytes.Length)
    [Array]::Copy($header, 0, $all, 0, $header.Length)
    [Array]::Copy($bytes, 0, $all, $header.Length, $bytes.Length)
    ($sha1.ComputeHash($all) | ForEach-Object { $_.ToString("x2") }) -join ""
}

$entries = @()
foreach ($rel in $local.Keys) {
    $sha = Get-BlobSha $local[$rel]
    if ($remote[$rel] -eq $sha) { continue }
    $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($local[$rel]))
    $blob = PostJson "$api/git/blobs" @{ content = $b64; encoding = "base64" }
    $entries += @{ path = $rel; mode = "100644"; type = "blob"; sha = $blob.sha }
    Write-Host ("  + " + $rel) -ForegroundColor Green
}
foreach ($rel in $remote.Keys) {
    if (-not $local.ContainsKey($rel)) {
        $entries += @{ path = $rel; mode = "100644"; type = "blob"; sha = $null }
        Write-Host ("  - " + $rel) -ForegroundColor Red
    }
}

if ($entries.Count -eq 0) {
    Write-Host "没有变化，仓库已是最新。" -ForegroundColor Cyan
    return
}

# ---------- 5. 提交并更新 main ----------
$tree   = PostJson "$api/git/trees" @{ base_tree = $head.tree.sha; tree = $entries }
$commit = PostJson "$api/git/commits" @{ message = $msg; tree = $tree.sha; parents = @($headSha) }
$body   = @{ sha = $commit.sha; force = $false } | ConvertTo-Json -Compress
Invoke-RestMethod -Method Patch -Uri "$api/git/refs/heads/$branch" -Headers $H `
    -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType "application/json; charset=utf-8" -TimeoutSec 60 | Out-Null

Write-Host ""
Write-Host ("已推送 " + $entries.Count + " 项改动") -ForegroundColor Cyan
Write-Host ("提交 " + $commit.sha.Substring(0, 7) + "  →  https://github.com/$owner/$repo") -ForegroundColor Cyan
