# Cài đặt ai-centralize (aic)

`aic` là CLI chat gọi **Claude Code** (`claude`, gói Claude Pro/Max) và **Antigravity CLI** (`agy`, gói Google AI Pro) đã đăng nhập sẵn trên máy bạn.

- **Không cần API key.** aic không đọc token và không gọi thẳng HTTP tới nhà cung cấp.
- **Hạn mức dùng là hạn mức gói** bạn đã mua.
- **Chỉ cần một trong hai CLI.** Có cả hai thì dùng được orchestrator chia việc giữa Claude và Gemini.

Mục lục:
1. [Yêu cầu](#1-yêu-cầu)
2. [Cài Node.js và git](#2-cài-nodejs-và-git)
3. [Cài và đăng nhập claude, agy](#3-cài-và-đăng-nhập-claude-agy)
4. [Cài aic bằng một lệnh](#4-cài-aic-bằng-một-lệnh)
5. [Cài thủ công từ mã nguồn](#5-cài-thủ-công-từ-mã-nguồn)
6. [Thêm aic vào PATH](#6-thêm-aic-vào-path)
7. [Chạy lần đầu và chọn model](#7-chạy-lần-đầu-và-chọn-model)
8. [Kiểm tra cài đặt](#8-kiểm-tra-cài-đặt)
9. [Cập nhật và gỡ](#9-cập-nhật-và-gỡ)
10. [Dữ liệu lưu ở đâu](#10-dữ-liệu-lưu-ở-đâu)
11. [Lỗi thường gặp](#11-lỗi-thường-gặp)
12. [Câu hỏi thường gặp](#12-câu-hỏi-thường-gặp)

## 1. Yêu cầu

| Thành phần | Bắt buộc? | Ghi chú |
|---|---|---|
| Node.js **20 trở lên** (kèm npm) | Có | Kiểm tra: `node -v` |
| git | Nên có | Không có git thì trình cài tải bản nén bằng `curl` |
| `claude` (Claude Code) đã đăng nhập | Ít nhất một trong hai | Dùng gói Claude Pro/Max |
| `agy` (Antigravity CLI) đã đăng nhập | Ít nhất một trong hai | Dùng gói Google AI Pro |
| Terminal | Có | macOS Terminal/iTerm2, Linux, Windows Terminal + PowerShell 5.1 hoặc 7 |

## 2. Cài Node.js và git

**macOS** (cần [Homebrew](https://brew.sh)):

```bash
brew install node git
node -v        # v20 trở lên
```

**Linux.** Nên dùng nvm để có Node mới (xem lệnh cài nvm mới nhất tại <https://github.com/nvm-sh/nvm>):

```bash
# sau khi cài nvm, mở terminal mới rồi:
nvm install --lts
node -v
sudo apt install -y git      # Debian/Ubuntu · Fedora: sudo dnf install -y git
```

Gói `nodejs` mặc định của nhiều bản phân phối đã cũ (dưới 20). Nếu dùng gói đó, nhớ kiểm tra `node -v`.

**Windows** (PowerShell):

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
# mở lại terminal rồi kiểm tra
node -v
git --version
```

## 3. Cài và đăng nhập claude, agy

### Claude Code (`claude`)

Cài bản native (khuyến nghị):

```bash
curl -fsSL https://claude.ai/install.sh | bash          # macOS / Linux
```

```powershell
irm https://claude.ai/install.ps1 | iex                 # Windows
```

Hoặc cài qua npm: `npm install -g @anthropic-ai/claude-code`.

Đăng nhập một lần bằng tài khoản có gói Claude Pro/Max:

```bash
claude auth login       # hoặc: chạy `claude`, gõ /login rồi làm theo trình duyệt
claude auth status      # kiểm tra đã đăng nhập
```

Chọn đăng nhập bằng **tài khoản Claude (gói đăng ký)**, không chọn API key. aic tự bỏ `ANTHROPIC_API_KEY` khỏi môi trường khi gọi `claude`, để chắc chắn chỉ dùng gói.

### Antigravity CLI (`agy`)

Cài theo hướng dẫn chính thức của Google Antigravity. Sau khi cài:

```bash
agy install       # thêm agy vào PATH và cấu hình shell (nếu trình cài chưa làm)
agy               # chạy một lần, đăng nhập bằng tài khoản Google có gói Google AI Pro
agy usage         # kiểm tra: hiện % hạn mức 5 giờ và tuần
agy models        # danh sách model, ví dụ gemini-4-carbon-low, gemini-4-hydrogen-low
```

## 4. Cài aic bằng một lệnh

**macOS / Linux:**

```bash
curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1 | iex
```

Chỉ kiểm tra máy có đủ điều kiện, chưa cài gì:

```bash
curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash -s -- --check
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1))) -Check
```

Không có `curl` thì dùng `wget -qO- …/install.sh | bash`.

Trình cài làm các bước sau:
1. Kiểm tra máy và in bảng ✓/○/✗:
   - Node 20 trở lên và npm (bắt buộc);
   - git (nên có; không có thì tải bản nén);
   - kết nối tới GitHub, nhánh cần cài;
   - Windows: phiên bản PowerShell, execution policy;
   - `claude` đã cài và đã đăng nhập chưa (hỏi qua `claude auth status`, không đọc token), `agy` (tuỳ chọn).

   Thiếu mục bắt buộc thì dừng và in lệnh cài cho đúng hệ điều hành (winget, brew, apt/dnf/pacman, nvm).
2. Tải mã nguồn về `~/.ai-centralize/app` (Windows: `%LOCALAPPDATA%\ai-centralize\app`).
3. Chạy `npm ci` và build.
4. Tạo lệnh `aic`:
   - macOS / Linux: `~/.local/bin/aic`
   - Windows: `%LOCALAPPDATA%\ai-centralize\bin\aic.cmd`
5. Thêm thư mục chứa `aic` vào PATH:
   - zsh: `~/.zshrc`;
   - bash: `~/.bash_profile` và `~/.bashrc` (macOS), `~/.bashrc` và `~/.profile` (Linux);
   - fish: `~/.config/fish/conf.d/ai-centralize.fish`;
   - Windows: PATH của người dùng.
6. Bước nào lỗi thì báo tên bước, lý do, cách sửa và 25 dòng cuối của log (log đầy đủ ở thư mục tạm). Không in stack trace. Khi chạy bằng `irm | iex`, trình cài không đóng cửa sổ PowerShell của bạn.

**Mở terminal mới** rồi gõ `aic`.

Tuỳ chọn khi cài (đặt biến môi trường trước lệnh cài):

| Biến | Ý nghĩa | Mặc định |
|---|---|---|
| `AIC_BRANCH` | Nhánh git | `main` |
| `AIC_INSTALL_DIR` | Nơi đặt mã nguồn | `~/.ai-centralize/app` |
| `AIC_BIN_DIR` | Nơi đặt lệnh `aic` | `~/.local/bin` |
| `AIC_NO_MODIFY_PATH=1` | Không sửa file cấu hình shell | |
| `AIC_REPO` | Repo khác (ví dụ fork của bạn) | repo này |

Ví dụ: `curl -fsSL …/install.sh | AIC_BIN_DIR=/usr/local/bin bash`.

## 5. Cài thủ công từ mã nguồn

```bash
git clone https://github.com/neihc1405/ai-ide-centralize.git
cd ai-ide-centralize
npm ci            # hoặc npm install
npm run build
node dist/cli.js --version
```

Có 3 cách dùng từ đây:
- **Dùng trực tiếp:** `node dist/cli.js`, hoặc `npm start`.
- **Tạo lệnh `aic` toàn cục:** `npm link`. Nếu bị báo `EACCES`, xem mục 11.
- **Cài từ bản clone bằng trình cài:** `bash install.sh`. Windows: `& .\install.ps1`.

## 6. Thêm aic vào PATH

Trình cài tự thêm. Nếu gõ `aic` báo *command not found*, thêm tay theo shell:

| Shell | Lệnh |
|---|---|
| zsh (macOS mặc định) | `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc` |
| bash | `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc` (macOS: `~/.bash_profile`) |
| fish | `fish_add_path ~/.local/bin` |
| PowerShell (Windows) | `[Environment]::SetEnvironmentVariable("Path", "$env:LOCALAPPDATA\ai-centralize\bin;" + [Environment]::GetEnvironmentVariable("Path","User"), "User")`, rồi mở terminal mới |

Kiểm tra: `which aic` (Windows: `where.exe aic`).

## 7. Chạy lần đầu và chọn model

```bash
cd ~/code/du-an-cua-ban
aic
```

Màn chào hiện:
- phiên bản và gói đang có (Claude Pro, Google AI Pro);
- chế độ và model đang dùng;
- thư mục làm việc;
- dòng gợi ý.

Dưới ô nhập là dòng trạng thái:
- **Hạn mức còn lại** của từng gói. Ví dụ `Claude 5h ▰▰▰▱▱ 58% ⟳2g10p · 7d 89%` nghĩa là còn 58% của 5 giờ, hồi lại sau 2 giờ 10 phút, còn 89% của tuần.
- **Token của lượt trước.**

Vài lệnh đầu tiên:

| Lệnh | Việc |
|---|---|
| `?` | Bảng phím tắt |
| `/model` | Chọn model chat, ví dụ `/model claude:sonnet`, `/model agy:gemini-4-carbon-low` |
| Shift+Tab | Đổi chế độ: chat → orchestrator → agent |
| `/orchestrator` | Chọn cặp planner/executor. `/orchestrator budget eco\|claude\|balanced\|quality` chọn mức dùng Claude |
| `/usage` · `/usage live` | Hạn mức 5 giờ, tuần và token đã dùng (`live` tự cập nhật) |
| `/init` | Tạo `AIC.md` (ghi chú dự án, luôn gửi kèm cho model) |
| `/doctor` | Kiểm tra môi trường |

Chạy một lần không vào giao diện: `aic -p "câu hỏi"`, `aic --orch "nhiệm vụ"`. Tiếp tục phiên trước: `aic -c`.

## 8. Kiểm tra cài đặt

```bash
aic --version        # ai-centralize 0.15.1
aic                  # rồi gõ /doctor
```

`/doctor` kiểm tra cùng các mục như trình cài, hiện ✓/✗ kèm lệnh sửa:
- Node 20 trở lên, npm, git;
- `claude` (phiên bản, gói, đã đăng nhập chưa);
- `agy`;
- hạn mức;
- thư mục dữ liệu;
- chế độ "chỉ dùng gói đăng nhập".

Dòng ✗ kèm gợi ý sửa.

## 9. Cập nhật và gỡ

| Việc | Lệnh |
|---|---|
| Cập nhật | `aic update` (hoặc `/update` trong aic, hoặc chạy lại lệnh cài). aic tự báo khi có bản mới, tối đa 1 lần/ngày. Tắt báo bằng `AIC_NO_UPDATE_CHECK=1` |
| Gỡ, giữ cấu hình và lịch sử | `aic uninstall` |
| Gỡ sạch | `aic uninstall --purge` |
| Gỡ khi lệnh aic đã hỏng | `curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh \| bash -s -- --uninstall` |
| Gỡ khi lệnh aic đã hỏng (Windows) | `& ([scriptblock]::Create((irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1))) -Uninstall` (hoặc `$env:AIC_UNINSTALL='1'; irm …/install.ps1 \| iex`) |

## 10. Dữ liệu lưu ở đâu

Mọi thứ nằm trong `~/.ai-centralize`. Đổi chỗ bằng biến `AIC_HOME`.

| Đường dẫn | Nội dung |
|---|---|
| `config.json` | Model, chế độ, preset, quyền, hook… |
| `sessions/` | Lịch sử hội thoại (mở lại bằng `aic -c`, `aic -r`, `/resume`) |
| `quota.json` | % hạn mức gần nhất (lấy từ `claude` và `agy usage`) |
| `trace.jsonl` | Thời gian và token từng lượt gọi model (`/trace`) |
| `input-history.json` | Các câu đã gõ (↑/↓, Ctrl+R) |
| `checkpoints/` | Bản sao file trước khi agent sửa (`/rewind`) |
| `app/` | Mã nguồn đã cài (trình cài quản lý) |

aic không lưu mật khẩu, token hay API key. Việc đăng nhập do `claude` và `agy` tự quản lý.

## 11. Lỗi thường gặp

| Lỗi | Cách sửa |
|---|---|
| `aic: command not found` | Mở terminal mới. Nếu vẫn lỗi, thêm PATH theo [mục 6](#6-thêm-aic-vào-path) |
| `Node.js … quá cũ, cần >= 20` | Cài Node mới (mục 2). Nếu dùng nvm, chạy `nvm use --lts`, rồi chạy lại lệnh cài |
| `Chưa cài Claude Code (lệnh claude)` | Cài theo mục 3. Nếu đã cài mà vẫn báo, kiểm tra `which claude`: claude thường nằm ở `~/.local/bin` |
| `CLI chưa đăng nhập hoặc phiên đăng nhập đã hết hạn` | Chạy `claude auth login` (hoặc `claude` rồi `/login`). Với agy: chạy `agy` rồi đăng nhập lại |
| `Chưa cài Antigravity CLI (lệnh agy)` | Cài agy (mục 3), hoặc chỉ dùng Claude: `/model claude:sonnet`, `/orchestrator chi-claude` |
| `Đã chạm hạn mức của gói` | Xem `/usage`. Bật `/fallback auto` để tự chuyển sang nền tảng còn hạn mức |
| `EACCES: permission denied` khi `npm link` / `npm install -g` | Đừng dùng `sudo`. Hãy dùng trình cài (đặt aic trong `~/.local/bin`), hoặc đặt `npm config set prefix ~/.npm-global` rồi thêm `~/.npm-global/bin` vào PATH |
| Windows: `… cannot be loaded because running scripts is disabled` | Chạy `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, chọn Y, rồi chạy lại lệnh cài. Hoặc chạy một lần: `powershell -ExecutionPolicy Bypass -File install.ps1` |
| Windows, chạy `irm … \| iex` báo `param : The term 'param' is not recognized` | Lỗi của trình cài bản 0.15.0 trở về trước (khối `param` không chạy được qua `iex`). Đã sửa ở 0.15.1: chạy lại đúng lệnh cài |
| Windows: `process.versions.node.split(.)[0]` … `SyntaxError: Unexpected token '.'`, sau đó `You cannot call a method on a null-valued expression` | Cũng là lỗi trình cài cũ: PowerShell 5.1 bỏ dấu `"` khi truyền tham số cho `node`. Bản 0.15.1 lấy phiên bản bằng `node -v`. Chạy lại lệnh cài. Node của bạn không có vấn đề gì |
| `✗ Lỗi ở bước: Kiểm tra máy` | Làm theo từng dòng `•` bên dưới (cài Node/git/…), **mở terminal mới**, rồi chạy lại lệnh cài. Xem trước bằng `--check` / `-Check` |
| `✗ Lỗi ở bước: Cài phụ thuộc (npm ci)` | Xem 25 dòng log in kèm. `ECONNREFUSED`/`ETIMEDOUT`: mạng hoặc proxy npm (`npm config get registry`, `npm config set proxy …`). `EACCES`/`EPERM`: đừng dùng sudo; Windows thì đóng các cửa sổ aic đang chạy, tạm tắt quét virus thư mục cài. `ENOSPC`: ổ đĩa đầy |
| `✗ Lỗi ở bước: Build` | Gửi log in kèm khi báo lỗi. Thường do Node quá cũ (`node -v` phải ≥ 20) |
| `Nhánh '…' không có` | Bỏ `AIC_BRANCH` / `--branch` để dùng `main`. Repo riêng tư thì đăng nhập git trước (`gh auth login`) |
| Windows: cài xong gõ `aic` báo không nhận lệnh | Mở cửa sổ PowerShell/Terminal **mới** (PATH chỉ cập nhật cho cửa sổ mới) |
| Chữ/khung hiển thị lệch | Dùng terminal hỗ trợ UTF-8 và màu (iTerm2, Windows Terminal), font có ký tự khung (▰ ╭ ⎿). Terminal hẹp dưới 60 cột thì aic tự rút gọn giao diện |
| Chạy trong pipe hoặc CI | Không có TTY thì aic đọc từng dòng từ stdin (`printf 'câu hỏi\nexit\n' \| aic`). Chế độ agent sẽ từ chối mọi thao tác sửa file |

Vẫn lỗi: chạy `aic` rồi `/doctor`, kèm thông báo lỗi (dòng "chi tiết: …") khi hỏi lại.

## 12. Câu hỏi thường gặp

**Có cần API key không?**
Không. aic chỉ chạy `claude -p` và `agy -p` với tài khoản bạn đã đăng nhập. aic còn chủ động bỏ `ANTHROPIC_API_KEY` khỏi môi trường để không lỡ tính tiền theo API.

**Dùng hạn mức nào?**
Hạn mức 5 giờ và hạn mức tuần của **gói Claude** (khi gọi `claude`) và của **gói Google AI** (khi gọi `agy`). Dòng trạng thái và `/usage live` hiện % còn lại cùng giờ hồi.
- Số của Claude cập nhật sau mỗi lần gọi Claude.
- Số của Gemini lấy từ `agy usage` mỗi 60 giây, và ngay sau mỗi lần gọi agy.

**Chỉ có một trong hai gói thì sao?**
Vẫn dùng được: chọn model của gói đang có. Orchestrator cần cả hai nếu muốn chia việc giữa Claude và Gemini, còn không thì dùng preset `chi-claude` hoặc `chi-google`.

**Muốn đỡ tốn hạn mức Claude?**
- Mặc định orchestrator đã ở mức `claude` (tiết kiệm): Haiku hoặc Sonnet dẫn dắt, phần viết dài giao cho Gemini.
- Tiết kiệm hơn nữa: `/orchestrator budget eco` (Gemini dẫn dắt, chỉ hỏi Claude khi gặp quyết định khó).

**Dữ liệu có gửi đi đâu khác không?**
Không. aic chỉ gọi `claude` và `agy` trên máy bạn. Riêng việc kiểm tra bản mới thì aic hỏi GitHub (`git ls-remote`, hoặc đọc `package.json` nếu cài từ bản nén), tối đa 1 lần/ngày; tắt bằng `AIC_NO_UPDATE_CHECK=1`.
