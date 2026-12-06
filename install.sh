#!/usr/bin/env bash
# Cài / cập nhật / gỡ ai-centralize trên macOS và Linux.
#
#   Cài hoặc cập nhật:  curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash
#                       (không có curl: wget -qO- …/install.sh | bash)
#   Gỡ:                 curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash -s -- --uninstall
#   Gỡ cả cấu hình:     ... | bash -s -- --uninstall --purge
#   Chỉ kiểm tra máy:   ... | bash -s -- --check
#
# Biến môi trường (tuỳ chọn):
#   AIC_REPO         repo git (mặc định https://github.com/neihc1405/ai-ide-centralize.git)
#   AIC_BRANCH       nhánh (mặc định main)
#   AIC_INSTALL_DIR  nơi đặt mã nguồn (mặc định ~/.ai-centralize/app)
#   AIC_BIN_DIR      nơi đặt lệnh `aic` (mặc định ~/.local/bin)
#   AIC_NO_MODIFY_PATH=1  không sửa file cấu hình shell
set -euo pipefail

REPO="${AIC_REPO:-https://github.com/neihc1405/ai-ide-centralize.git}"
BRANCH="${AIC_BRANCH:-main}"
APP_DIR="${AIC_INSTALL_DIR:-$HOME/.ai-centralize/app}"
BIN_DIR="${AIC_BIN_DIR:-$HOME/.local/bin}"
CONFIG_DIR="${AIC_HOME:-$HOME/.ai-centralize}"
MIN_NODE=20
OS="$(uname -s)"
SLUG="$(printf '%s' "$REPO" | sed -E 's#^(https?://|git@)github\.com[:/]##; s#\.git$##')"

UNINSTALL=0
PURGE=0
CHECK_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --uninstall) UNINSTALL=1 ;;
    --purge) PURGE=1 ;;
    --check) CHECK_ONLY=1 ;;
    --branch=*) BRANCH="${1#*=}" ;;
    --branch) shift; BRANCH="${1:-main}" ;;
    -h|--help) echo "Tuỳ chọn: --uninstall [--purge] | --check | --branch <nhánh>. Xem docs/INSTALL.md"; exit 0 ;;
    *) echo "⚠ Bỏ qua tuỳ chọn không biết: $1" ;;
  esac
  shift
done

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[38;5;173m'; D=$'\033[90m'; N=$'\033[0m'
else
  B=""; G=""; Y=""; R=""; O=""; D=""; N=""
fi
step() { printf '%s⏺%s %s\n' "$O" "$N" "$*"; }
ok()   { printf '  %s⎿ %s%s\n' "$D" "$*" "$N"; }
warn() { printf '%s⚠ %s%s\n' "$Y" "$*" "$N"; }
row() { # row ok|warn|bad "tên" "chi tiết"
  case "$1" in
    ok) printf '  %s✓%s %s' "$G" "$N" "$2" ;;
    warn) printf '  %s○%s %s' "$Y" "$N" "$2" ;;
    *) printf '  %s✗%s %s' "$R" "$N" "$2" ;;
  esac
  if [ -n "${3:-}" ]; then printf ' %s· %s%s\n' "$D" "$3" "$N"; else printf '\n'; fi
}
LOG=""
# fail "bước" "vì sao" ["cách sửa"]: báo lỗi rõ ràng, kèm cuối log nếu có, rồi thoát 1.
fail() {
  printf '\n%s✗ Lỗi ở bước: %s%s\n' "$R" "$1" "$N" >&2
  [ -n "${2:-}" ] && printf '  %s\n' "$2" >&2
  [ -n "${3:-}" ] && printf '%s%s%s\n' "$Y" "$3" "$N" >&2
  if [ -n "$LOG" ] && [ -s "$LOG" ]; then
    printf '\n  %sLog: %s (25 dòng cuối):%s\n' "$D" "$LOG" "$N" >&2
    tail -n 25 "$LOG" | sed 's/^/    /' >&2
  fi
  echo >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }
# Lỗi bất ngờ (set -e): nói rõ dòng nào thay vì im lặng thoát.
trap 'rc=$?; [ $rc -ne 0 ] && printf "%s✗ Cài đặt dừng ở dòng %s (mã %s). Chạy lại với --check để xem máy thiếu gì.%s\n" "$R" "$LINENO" "$rc" "$N" >&2' ERR

# Gợi ý lệnh cài theo hệ điều hành / trình quản lý gói.
pm_hint() { # pm_hint node|git|curl
  local what="$1"
  if [ "$OS" = Darwin ]; then
    if has brew; then
      case "$what" in node) echo "brew install node" ;; *) echo "brew install $what" ;; esac
    else
      case "$what" in
        node) echo "tải bản LTS ở https://nodejs.org, hoặc cài Homebrew (https://brew.sh) rồi: brew install node" ;;
        git) echo "xcode-select --install   (hoặc Homebrew: brew install git)" ;;
        *) echo "cài Homebrew (https://brew.sh) rồi: brew install $what" ;;
      esac
    fi
    return
  fi
  local pm=""
  for p in apt-get dnf yum pacman zypper apk; do has "$p" && { pm="$p"; break; }; done
  if [ "$what" = node ]; then
    echo "dùng nvm (không cần sudo): curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash  rồi mở terminal mới và: nvm install --lts"
    return
  fi
  case "$pm" in
    apt-get) echo "sudo apt-get install -y $what" ;;
    dnf) echo "sudo dnf install -y $what" ;;
    yum) echo "sudo yum install -y $what" ;;
    pacman) echo "sudo pacman -S $what" ;;
    zypper) echo "sudo zypper install $what" ;;
    apk) echo "sudo apk add $what" ;;
    *) echo "cài gói $what của bản phân phối" ;;
  esac
}

# Tải URL ra stdout bằng curl hoặc wget.
fetch() {
  if has curl; then curl -fsSL --max-time 120 "$1"
  elif has wget; then wget -qO- --timeout=120 "$1"
  else return 127; fi
}

# ---------- gỡ cài đặt ----------
if [ "$UNINSTALL" = 1 ]; then
  step "Gỡ ai-centralize"
  rm -f "$BIN_DIR/aic" && ok "đã xoá $BIN_DIR/aic"
  rm -rf "$APP_DIR" && ok "đã xoá $APP_DIR"
  rm -f "$HOME/.config/fish/conf.d/ai-centralize.fish"
  if [ "$PURGE" = 1 ]; then
    rm -rf "$CONFIG_DIR" && ok "đã xoá cấu hình và lịch sử $CONFIG_DIR"
  else
    ok "giữ cấu hình và lịch sử ở $CONFIG_DIR (thêm --purge để xoá)"
  fi
  exit 0
fi

printf '\n%s✻ Cài đặt ai-centralize%s %s(%s · nhánh %s)%s\n\n' "$B" "$N" "$D" "$OS" "$BRANCH" "$N"

# ---------- kiểm tra điều kiện ----------
step "Kiểm tra máy"
MISSING=()

NODE_OK=0
if has node; then
  NV="$(node -v 2>/dev/null || true)"
  NODE_MAJOR="$(printf '%s' "$NV" | sed -nE 's/^v?([0-9]+)\..*/\1/p')"
  if [ -n "$NODE_MAJOR" ] && [ "$NODE_MAJOR" -ge "$MIN_NODE" ]; then
    row ok "Node.js" "$NV"; NODE_OK=1
  elif [ -n "$NODE_MAJOR" ]; then
    row bad "Node.js" "$NV quá cũ, cần >= $MIN_NODE"
    MISSING+=("Node.js >= $MIN_NODE: $(pm_hint node)$(has nvm && echo '  (đang có nvm: nvm install --lts && nvm alias default lts/*)')")
  else
    row bad "Node.js" "không đọc được phiên bản (node -v: ${NV:-trống})"
    MISSING+=("Node.js chạy lỗi, cài lại: $(pm_hint node)")
  fi
else
  row bad "Node.js" "chưa cài"
  MISSING+=("Node.js >= $MIN_NODE: $(pm_hint node)")
fi

if has npm; then row ok "npm" "$(npm -v 2>/dev/null || echo '?')"
else
  row bad "npm" "chưa có"
  [ "$NODE_OK" = 1 ] && MISSING+=("npm: $( [ "$OS" = Darwin ] && echo 'cài lại Node (npm đi kèm)' || pm_hint npm)")
fi

HAS_GIT=0
if has git; then HAS_GIT=1; row ok "git" "$(git --version 2>/dev/null | sed 's/^git version //')"
else row warn "git" "không có, sẽ tải bản nén (nên cài: $(pm_hint git))"; fi

if has curl || has wget; then
  has curl && DL="curl" || DL="wget"
  case "$REPO" in
    http*://*|git@*)
      if ! fetch "https://github.com" >/dev/null 2>&1 && ! fetch "https://raw.githubusercontent.com/$SLUG/HEAD/package.json" >/dev/null 2>&1; then
        row bad "Kết nối GitHub" "không tới được github.com"
        MISSING+=("Mạng tới github.com: kiểm tra Internet/proxy (export HTTPS_PROXY=… nếu cần)")
      else
        row ok "Kết nối GitHub" ""
      fi ;;
  esac
else
  DL=""
  row bad "curl / wget" "không có"
  [ "$HAS_GIT" = 1 ] || MISSING+=("curl hoặc git để tải mã nguồn: $(pm_hint curl)")
fi
if [ "${#MISSING[@]}" -eq 0 ]; then
  BR_OK=1
  if [ "$HAS_GIT" = 1 ]; then
    git ls-remote --exit-code --heads "$REPO" "$BRANCH" >/dev/null 2>&1 || BR_OK=0
  elif [ -n "$DL" ]; then
    fetch "https://raw.githubusercontent.com/$SLUG/$BRANCH/package.json" >/dev/null 2>&1 || BR_OK=0
  fi
  if [ "$BR_OK" = 1 ]; then row ok "Nhánh $BRANCH" "$SLUG"
  else
    row bad "Nhánh $BRANCH" "không thấy trong $SLUG"
    MISSING+=("Nhánh '$BRANCH' không có trong $REPO: bỏ AIC_BRANCH/--branch để dùng main (repo riêng tư thì cần đăng nhập git: gh auth login)")
  fi
fi
if [ "$HAS_GIT" = 0 ] && ! has tar; then MISSING+=("tar để giải nén: $(pm_hint tar)"); fi

if has claude || [ -x "$HOME/.local/bin/claude" ]; then
  CL="$(command -v claude || echo "$HOME/.local/bin/claude")"
  ST="$("$CL" auth status 2>/dev/null || true)"
  case "$ST" in
    *'"loggedIn": true'*|*'"loggedIn":true'*) row ok "Claude Code (claude)" "đã đăng nhập" ;;
    *'"loggedIn": false'*|*'"loggedIn":false'*) row warn "Claude Code (claude)" "chưa đăng nhập · chạy: claude  rồi /login" ;;
    *) row ok "Claude Code (claude)" "đã cài · nếu chưa đăng nhập: claude  rồi /login" ;;
  esac
else
  row warn "Claude Code (claude)" "chưa cài · cài: curl -fsSL https://claude.ai/install.sh | bash"
fi
if has agy || [ -x "$HOME/.local/bin/agy" ]; then row ok "Antigravity CLI (agy)" "đã cài · đăng nhập một lần bằng: agy"
else row warn "Antigravity CLI (agy)" "tuỳ chọn, để dùng Gemini: cài Google Antigravity rồi đăng nhập"; fi

if [ "${#MISSING[@]}" -gt 0 ]; then
  msg=""
  for m in "${MISSING[@]}"; do msg="$msg  • $m"$'\n'; done
  fail "Kiểm tra máy" "Thiếu điều kiện để cài:" "${msg%$'\n'}"
fi
if [ "$CHECK_ONLY" = 1 ]; then printf '\n%s✓ Máy đủ điều kiện cài aic.%s\n' "$G" "$N"; exit 0; fi

LOG="$(mktemp "${TMPDIR:-/tmp}/aic-install.XXXXXX")"

OLD_VER=""
[ -f "$APP_DIR/dist/cli.js" ] && OLD_VER="$(node "$APP_DIR/dist/cli.js" --version 2>/dev/null | awk '{print $NF}' || true)"

# ---------- tải mã nguồn ----------
mkdir -p "$(dirname "$APP_DIR")"
if [ "$HAS_GIT" = 1 ]; then
  if [ -d "$APP_DIR/.git" ]; then
    step "Cập nhật mã nguồn (git)"
    git -C "$APP_DIR" remote set-url origin "$REPO" >>"$LOG" 2>&1 || true
    git -C "$APP_DIR" fetch --quiet --depth 1 origin "$BRANCH" >>"$LOG" 2>&1 \
      || fail "Cập nhật mã nguồn (git fetch)" "git fetch lỗi. Nhánh '$BRANCH' có tồn tại không? Mạng/proxy có chặn github.com không?" "Thử lại sau, hoặc gỡ rồi cài lại: … | bash -s -- --uninstall"
    git -C "$APP_DIR" reset --quiet --hard FETCH_HEAD >>"$LOG" 2>&1 || fail "Cập nhật mã nguồn (git reset)" "git reset lỗi."
    git -C "$APP_DIR" clean -fdq -e node_modules -e .aic-install.json >>"$LOG" 2>&1 || true
  else
    step "Tải mã nguồn (git clone)"
    rm -rf "$APP_DIR"
    git clone --quiet --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR" >>"$LOG" 2>&1 \
      || fail "Tải mã nguồn (git clone)" "git clone lỗi. Kiểm tra mạng/proxy và nhánh '$BRANCH'."
  fi
  ok "$(git -C "$APP_DIR" log -1 --format='%h %s')"
else
  step "Tải mã nguồn (không có git, dùng bản nén qua $DL)"
  TMP="$(mktemp -d)"
  fetch "https://codeload.github.com/$SLUG/tar.gz/refs/heads/$BRANCH" >"$TMP/src.tgz" 2>>"$LOG" \
    || fail "Tải mã nguồn (bản nén)" "Không tải được $SLUG@$BRANCH." "Kiểm tra mạng/proxy, hoặc cài git: $(pm_hint git)"
  tar -xzf "$TMP/src.tgz" -C "$TMP" >>"$LOG" 2>&1 || fail "Giải nén mã nguồn" "File tải về không phải tar.gz hợp lệ."
  rm -rf "$APP_DIR"
  mv "$TMP"/*/ "$APP_DIR"
  rm -rf "$TMP"
  ok "đã tải $SLUG@$BRANCH"
fi

# ---------- build ----------
cd "$APP_DIR"
if [ -f package-lock.json ]; then NPM_CMD=ci; else NPM_CMD=install; fi
step "Cài phụ thuộc (npm $NPM_CMD)"
npm "$NPM_CMD" --no-audit --no-fund --loglevel=error >>"$LOG" 2>&1 \
  || fail "Cài phụ thuộc (npm $NPM_CMD)" "npm $NPM_CMD lỗi." "Thường do mạng/proxy npm (npm config get registry), ổ đĩa đầy, hoặc quyền thư mục (đừng dùng sudo). Chạy lại lệnh cài."
ok "xong"
step "Build"
npm run --silent build >>"$LOG" 2>&1 || fail "Build (npm run build)" "Build lỗi." "Gửi log bên dưới khi báo lỗi."
NEW_VER="$(node "$APP_DIR/dist/cli.js" --version 2>>"$LOG" | awk '{print $NF}')" || true
[ -n "$NEW_VER" ] || fail "Kiểm tra bản vừa build" "Không chạy được node $APP_DIR/dist/cli.js --version"
ok "ai-centralize $NEW_VER"

# ---------- lệnh aic ----------
step "Tạo lệnh aic"
mkdir -p "$BIN_DIR" 2>>"$LOG" || fail "Tạo lệnh aic" "Không tạo được $BIN_DIR (quyền?)." "Đặt chỗ khác: AIC_BIN_DIR=\$HOME/bin rồi chạy lại."
cat > "$BIN_DIR/aic" <<EOF || fail "Tạo lệnh aic" "Không ghi được $BIN_DIR/aic (quyền?)." "Đặt chỗ khác: AIC_BIN_DIR=\$HOME/bin rồi chạy lại."
#!/bin/sh
# Tạo bởi install.sh của ai-centralize. Cập nhật: aic update · Gỡ: aic uninstall
exec node "$APP_DIR/dist/cli.js" "\$@"
EOF
chmod +x "$BIN_DIR/aic"
cat > "$APP_DIR/.aic-install.json" <<EOF
{"repo":"$REPO","branch":"$BRANCH","appDir":"$APP_DIR","binDir":"$BIN_DIR","os":"$OS"}
EOF
ok "$BIN_DIR/aic"

# ---------- PATH ----------
NEW_TERM=""
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    LINE="export PATH=\"$BIN_DIR:\$PATH\""
    SH="$(basename "${SHELL:-sh}")"
    if [ "${AIC_NO_MODIFY_PATH:-}" = 1 ]; then
      warn "$BIN_DIR chưa có trong PATH. Thêm vào file cấu hình shell: $LINE"
    elif [ "$SH" = fish ]; then
      FISH="$HOME/.config/fish/conf.d/ai-centralize.fish"
      mkdir -p "$(dirname "$FISH")"
      printf '# ai-centralize\nfish_add_path -g %s\n' "$BIN_DIR" > "$FISH"
      ok "đã thêm $BIN_DIR vào PATH trong $FISH"
      NEW_TERM="mở terminal mới"
    else
      case "$SH" in
        zsh)  RCS=("${ZDOTDIR:-$HOME}/.zshrc") ;;
        bash) if [ "$OS" = Darwin ]; then RCS=("$HOME/.bash_profile" "$HOME/.bashrc"); else RCS=("$HOME/.bashrc" "$HOME/.profile"); fi ;;
        *)    RCS=("$HOME/.profile") ;;
      esac
      for RC in "${RCS[@]}"; do
        if ! grep -qsF "$LINE" "$RC"; then
          if printf '\n# ai-centralize\n%s\n' "$LINE" >> "$RC" 2>/dev/null; then ok "đã thêm $BIN_DIR vào PATH trong $RC"
          else warn "Không ghi được $RC. Tự thêm dòng: $LINE"; fi
        fi
      done
      NEW_TERM="mở terminal mới (hoặc chạy: source ${RCS[0]})"
    fi
    ;;
esac

rm -f "$LOG"
echo
if [ -n "$OLD_VER" ] && [ "$OLD_VER" != "$NEW_VER" ]; then
  printf '%s✓ Đã cập nhật ai-centralize %s → %s%s\n' "$G" "$OLD_VER" "$NEW_VER" "$N"
elif [ -n "$OLD_VER" ]; then
  printf '%s✓ ai-centralize %s đã là bản mới nhất (đã build lại)%s\n' "$G" "$NEW_VER" "$N"
else
  printf '%s✓ Đã cài ai-centralize %s%s\n' "$G" "$NEW_VER" "$N"
fi
[ -n "$NEW_TERM" ] && warn "Để dùng lệnh aic: $NEW_TERM."
printf '  Chạy: %saic%s · Cập nhật: %saic update%s · Gỡ: %saic uninstall%s\n\n' "$B" "$N" "$B" "$N" "$B" "$N"
