# Cài / cập nhật / gỡ ai-centralize trên Windows (PowerShell 5.1+ hoặc PowerShell 7).
#
#   Cài hoặc cập nhật:  irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1 | iex
#   Gỡ:                 & ([scriptblock]::Create((irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1))) -Uninstall
#   Gỡ cả cấu hình:     ... -Uninstall -Purge          (hoặc đặt $env:AIC_UNINSTALL='1'; $env:AIC_PURGE='1' rồi chạy lệnh cài)
#   Chỉ kiểm tra máy:   ... -Check                     (hoặc $env:AIC_CHECK='1')
#
# Biến môi trường (tuỳ chọn): AIC_REPO, AIC_BRANCH, AIC_INSTALL_DIR, AIC_BIN_DIR, AIC_NO_MODIFY_PATH=1,
#   AIC_UNINSTALL=1, AIC_PURGE=1, AIC_CHECK=1 (xem docs/INSTALL.md).
#
# Ghi chú cho người sửa file này:
# - KHÔNG dùng khối param(...) ở đầu: script chạy qua `irm | iex` thì param báo "param is not recognized".
#   Tuỳ chọn đọc từ $args (dạng & scriptblock / -File) và từ biến môi trường (dạng iex).
# - KHÔNG truyền mã JavaScript có dấu " cho node: PowerShell 5.1 bỏ dấu " khi truyền tham số cho chương trình
#   ngoài (node -p 'x.split(".")' thành x.split(.) → SyntaxError). Lấy phiên bản bằng `node -v` rồi tách trong PowerShell.
# - Giữ BOM UTF-8: PowerShell 5.1 đọc file .ps1 không BOM theo bảng mã ANSI, làm hỏng chữ tiếng Việt.
# - Không `exit` khi chạy bằng iex: sẽ đóng luôn cửa sổ PowerShell của người dùng.

$__aicArgs = @($args)
$__aicIsFile = [bool]$MyInvocation.MyCommand.Path
$__aicIsChild = $__aicIsFile -or (@([Environment]::GetCommandLineArgs()) -match '^-(c|command|f|file|encodedcommand)$').Count -gt 0

try {
& {
  param([object[]]$CliArgs)
  Set-StrictMode -Off
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

  # ---------- tuỳ chọn ----------
  $Uninstall = $env:AIC_UNINSTALL -eq '1'
  $Purge = $env:AIC_PURGE -eq '1'
  $CheckOnly = $env:AIC_CHECK -eq '1'
  $Branch = $env:AIC_BRANCH
  for ($i = 0; $i -lt $CliArgs.Count; $i++) {
    $a = [string]$CliArgs[$i]
    switch -Regex ($a) {
      '^--?uninstall$' { $Uninstall = $true }
      '^--?purge$' { $Purge = $true }
      '^--?check$' { $CheckOnly = $true }
      '^--?branch$' { if ($i + 1 -lt $CliArgs.Count) { $i++; $Branch = [string]$CliArgs[$i] } }
      '^--?branch[=:](.+)$' { $Branch = $Matches[1] }
      '^-(h|\?|-help)$' { Write-Host 'Tuỳ chọn: -Uninstall [-Purge] | -Check | -Branch <nhánh>. Xem docs/INSTALL.md'; return }
      default { Write-Host "⚠ Bỏ qua tuỳ chọn không biết: $a" -ForegroundColor Yellow }
    }
  }
  if (-not $Branch) { $Branch = 'main' }

  function Get-Env($name, $default) { $v = [Environment]::GetEnvironmentVariable($name); if ($v) { $v } else { $default } }
  $Repo = Get-Env 'AIC_REPO' 'https://github.com/neihc1405/ai-ide-centralize.git'
  $LocalApp = $env:LOCALAPPDATA
  if (-not $LocalApp) { $LocalApp = Join-Path $HOME 'AppData\Local' }
  $Root = Join-Path $LocalApp 'ai-centralize'
  $AppDir = Get-Env 'AIC_INSTALL_DIR' (Join-Path $Root 'app')
  $BinDir = Get-Env 'AIC_BIN_DIR' (Join-Path $Root 'bin')
  $ConfigDir = Get-Env 'AIC_HOME' (Join-Path $HOME '.ai-centralize')
  $LogDir = Join-Path ([IO.Path]::GetTempPath()) 'ai-centralize-install'
  $MinNode = 20

  function Step($m) { Write-Host "⏺ $m" -ForegroundColor DarkYellow }
  function Ok($m) { Write-Host "  ⎿ $m" -ForegroundColor DarkGray }
  function Warn($m) { Write-Host "⚠ $m" -ForegroundColor Yellow }
  function Row($state, $name, $detail) {
    switch ($state) {
      'ok' { Write-Host '  ✓ ' -ForegroundColor Green -NoNewline }
      'warn' { Write-Host '  ○ ' -ForegroundColor Yellow -NoNewline }
      default { Write-Host '  ✗ ' -ForegroundColor Red -NoNewline }
    }
    Write-Host $name -NoNewline
    if ($detail) { Write-Host " · $detail" -ForegroundColor DarkGray } else { Write-Host '' }
  }
  # Dừng cài với lý do rõ ràng (bắt ở cuối, không in stack trace).
  function Fail($step, $why, $fix, $log) {
    $e = New-Object Exception "$step"
    $e.Data['aic'] = $true; $e.Data['why'] = $why; $e.Data['fix'] = $fix; $e.Data['log'] = $log
    throw $e
  }
  # Chạy chương trình ngoài: không để stderr (cảnh báo của git/npm) bị PowerShell 5.1 coi là lỗi,
  # gom toàn bộ đầu ra vào file log, trả về mã thoát.
  function Invoke-Native([string]$exe, [string[]]$argv, [string]$log) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $global:LASTEXITCODE = 0
      $out = & $exe @argv 2>&1
      $code = $LASTEXITCODE
      if ($log) { ($out | ForEach-Object { "$_" }) | Out-File -FilePath $log -Encoding utf8 -Append }
      return @{ code = [int]$code; out = @($out | ForEach-Object { "$_" }) }
    } catch {
      if ($log) { "$_" | Out-File -FilePath $log -Encoding utf8 -Append }
      return @{ code = 9009; out = @("$_") }
    } finally { $ErrorActionPreference = $old }
  }
  function First-Line($r) { if ($r -and $r.out -and $r.out.Count) { ([string]$r.out[0]).Trim() } else { '' } }
  function Has($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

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

  # ---------- kiểm tra điều kiện ----------
  Step 'Kiểm tra máy'
  $missing = @()

  $psv = $PSVersionTable.PSVersion
  if ($psv.Major -ge 5) { Row 'ok' 'PowerShell' "$psv" }
  else { Row 'bad' 'PowerShell' "$psv, cần 5.1 trở lên"; $missing += 'PowerShell 5.1+: cài Windows Management Framework 5.1 hoặc PowerShell 7 (winget install Microsoft.PowerShell)' }

  $nodeOk = $false
  if (Has 'node') {
    $nv = First-Line (Invoke-Native 'node' @('-v') $null)
    $nodeMajor = 0
    if ($nv -match '^v?(\d+)\.') { $nodeMajor = [int]$Matches[1] }
    if ($nodeMajor -ge $MinNode) { Row 'ok' 'Node.js' $nv; $nodeOk = $true }
    elseif ($nodeMajor -gt 0) { Row 'bad' 'Node.js' "$nv quá cũ, cần >= $MinNode"; $missing += "Node.js >= $MinNode`: winget install OpenJS.NodeJS.LTS  (rồi mở PowerShell mới)" }
    else { Row 'bad' 'Node.js' "không đọc được phiên bản ('node -v' trả về: $nv)"; $missing += 'Node.js chạy lỗi: cài lại bằng winget install OpenJS.NodeJS.LTS' }
  } else {
    Row 'bad' 'Node.js' 'chưa cài'
    $missing += "Node.js >= $MinNode`: winget install OpenJS.NodeJS.LTS  (hoặc tải ở https://nodejs.org), rồi mở PowerShell mới"
  }

  if (Has 'npm.cmd') { Row 'ok' 'npm' (First-Line (Invoke-Native 'npm.cmd' @('-v') $null)) }
  else { Row 'bad' 'npm' 'chưa có (đi kèm Node.js)'; if ($nodeOk) { $missing += 'npm: cài lại Node.js bằng winget install OpenJS.NodeJS.LTS (npm đi kèm)' } }

  $hasGit = Has 'git'
  if ($hasGit) { Row 'ok' 'git' ((First-Line (Invoke-Native 'git' @('--version') $null)) -replace '^git version ', '') }
  else { Row 'warn' 'git' 'không có, sẽ tải bản nén (nên cài: winget install Git.Git)' }

  try { Invoke-WebRequest -UseBasicParsing -Method Head -Uri 'https://github.com' -TimeoutSec 15 | Out-Null; Row 'ok' 'Kết nối GitHub' '' }
  catch { Row 'bad' 'Kết nối GitHub' "$($_.Exception.Message)"; $missing += 'Mạng tới github.com: kiểm tra Internet/proxy (đặt $env:HTTPS_PROXY nếu công ty dùng proxy)' }

  $pol = ''; $eff = ''
  try { $pol = [string](Get-ExecutionPolicy -Scope CurrentUser); $eff = [string](Get-ExecutionPolicy) } catch { }
  if ($eff -in @('Restricted', 'AllSigned')) { Row 'warn' 'Execution policy' "$eff · lệnh aic vẫn chạy (aic.cmd), nhưng 'aic update' và script .ps1 cần: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned" }
  else { Row 'ok' 'Execution policy' ($(if ($pol -and $pol -ne 'Undefined') { $pol } else { $eff })) }

  if (Has 'claude') {
    $st = Invoke-Native 'claude' @('auth', 'status') $null
    $txt = ($st.out -join ' ')
    if ($st.code -eq 0 -and $txt -match '"loggedIn"\s*:\s*true') { Row 'ok' 'Claude Code (claude)' 'đã đăng nhập' }
    elseif ($txt -match '"loggedIn"\s*:\s*false') { Row 'warn' 'Claude Code (claude)' 'chưa đăng nhập · chạy: claude  rồi /login' }
    else { Row 'ok' 'Claude Code (claude)' 'đã cài · nếu chưa đăng nhập: claude  rồi /login' }
  } else { Row 'warn' 'Claude Code (claude)' 'chưa cài · cài: irm https://claude.ai/install.ps1 | iex' }

  if (Has 'agy') { Row 'ok' 'Antigravity CLI (agy)' 'đã cài · đăng nhập một lần bằng: agy' }
  else { Row 'warn' 'Antigravity CLI (agy)' 'tuỳ chọn, để dùng Gemini: cài Google Antigravity rồi đăng nhập' }

  if ($missing.Count) {
    Fail 'Kiểm tra máy' 'Thiếu điều kiện để cài:' (($missing | ForEach-Object { "  • $_" }) -join "`n") $null
  }
  if ($CheckOnly) { Write-Host ''; Write-Host '✓ Máy đủ điều kiện cài aic.' -ForegroundColor Green; return }

  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
  $log = Join-Path $LogDir ("install-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')

  $cli = Join-Path $AppDir 'dist\cli.js'
  $oldVer = ''
  if (Test-Path $cli) { $oldVer = ((First-Line (Invoke-Native 'node' @($cli, '--version') $null)) -split ' ')[-1] }

  # ---------- tải mã nguồn ----------
  New-Item -ItemType Directory -Force -Path (Split-Path $AppDir) | Out-Null
  if ($hasGit) {
    if (Test-Path (Join-Path $AppDir '.git')) {
      Step 'Cập nhật mã nguồn (git)'
      Invoke-Native 'git' @('-C', $AppDir, 'remote', 'set-url', 'origin', $Repo) $log | Out-Null
      $r = Invoke-Native 'git' @('-C', $AppDir, 'fetch', '--quiet', '--depth', '1', 'origin', $Branch) $log
      if ($r.code -ne 0) { Fail 'Cập nhật mã nguồn (git fetch)' "git fetch lỗi (mã $($r.code)). Nhánh '$Branch' có tồn tại không? Mạng/proxy có chặn github.com không?" "Thử lại sau, hoặc gỡ rồi cài lại: & ([scriptblock]::Create((irm …/install.ps1))) -Uninstall" $log }
      $r = Invoke-Native 'git' @('-C', $AppDir, 'reset', '--quiet', '--hard', 'FETCH_HEAD') $log
      if ($r.code -ne 0) { Fail 'Cập nhật mã nguồn (git reset)' 'git reset lỗi: có file trong thư mục cài đang bị khoá (đóng aic/VS Code đang mở thư mục đó).' '' $log }
      Invoke-Native 'git' @('-C', $AppDir, 'clean', '-fdq', '-e', 'node_modules', '-e', '.aic-install.json') $log | Out-Null
    } else {
      Step 'Tải mã nguồn (git clone)'
      if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
      $r = Invoke-Native 'git' @('clone', '--quiet', '--depth', '1', '--branch', $Branch, $Repo, $AppDir) $log
      if ($r.code -ne 0) { Fail 'Tải mã nguồn (git clone)' "git clone lỗi (mã $($r.code)). Kiểm tra mạng/proxy và nhánh '$Branch'." '' $log }
    }
    Ok (First-Line (Invoke-Native 'git' @('-C', $AppDir, 'log', '-1', '--format=%h %s') $null))
  } else {
    Step 'Tải mã nguồn (không có git, dùng bản nén)'
    $slug = $Repo -replace '^(https?://|git@)github\.com[:/]', '' -replace '\.git$', ''
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("aic-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    $zip = Join-Path $tmp 'src.zip'
    try { Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$slug/zip/refs/heads/$Branch" -OutFile $zip }
    catch { Fail 'Tải mã nguồn (bản nén)' "Không tải được $slug@$Branch`: $($_.Exception.Message)" 'Kiểm tra mạng/proxy, hoặc cài git: winget install Git.Git' $null }
    try { Expand-Archive -Path $zip -DestinationPath $tmp -Force }
    catch { Fail 'Giải nén mã nguồn' "$($_.Exception.Message)" '' $null }
    $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
    if (-not $inner) { Fail 'Giải nén mã nguồn' 'File nén không có thư mục mã nguồn.' '' $null }
    if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
    Move-Item $inner.FullName $AppDir
    Remove-Item -Recurse -Force $tmp
    Ok "đã tải $slug@$Branch"
  }

  # ---------- build ----------
  Step 'Cài phụ thuộc (npm)'
  Push-Location $AppDir
  try {
    $npmArgs = if (Test-Path 'package-lock.json') { @('ci', '--no-audit', '--no-fund', '--loglevel=error') } else { @('install', '--no-audit', '--no-fund', '--loglevel=error') }
    $r = Invoke-Native 'npm.cmd' $npmArgs $log
    if ($r.code -ne 0) {
      Fail "Cài phụ thuộc (npm $($npmArgs[0]))" "npm $($npmArgs[0]) lỗi (mã $($r.code))." 'Thường do mạng/proxy npm (npm config get registry), ổ đĩa đầy, hoặc file bị khoá bởi trình diệt virus. Đóng các cửa sổ aic đang chạy rồi chạy lại lệnh cài.' $log
    }
    Ok 'xong'
    Step 'Build'
    $r = Invoke-Native 'npm.cmd' @('run', '--silent', 'build') $log
    if ($r.code -ne 0) { Fail 'Build (npm run build)' "Build lỗi (mã $($r.code))." 'Gửi log bên dưới khi báo lỗi.' $log }
  } finally { Pop-Location }
  $newVer = ((First-Line (Invoke-Native 'node' @($cli, '--version') $log)) -split ' ')[-1]
  if (-not $newVer) { Fail 'Kiểm tra bản vừa build' "Không chạy được node $cli --version" '' $log }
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
  $newTerm = $false
  if ($env:AIC_NO_MODIFY_PATH -eq '1') {
    Warn "Không sửa PATH (AIC_NO_MODIFY_PATH=1). Tự thêm $BinDir vào PATH."
  } elseif (-not ($userPath.Split(';') | Where-Object { $_ -and $_.TrimEnd('\') -ieq $BinDir.TrimEnd('\') })) {
    try {
      [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ";$BinDir").TrimStart(';')), 'User')
      Ok "đã thêm $BinDir vào PATH của người dùng"
      $newTerm = $true
    } catch {
      Warn "Không sửa được PATH ($($_.Exception.Message)). Tự thêm $BinDir vào PATH: Settings → Environment Variables."
    }
  }
  if (-not ($env:Path.Split(';') -contains $BinDir)) { $env:Path = "$env:Path;$BinDir" }

  Write-Host ''
  if ($oldVer -and $oldVer -ne $newVer) { Write-Host "✓ Đã cập nhật ai-centralize $oldVer → $newVer" -ForegroundColor Green }
  elseif ($oldVer) { Write-Host "✓ ai-centralize $newVer đã là bản mới nhất (đã build lại)" -ForegroundColor Green }
  else { Write-Host "✓ Đã cài ai-centralize $newVer" -ForegroundColor Green }
  if ($newTerm) { Warn 'Mở cửa sổ PowerShell/Terminal MỚI để dùng lệnh aic (cửa sổ này vẫn dùng được ngay).' }
  Write-Host '  Chạy: aic · Cập nhật: aic update · Gỡ: aic uninstall'
  Write-Host ''
} $__aicArgs
  $__aicCode = 0
} catch {
  $__aicCode = 1
  $e = $_.Exception
  Write-Host ''
  if ($e.Data -and $e.Data['aic']) {
    Write-Host "✗ Lỗi ở bước: $($e.Message)" -ForegroundColor Red
    if ($e.Data['why']) { Write-Host "  $($e.Data['why'])" }
    if ($e.Data['fix']) { Write-Host "$($e.Data['fix'])" -ForegroundColor Yellow }
    $l = $e.Data['log']
    if ($l -and (Test-Path $l)) {
      Write-Host ''
      Write-Host "  Log: $l (25 dòng cuối):" -ForegroundColor DarkGray
      Get-Content $l -Tail 25 | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
    }
  } else {
    # Lỗi không lường trước: in ngắn gọn kèm vị trí, không in stack trace.
    Write-Host "✗ Cài đặt dừng do lỗi: $($e.Message)" -ForegroundColor Red
    if ($_.InvocationInfo -and $_.InvocationInfo.ScriptLineNumber) { Write-Host "  (dòng $($_.InvocationInfo.ScriptLineNumber): $($_.InvocationInfo.Line.Trim()))" -ForegroundColor DarkGray }
    Write-Host '  Chạy lại với -Check để xem máy thiếu gì, hoặc gửi thông báo này khi báo lỗi.' -ForegroundColor Yellow
  }
  Write-Host ''
}
$global:LASTEXITCODE = $__aicCode
# Chạy bằng -File / -Command (ví dụ aic update): trả mã thoát. Chạy bằng iex trong cửa sổ của bạn: không đóng cửa sổ.
if ($__aicIsChild -and $__aicCode -ne 0) { exit $__aicCode }
Remove-Variable __aicArgs, __aicIsFile, __aicIsChild, __aicCode -ErrorAction SilentlyContinue
