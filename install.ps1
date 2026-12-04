# Cài / cập nhật / gỡ ai-centralize trên Windows (PowerShell 5.1+).
#
#   Cài hoặc cập nhật:  irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1 | iex
#   Gỡ:                 & ([scriptblock]::Create((irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1))) -Uninstall
#   Gỡ cả cấu hình:     ... -Uninstall -Purge
#
# Biến môi trường (tuỳ chọn): AIC_REPO, AIC_BRANCH, AIC_INSTALL_DIR, AIC_BIN_DIR, AIC_NO_MODIFY_PATH=1 (xem install.sh).
param(
  [switch]$Uninstall,
  [switch]$Purge,
  [string]$Branch
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-Env($name, $default) { $v = [Environment]::GetEnvironmentVariable($name); if ($v) { $v } else { $default } }

$Repo      = Get-Env 'AIC_REPO' 'https://github.com/neihc1405/ai-ide-centralize.git'
if (-not $Branch) { $Branch = Get-Env 'AIC_BRANCH' 'main' }
$Root      = Join-Path $env:LOCALAPPDATA 'ai-centralize'
$AppDir    = Get-Env 'AIC_INSTALL_DIR' (Join-Path $Root 'app')
$BinDir    = Get-Env 'AIC_BIN_DIR' (Join-Path $Root 'bin')
$ConfigDir = Get-Env 'AIC_HOME' (Join-Path $HOME '.ai-centralize')
if ($env:AIC_UNINSTALL -eq '1') { $Uninstall = $true }
$MinNode   = 20

function Step($m) { Write-Host "⏺ $m" -ForegroundColor DarkYellow }
function Ok($m)   { Write-Host "  ⎿ $m" -ForegroundColor DarkGray }
function Warn($m) { Write-Host "⚠ $m" -ForegroundColor Yellow }
function Die($m)  { Write-Host "✗ $m" -ForegroundColor Red; throw $m }

function Remove-FromUserPath($dir) {
  $p = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($p) {
    $parts = $p.Split(';') | Where-Object { $_ -and ($_.TrimEnd('\') -ine $dir.TrimEnd('\')) }
    [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
  }
}

# ---------- gỡ cài đặt ----------
if ($Uninstall) {
  Step 'Gỡ ai-centralize'
  if (Test-Path $BinDir) { Remove-Item -Recurse -Force $BinDir; Ok "đã xoá $BinDir" }
  if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir; Ok "đã xoá $AppDir" }
  Remove-FromUserPath $BinDir
  Ok 'đã bỏ khỏi PATH của người dùng'
  if ($Purge) { if (Test-Path $ConfigDir) { Remove-Item -Recurse -Force $ConfigDir }; Ok "đã xoá cấu hình và lịch sử $ConfigDir" }
  else { Ok "giữ cấu hình và lịch sử ở $ConfigDir (thêm -Purge để xoá)" }
  return
}

Write-Host ''
Write-Host "✻ Cài đặt ai-centralize (Windows · nhánh $Branch)" -ForegroundColor White
Write-Host ''

# ---------- kiểm tra Node.js ----------
Step 'Kiểm tra Node.js'
if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Die "Cần Node.js >= $MinNode và npm. Cài bằng: winget install OpenJS.NodeJS.LTS  (hoặc tải từ https://nodejs.org), rồi mở PowerShell mới."
}
$nodeMajor = [int]((node -p 'process.versions.node.split(".")[0]').Trim())
if ($nodeMajor -lt $MinNode) { Die "Node.js $(node -v) quá cũ, cần >= $MinNode." }
Ok "node $(node -v) · npm $(npm.cmd -v)"

$cli = Join-Path $AppDir 'dist\cli.js'
$oldVer = ''
if (Test-Path $cli) { try { $oldVer = ((node $cli --version) -split ' ')[-1] } catch { } }

# ---------- tải mã nguồn ----------
New-Item -ItemType Directory -Force -Path (Split-Path $AppDir) | Out-Null
if (Get-Command git -ErrorAction SilentlyContinue) {
  if (Test-Path (Join-Path $AppDir '.git')) {
    Step 'Cập nhật mã nguồn (git)'
    git -C $AppDir remote set-url origin $Repo
    git -C $AppDir fetch --quiet --depth 1 origin $Branch
    if ($LASTEXITCODE -ne 0) { Die 'git fetch lỗi' }
    git -C $AppDir reset --quiet --hard FETCH_HEAD
    git -C $AppDir clean -fdq -e node_modules -e .aic-install.json
  } else {
    Step 'Tải mã nguồn (git clone)'
    if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
    git clone --quiet --depth 1 --branch $Branch $Repo $AppDir
    if ($LASTEXITCODE -ne 0) { Die 'git clone lỗi' }
  }
  Ok (git -C $AppDir log -1 --format='%h %s')
} else {
  Step 'Tải mã nguồn (không có git, dùng bản nén)'
  $slug = $Repo -replace '^(https?://|git@)github\.com[:/]', '' -replace '\.git$', ''
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("aic-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $zip = Join-Path $tmp 'src.zip'
  Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$slug/zip/refs/heads/$Branch" -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
  if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
  Move-Item $inner.FullName $AppDir
  Remove-Item -Recurse -Force $tmp
  Ok "đã tải $slug@$Branch"
}

# ---------- build ----------
Step 'Cài phụ thuộc và build'
Push-Location $AppDir
try {
  if (Test-Path 'package-lock.json') { npm.cmd ci --no-audit --no-fund --loglevel=error | Out-Null } else { npm.cmd install --no-audit --no-fund --loglevel=error | Out-Null }
  if ($LASTEXITCODE -ne 0) { Die 'npm install lỗi' }
  npm.cmd run --silent build | Out-Null
  if ($LASTEXITCODE -ne 0) { Die 'build lỗi' }
} finally { Pop-Location }
$newVer = ((node $cli --version) -split ' ')[-1]
Ok "ai-centralize $newVer"

# ---------- lệnh aic ----------
Step 'Tạo lệnh aic'
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$cmd = "@echo off`r`nrem Created by ai-centralize install.ps1. Update: aic update / Remove: aic uninstall`r`nnode `"$cli`" %*`r`n"
[IO.File]::WriteAllText((Join-Path $BinDir 'aic.cmd'), $cmd, (New-Object Text.UTF8Encoding $false))
$marker = @{ repo = $Repo; branch = $Branch; appDir = $AppDir; binDir = $BinDir; os = 'Windows' } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $AppDir '.aic-install.json'), $marker, (New-Object Text.UTF8Encoding $false))
Ok (Join-Path $BinDir 'aic.cmd')

# ---------- PATH ----------
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $userPath) { $userPath = '' }
if ($env:AIC_NO_MODIFY_PATH -eq '1') {
  Warn "Không sửa PATH (AIC_NO_MODIFY_PATH=1). Tự thêm $BinDir vào PATH."
} elseif (-not ($userPath.Split(';') | Where-Object { $_.TrimEnd('\') -ieq $BinDir.TrimEnd('\') })) {
  [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ";$BinDir").TrimStart(';')), 'User')
  Ok "đã thêm $BinDir vào PATH của người dùng"
  Warn 'Mở cửa sổ terminal mới để dùng lệnh aic.'
}
if (-not ($env:Path.Split(';') -contains $BinDir)) { $env:Path = "$env:Path;$BinDir" }

# ---------- kiểm tra claude / agy ----------
Step 'Kiểm tra nền tảng AI'
if (Get-Command claude -ErrorAction SilentlyContinue) { Ok 'claude: có (đăng nhập một lần bằng: claude rồi /login)' }
else { Warn 'Chưa có Claude Code. Cài: irm https://claude.ai/install.ps1 | iex' }
if (Get-Command agy -ErrorAction SilentlyContinue) { Ok 'agy: có' }
else { Warn 'Chưa có Antigravity CLI (agy): cài từ Google Antigravity rồi đăng nhập một lần, nếu muốn dùng Gemini.' }

Write-Host ''
if ($oldVer -and $oldVer -ne $newVer) { Write-Host "✓ Đã cập nhật ai-centralize $oldVer → $newVer" -ForegroundColor Green }
elseif ($oldVer) { Write-Host "✓ ai-centralize $newVer đã là bản mới nhất (đã build lại)" -ForegroundColor Green }
else { Write-Host "✓ Đã cài ai-centralize $newVer" -ForegroundColor Green }
Write-Host '  Chạy: aic · Cập nhật: aic update · Gỡ: aic uninstall'
Write-Host ''
