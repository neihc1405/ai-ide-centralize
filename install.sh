#!/usr/bin/env bash
# Cài / cập nhật / gỡ ai-centralize trên macOS và Linux.
#
#   Cài hoặc cập nhật:  curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash
#   Gỡ:                 curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash -s -- --uninstall
#   Gỡ cả cấu hình:     ... | bash -s -- --uninstall --purge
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

UNINSTALL=0
PURGE=0
for a in "$@"; do
  case "$a" in
    --uninstall) UNINSTALL=1 ;;
    --purge) PURGE=1 ;;
    --branch=*) BRANCH="${a#*=}" ;;
    -h|--help) sed -n '2,13p' "$0" 2>/dev/null || true; exit 0 ;;
  esac
done

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[38;5;173m'; D=$'\033[90m'; N=$'\033[0m'
else
  B=""; G=""; Y=""; R=""; O=""; D=""; N=""
fi
step() { printf '%s⏺%s %s\n' "$O" "$N" "$*"; }
ok()   { printf '  %s⎿ %s%s\n' "$D" "$*" "$N"; }
warn() { printf '%s⚠ %s%s\n' "$Y" "$*" "$N"; }
die()  { printf '%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }

# ---------- gỡ cài đặt ----------
if [ "$UNINSTALL" = 1 ]; then
  step "Gỡ ai-centralize"
  rm -f "$BIN_DIR/aic" && ok "đã xoá $BIN_DIR/aic"
  rm -rf "$APP_DIR" && ok "đã xoá $APP_DIR"
  if [ "$PURGE" = 1 ]; then
    rm -rf "$CONFIG_DIR" && ok "đã xoá cấu hình và lịch sử $CONFIG_DIR"
  else
    ok "giữ cấu hình và lịch sử ở $CONFIG_DIR (thêm --purge để xoá)"
  fi
  exit 0
fi

printf '\n%s✻ Cài đặt ai-centralize%s %s(%s · nhánh %s)%s\n\n' "$B" "$N" "$D" "$(uname -s)" "$BRANCH" "$N"

# ---------- kiểm tra Node.js ----------
step "Kiểm tra Node.js"
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  case "$(uname -s)" in
    Darwin) hint="brew install node   (hoặc tải từ https://nodejs.org)" ;;
    *)      hint="dùng nvm: https://github.com/nvm-sh/nvm  rồi  nvm install --lts   (hoặc gói nodejs của bản phân phối)" ;;
  esac
  die "Cần Node.js >= $MIN_NODE và npm. Cài bằng: $hint"
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge "$MIN_NODE" ] || die "Node.js $(node -v) quá cũ, cần >= $MIN_NODE."
ok "node $(node -v) · npm $(npm -v)"

OLD_VER=""
[ -f "$APP_DIR/dist/cli.js" ] && OLD_VER="$(node "$APP_DIR/dist/cli.js" --version 2>/dev/null | awk '{print $NF}' || true)"

# ---------- tải mã nguồn ----------
mkdir -p "$(dirname "$APP_DIR")"
if command -v git >/dev/null 2>&1; then
  if [ -d "$APP_DIR/.git" ]; then
    step "Cập nhật mã nguồn (git)"
    git -C "$APP_DIR" remote set-url origin "$REPO"
    git -C "$APP_DIR" fetch --quiet --depth 1 origin "$BRANCH"
    git -C "$APP_DIR" reset --quiet --hard FETCH_HEAD
    git -C "$APP_DIR" clean -fdq -e node_modules -e .aic-install.json
  else
    step "Tải mã nguồn (git clone)"
    rm -rf "$APP_DIR"
    git clone --quiet --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR"
  fi
  ok "$(git -C "$APP_DIR" log -1 --format='%h %s')"
else
  step "Tải mã nguồn (không có git, dùng bản nén)"
  command -v curl >/dev/null 2>&1 || die "Cần git hoặc curl."
  SLUG="$(printf '%s' "$REPO" | sed -E 's#^(https?://|git@)github\.com[:/]##; s#\.git$##')"
  TMP="$(mktemp -d)"
  curl -fsSL "https://codeload.github.com/$SLUG/tar.gz/refs/heads/$BRANCH" | tar -xz -C "$TMP"
  rm -rf "$APP_DIR"
  mv "$TMP"/*/ "$APP_DIR"
  rm -rf "$TMP"
  ok "đã tải $SLUG@$BRANCH"
fi

# ---------- build ----------
step "Cài phụ thuộc và build"
cd "$APP_DIR"
if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --loglevel=error >/dev/null; else npm install --no-audit --no-fund --loglevel=error >/dev/null; fi
npm run --silent build >/dev/null
NEW_VER="$(node "$APP_DIR/dist/cli.js" --version | awk '{print $NF}')"
ok "ai-centralize $NEW_VER"

# ---------- lệnh aic ----------
step "Tạo lệnh aic"
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/aic" <<EOF
#!/bin/sh
# Tạo bởi install.sh của ai-centralize. Cập nhật: aic update · Gỡ: aic uninstall
exec node "$APP_DIR/dist/cli.js" "\$@"
EOF
chmod +x "$BIN_DIR/aic"
cat > "$APP_DIR/.aic-install.json" <<EOF
{"repo":"$REPO","branch":"$BRANCH","appDir":"$APP_DIR","binDir":"$BIN_DIR","os":"$(uname -s)"}
EOF
ok "$BIN_DIR/aic"

# ---------- PATH ----------
case ":$PATH:" in
  *":$BIN_DIR:"*) PATH_OK=1 ;;
  *) PATH_OK=0 ;;
esac
if [ "$PATH_OK" = 0 ]; then
  LINE="export PATH=\"$BIN_DIR:\$PATH\""
  case "$(basename "${SHELL:-sh}")" in
    zsh)  RC="$HOME/.zshrc" ;;
    bash) if [ "$(uname -s)" = Darwin ]; then RC="$HOME/.bash_profile"; else RC="$HOME/.bashrc"; fi ;;
    fish) RC="" ;;
    *)    RC="$HOME/.profile" ;;
  esac
  if [ "${AIC_NO_MODIFY_PATH:-}" = 1 ]; then
    warn "$BIN_DIR chưa có trong PATH. Thêm vào file cấu hình shell: $LINE"
  elif [ -n "$RC" ]; then
    if ! grep -qsF "$LINE" "$RC"; then
      printf '\n# ai-centralize\n%s\n' "$LINE" >> "$RC"
      ok "đã thêm $BIN_DIR vào PATH trong $RC"
    fi
    warn "Mở terminal mới (hoặc chạy: source $RC) để dùng lệnh aic."
  else
    warn "Thêm $BIN_DIR vào PATH: fish_add_path $BIN_DIR"
  fi
fi

# ---------- kiểm tra claude / agy ----------
step "Kiểm tra nền tảng AI"
if command -v claude >/dev/null 2>&1 || [ -x "$HOME/.local/bin/claude" ]; then
  ok "claude: có (đăng nhập một lần bằng: claude rồi /login)"
else
  warn "Chưa có Claude Code. Cài: curl -fsSL https://claude.ai/install.sh | bash"
fi
if command -v agy >/dev/null 2>&1 || [ -x "$HOME/.local/bin/agy" ]; then
  ok "agy: có"
else
  warn "Chưa có Antigravity CLI (agy): cài từ Google Antigravity rồi đăng nhập một lần, nếu muốn dùng Gemini."
fi

echo
if [ -n "$OLD_VER" ] && [ "$OLD_VER" != "$NEW_VER" ]; then
  printf '%s✓ Đã cập nhật ai-centralize %s → %s%s\n' "$G" "$OLD_VER" "$NEW_VER" "$N"
elif [ -n "$OLD_VER" ]; then
  printf '%s✓ ai-centralize %s đã là bản mới nhất (đã build lại)%s\n' "$G" "$NEW_VER" "$N"
else
  printf '%s✓ Đã cài ai-centralize %s%s\n' "$G" "$NEW_VER" "$N"
fi
printf '  Chạy: %saic%s · Cập nhật: %saic update%s · Gỡ: %saic uninstall%s\n\n' "$B" "$N" "$B" "$N" "$B" "$N"
