# ai-centralize (v0.13.2)

CLI chat trong terminal kiểu Claude Code, chọn được model của **Claude** và **Gemini** (dùng hạn mức gói Pro, không API key):

- **3 chế độ** (Shift+Tab): chat · **orchestrator** (model mạnh lập kế hoạch, model rẻ thực thi để tiết kiệm token) · **agent** (đọc/sửa file, chạy lệnh, có hỏi phép).
- **Workspace** chat riêng: phiên, thư mục, ghi chú, model riêng cho từng dự án.
- **Đổi model giữa chừng vẫn đúng ý**: sổ nhiệm vụ chép nguyên văn ràng buộc của bạn và ghi các quyết định đã chốt. Mọi model (chat, planner, executor, người duyệt, agent) đều nhận cùng một gói bàn giao, và lượt đầu sau khi đổi model được soát theo từng ràng buộc.
- **Skill, plugin, marketplace** cùng định dạng Claude Code, chạy được với cả Gemini.
- Giao diện kiểu Claude Code: câu hỏi hiện thành dải `❯` nền xám, câu trả lời mở đầu bằng `●`, bảng có viền đầy đủ, dòng `✻ Đã nghĩ 4s · xong lúc 12:10` cuối mỗi lượt, thao tác của agent gộp thành một dòng (`Đọc 3 file · Chạy 2 lệnh shell · 1 lỗi`), orchestrator thu gọn (Ctrl+O để xem chi tiết).
- **Duyệt rồi mới trả kết quả**: orchestrator chấm câu trả lời (đúng, đủ, đúng trọng tâm, code chạy được); chưa đạt thì sửa và duyệt lại, tối đa 2 vòng. Chat tự soát bằng model nhỏ khi câu trả lời có code hoặc dài.
- **Tiết kiệm token**: phần ngữ cảnh ~17k token agy tự nạp được cache (trước đây tính đủ mỗi lượt), bỏ lượt tổng hợp riêng, bỏ lập kế hoạch với câu hỏi đơn giản.
- **% hạn mức gói còn lại** (5 giờ và tuần) của các model đang dùng, ngay dưới ô nhập và trong `/usage`, lấy từ chính `claude` và `agy`.
- Cài/cập nhật một dòng trên macOS, Linux, Windows.

```bash
curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash
aic
```

## Xác thực: chỉ dùng hạn mức gói đã mua

CLI này **không dùng API key hay API credit**. Mỗi lượt gọi chạy binary gốc như bạn tự gõ:

- Claude: `claude -p` (Claude Code), đã đăng nhập Claude Pro bằng `claude` rồi `/login`.
- Gemini: `agy -p` (Antigravity CLI), đã đăng nhập Google AI Pro.

Để chắc chắn không bao giờ tính vào API credit, tiến trình con bị gỡ các biến
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`
(và cờ Bedrock/Vertex) trước khi chạy. Claude Code vốn ưu tiên `ANTHROPIC_API_KEY` nếu có.

CLI không đọc, copy hay dùng lại token của `claude`/`agy`. Lấy token OAuth của gói Pro
để gọi API trực tiếp bị cả Anthropic và Google cấm. Chỉ dùng cho riêng bạn, tránh chạy vòng lặp tự động dài không người trông.

## Cài đặt

> Hướng dẫn đầy đủ (Node/git cho từng hệ điều hành, cài và đăng nhập `claude`/`agy`, PATH, gỡ lỗi, câu hỏi thường gặp): **[docs/INSTALL.md](docs/INSTALL.md)**.

**Cách nhanh:**

1. Cài **Node.js 20 trở lên** và git:
   - macOS: `brew install node git`
   - Windows: `winget install OpenJS.NodeJS.LTS Git.Git`
   - Linux: dùng nvm
2. Cài và đăng nhập ít nhất một CLI:
   - **Claude Code:** `curl -fsSL https://claude.ai/install.sh | bash`, rồi `claude auth login`.
   - **Antigravity CLI:** cài theo hướng dẫn của Google, rồi chạy `agy` một lần để đăng nhập. Kiểm tra bằng `agy usage`.
3. Cài aic:

```bash
curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash   # macOS / Linux
```

```powershell
irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1 | iex          # Windows
```

4. Mở terminal mới, rồi chạy `aic --version` và `aic`. Trong aic, gõ `/doctor` để kiểm tra, `?` để xem phím tắt.

| Việc | Lệnh |
|---|---|
| Cập nhật | `aic update` (hoặc `/update`). aic tự báo khi có bản mới, tối đa 1 lần/ngày. Tắt bằng `AIC_NO_UPDATE_CHECK=1` |
| Gỡ | `aic uninstall` (thêm `--purge` để xoá cả cấu hình và lịch sử) |
| Cài từ bản clone | `git clone https://github.com/neihc1405/ai-ide-centralize.git && bash ai-ide-centralize/install.sh` |
| Tuỳ chỉnh | `AIC_BRANCH`, `AIC_INSTALL_DIR`, `AIC_BIN_DIR`, `AIC_NO_MODIFY_PATH=1` |

Cấu hình và phiên nằm ở `~/.ai-centralize`, không bị xoá khi cập nhật hay gỡ (trừ khi dùng `--purge`). Không cần API key: aic chỉ dùng gói đã đăng nhập.

### Chạy từ mã nguồn (phát triển)

```bash
npm install && npm run build
npm start                    # hoặc: node dist/cli.js
```

Chạy một lần không vào REPL:

```bash
aic -p "giải thích closure trong JS"
aic --model agy:gemini-4-carbon-low -p "viết regex email"
aic --model claude:haiku -p "2+2?"
aic --orch "viết script bash backup thư mục ~/code lên S3, kèm hướng dẫn"
aic --mode agent -p "chạy test và sửa lỗi"   # agent; không có terminal thì mọi thao tác sửa bị từ chối
aic -c                                       # tiếp tục phiên gần nhất (của workspace hiện tại)
aic -r                                       # chọn phiên cũ để mở lại
aic -w shop-api -c                           # mở workspace shop-api, tiếp tục phiên gần nhất
```

## Ba chế độ (Shift+Tab để đổi)

| Chế độ | Dòng trạng thái | Làm gì |
|---|---|---|
| chat | `⏵ chat` | 1 model trả lời, không đụng file |
| orchestrator | `⏵⏵ orchestrator` | model mạnh lập kế hoạch, model rẻ làm từng bước |
| agent, hỏi trước khi sửa | `⏵⏵⏵ agent · hỏi trước khi sửa` | Claude tự đọc/tìm file trong thư mục hiện tại; sửa file và chạy lệnh đều hiện hộp xin phép |
| agent, tự sửa file | `⏵⏵⏵ agent · tự sửa file` | tự sửa file, chạy lệnh vẫn hỏi |
| agent, lập kế hoạch | `⏸ agent · lập kế hoạch` | chỉ đọc, trình kế hoạch; bạn duyệt (tự sửa / hỏi từng lần / lập tiếp) rồi mới làm |

Hộp xin phép có 4 lựa chọn: **Có** (lần này), **Có, không hỏi lại tool này trong phiên** (đặt lại bằng `/clear`), **Có, luôn cho phép `Bash(git commit:*)`** (lưu thành luật allow), **Không** (Esc, Claude sẽ hỏi bạn muốn làm cách khác).

Từ 0.10 (học từ Claude Code và agy):
- **Danh sách việc**: agent dùng TaskCreate/TaskUpdate (hoặc TodoWrite ở bản claude cũ), aic hiện thành checklist `☐ ◼ ☒`.
- **Luật quyền** kiểu Claude Code: `/permissions allow Bash(npm test:*)`, `/permissions deny Bash(rm:*)`, `Edit(src/**)`. deny thắng allow; khớp thì không hỏi.
- **Điểm khôi phục**: trước khi agent sửa/ghi file, aic chép bản cũ. `Esc Esc` (ô nhập trống) hoặc `/rewind`: chọn câu hỏi, khôi phục hội thoại, code hoặc cả hai; câu cũ được điền lại để sửa. Thay đổi do lệnh shell không được theo dõi (giống Claude Code).
- `/add-dir <thư mục>`: agent dùng thêm thư mục ngoài thư mục làm việc (`--add-dir`).
Agent chạy bằng `claude -p` (gói Claude Pro) với tool Read, Grep, Glob, Edit, Write, Bash. Nếu model chat là agy, agent dùng `claude:sonnet` vì agy chưa hỗ trợ hỏi phép từng thao tác. Lệnh shell chỉ đọc (như `ls`, `cat`) Claude tự chạy không hỏi, giống Claude Code.

## Giao diện và % hạn mức

```
 ▗▆▆▖   ai-centralize v0.13.0  · Claude Pro + Google AI Pro
▐█▘▝█▌  chế độ orchestrator · model claude:sonnet → agy:gemini-4-hydrogen-low
 ▝▀▀▘   ~/code/shop-api · workspace default

  Gõ câu hỏi rồi Enter · / xem lệnh · @file đính kèm · shift+tab đổi chế độ · ? phím tắt · /usage live hạn mức

❯ viết hàm python kiểm tra số nguyên tố kèm 3 test pytest        ← dải nền xám
● Orchestrator · lead haiku · helper gemini-4-hydrogen-low · 18.5s · esc để dừng
  ⎿ ✓ haiku: Tôi giao phần viết code cho helper.  out 487 · 5.2s
    ✻ ↳ gemini-4-hydrogen-low: Viết file Python gồm hàm kiểm tra số nguyên tố…
    lượt này: Claude ↑2.0k ↓487 │ Claude 5h 30% · 7d 88% │ Gemini 5h 80% · 7d 95%   ← cập nhật trong lúc chạy
● ╭─ python
  │ def is_prime(n: int) -> bool: …
  ╰─ chép: /copy code 1
✻ Đã xâu chuỗi 25s · xong lúc 15:55
──────────────────────────────────────────────────────────────────────────────
❯ Hỏi gì đó · / lệnh · @ file · ! shell · ? phím tắt
──────────────────────────────────────────────────────────────────────────────
  ⏵⏵ orchestrator · lead claude:haiku/sonnet (tự chọn) · helper agy:gemini-4-hydrogen-low · claude
  ▣ default · ~228 token ngữ cảnh · lượt trước: Claude ↑2.9k+2.0k cache ↓626 · agy ↑5.1k+18k cache ↓…
  Claude 5h ▰▰▱▱▱ 30% ⟳2g14p · 7d 88% │ Gemini 5h ▰▰▰▰▱ 80% ⟳2g16p · 7d 95%
```

**Hạn mức theo thời gian thực** (0.13):
- Dòng trạng thái hiện từng gói đang dùng: thanh 5 ô, % còn lại của cửa sổ 5 giờ, giờ hồi (`⟳2g14p`) và % tuần. Màu: xanh ≥ 50%, vàng ≥ 20%, đỏ < 20%. Terminal hẹp thì tự rút gọn.
- **Claude** cập nhật ngay khi `claude` gửi `rate_limit_event` (mỗi lượt gọi Claude).
- **Gemini** lấy từ `agy usage --json`:
  - khi mở aic;
  - mỗi 60 giây khi đang chờ nhập;
  - ngay sau mỗi lượt gọi agy.

  Ô nhập tự vẽ lại khi số liệu đổi, và mỗi 30 giây để đếm ngược giờ hồi.
- Trong lúc model chạy, dưới spinner hoặc khối orchestrator có dòng **"lượt này"**: token đã dùng theo từng nền tảng (↑ vào, + cache, ↓ ra) và % hạn mức.
- `/usage live` là bảng hạn mức kèm token của phiên, tự cập nhật mỗi giây. Bấm phím bất kỳ để thoát.
- Tất cả chỉ lấy từ dữ liệu CLI chính thức tự in ra: không đọc token, không gọi API.

**Giao diện khác:**
- Gõ `?` ở ô trống, hoặc `/keys`, để xem bảng phím tắt.
- Khối code có nhãn ngôn ngữ và lệnh chép (`/copy code n`).
- Lỗi được báo ngắn bằng tiếng Việt kèm gợi ý sửa. Ví dụ `✗ CLI chưa đăng nhập…` rồi `↳ Claude: chạy claude rồi /login…`.
- Terminal dưới 60 cột thì màn chào tự rút gọn.

## Giao diện web trên máy: `aic web` (0.14–0.15)

```bash
aic web                 # mở http://127.0.0.1:4545/?token=… trong trình duyệt
aic web --port 5000     # đổi cổng (mặc định 4545, bận thì tự thử cổng kế tiếp)
aic web --no-open       # không tự mở trình duyệt
aic web -w ten-workspace
```

Web dùng cùng engine với CLI: cùng ba chế độ, cùng orchestrator/agent, cùng skill, cùng file phiên. Phiên chat trên web mở lại được bằng `aic -c` trong terminal, và ngược lại.

Có trong giai đoạn 1:
- Thanh bên: workspace, danh sách phiên (tìm, mở lại), nút **Phiên mới**, thanh hạn mức Claude/Gemini (5 giờ và tuần, đếm ngược giờ hồi).
- Trả lời chạy dần theo luồng, có markdown: khối code kèm nút **Sao chép**, bảng.
- Ô nhập: Enter gửi, Shift+Enter xuống dòng, gợi ý `/lệnh` và `@file`, `!lệnh shell`, ↑↓ lịch sử, Esc hoặc nút **Dừng**.
- Chọn chế độ, model, effort, mức dùng Claude, quyền của agent ngay trên thanh trên.
- Bước orchestrator thu gọn/mở được; token từng lượt theo nền tảng.
- Hộp xin phép của agent: cho phép một lần / luôn cho phép trong phiên / lưu luật allow / từ chối (phím 1–4). Hộp duyệt kế hoạch ở plan mode.
- Giao diện sáng/tối theo hệ thống; dùng được trên điện thoại.

Thêm trong giai đoạn 2 (0.15), web làm được gần như mọi việc của CLI:
- **Đính kèm ảnh**: dán (Ctrl+V), kéo thả hoặc nút 📎. Hỗ trợ png/jpeg/gif/webp, tối đa 10MB. Claude nhận ảnh qua `--input-format stream-json`; agy đọc file ảnh qua `--add-dir`. Ảnh lưu ở `~/.ai-centralize/uploads/`.
- **Xếp hàng tin**: đang trả lời vẫn gõ và gửi tiếp được. Tin được xếp hàng, tự gửi khi lượt trước xong, và bỏ được từng tin.
- **Quay lại (↺ trên tin của bạn, hoặc `/rewind`)**: cắt hội thoại, trả các file agent đã sửa, hoặc cả hai. Câu hỏi cũ được điền lại vào ô nhập.
- **Diff**: Edit/Write của agent hiện dạng diff kèm `+N −M`. Có **Chi tiết lượt cuối** (`/details`, `/expand`).
- **Cài đặt** (menu ⋯ hoặc `/settings`): kiểu trả lời, duyệt, số vòng sửa, số bước, dự phòng, thông báo, ghi chú planner, add-dir. Có thêm tab quyền agent (chế độ + luật allow/deny), workspace (đổi, đổi tên, thư mục, ghi chú, xoá, tạo) và hooks.
- **Skill & Plugin** (`/skills`, `/plugin`): tìm, dùng, xem, xoá và cài skill từ nguồn. Bật/tắt, cập nhật và gỡ plugin. Duyệt marketplace để cài `plugin@market`.
- Các lệnh `/init`, `/export` (tải .md), `/copy [code n]`, `/doctor`, `/hooks`, `/notify` (thông báo trình duyệt khi tab ẩn), `/models`, `/keys`.
- Những lệnh chỉ có ý nghĩa trong terminal (`/statusline`, `/update`, `/exit`) thì web báo rõ.

Ảnh chụp: [docs/web/](docs/web/).

**Bảo mật:**
- Mặc định chỉ nghe `127.0.0.1`: máy khác không vào được.
- Mỗi lần chạy sinh một mã truy cập ngẫu nhiên in trong URL. Lần mở đầu tiên đổi mã thành cookie `HttpOnly; SameSite=Strict` rồi bỏ mã khỏi thanh địa chỉ. Thiếu mã thì trả 401.
- Kiểm tra header `Host` và `Origin` của WebSocket để chặn trang web lạ (DNS rebinding, CSRF).
- Web vẫn chỉ chạy `claude -p` / `agy -p` bằng gói đã đăng nhập, không có API key, không gọi thẳng HTTP tới nhà cung cấp.
- **Đừng** mở ra Internet (`--host 0.0.0.0`, port-forward, ngrok…): ai có mã là điều khiển được agent trên máy bạn. Muốn dùng từ điện thoại thì đi qua [Tailscale](https://tailscale.com) hoặc SSH tunnel:

```bash
ssh -L 4545:127.0.0.1:4545 ban@may-cua-ban   # rồi mở http://127.0.0.1:4545/?token=… trên máy kia
```


## Phím tắt và cú pháp

- `Esc` hoặc `Ctrl+C` khi đang trả lời: dừng. `Ctrl+C` khi đang gõ: xoá dòng; ở dòng trống bấm 2 lần để thoát.
- `Shift+Tab`: đổi chế độ. `Ctrl+O`: mở chi tiết các bước orchestrator vừa chạy. `exit`, `quit`, `:q`, `Ctrl+D`: thoát.
- Gợi ý (`/` lệnh, tham số, `@file`): `↑/↓` chọn ngay, không cần Tab trước. `Enter` lấy gợi ý đang tô: lệnh không cần tham số thì chạy luôn; lệnh có tham số hoặc thư mục thì điền vào để gõ tiếp. `Tab` cũng điền. `Esc` đóng danh sách.
- `\` cuối dòng rồi Enter: viết tiếp dòng sau. `↑/↓` khi không có danh sách gợi ý: lịch sử (lưu giữa các lần mở). `Ctrl+R`: tìm trong lịch sử (gõ để lọc, Tab chọn, Esc thôi).
- Gõ trong lúc model đang trả lời: chữ được giữ lại; Enter thì câu đó **xếp hàng** và tự gửi ngay sau lượt hiện tại.
- `Ctrl+O` ở chế độ agent: xem kết quả đầy đủ của từng tool (Read, Bash…) của lượt vừa rồi.
- `@đường/dẫn`: đính kèm file hoặc thư mục (gợi ý tên file khi gõ).
- `!lệnh`: chạy lệnh shell trong thư mục hiện tại, kết quả được gửi kèm câu hỏi tiếp theo.
- `Esc Esc` ở ô trống: quay lại một câu hỏi trước (như `/rewind`). Gợi ý `@file` khớp mờ (`@clits` → `src/cli.ts`).
- Lượt chạy ≥ 30 giây: chuông terminal + thông báo hệ thống khi xong (`/notify on|off|<giây>`).
- Mỗi phiên tự lưu vào `~/.ai-centralize/sessions/` (theo workspace). `/resume` hoặc `aic -r` để mở lại, `aic -c` để tiếp tục phiên gần nhất.

### Chọn model và effort (0.13.2)

- `/planner`, `/executor`, `/model` mở bộ chọn (↑/↓, gõ để lọc). Mỗi model có ghi chú: Opus mạnh nhất, Sonnet cân bằng, Haiku nhanh và rẻ; model agy ghi mức (low/medium/high…) nằm ngay trong tên.
- Chọn model **Claude** xong, aic hỏi tiếp **effort** cho vai đó: auto · low · medium · high · xhigh · max. Effort lưu trong config theo từng vai (chat, planner/lead, executor, review) và được gửi bằng `--effort` khi gọi `claude -p`.
- `/orchestrator` (không tham số) có thêm các mục ◆ ở đầu menu: Planner/lead, Executor/helper, Model dẫn dắt, Effort người duyệt, Mức dùng Claude. Gõ thẳng cũng được: `/orchestrator planner`, `/orchestrator executor claude:haiku low`, `/orchestrator effort review medium`.
- Dòng trạng thái ghi effort cạnh model Claude, ví dụ `⏵ chat · claude:sonnet · effort medium`.
- Thứ tự ưu tiên: effort riêng của vai → effort chung (`/effort <mức>`) → mặc định (lead tiết kiệm: low; người duyệt: low; còn lại theo Claude Code).

## Lệnh trong REPL

| Lệnh | Tác dụng |
|---|---|
| `/model` | Mở bộ chọn model chat (↑/↓, gõ để lọc, Enter) |
| `/planner` | Mở bộ chọn model lập kế hoạch/dẫn dắt (lead). Chọn model Claude xong thì chọn tiếp effort |
| `/executor` | Mở bộ chọn model thực thi (helper). Chọn model Claude xong thì chọn tiếp effort |
| `/model <provider:model> [effort]` | Chọn thẳng bằng tên, ví dụ `/executor agy:gemini-4-neon-high`, `/planner claude:opus high` |
| `/models [claude\|agy]` | Liệt kê model |
| `/mode chat\|orch\|agent` | Chuyển chat / orchestrator / agent |
| `/permissions` | Quyền agent: hỏi trước khi sửa, hay tự sửa file |
| `/resume [all]`, `/compact`, `/context`, `/cost` | Mở lại phiên, tóm tắt hội thoại, xem ngữ cảnh, xem token |
| `/trace`, `/verbose on\|off` | Thời gian từng giai đoạn · hiện thêm token mỗi lượt |
| `/orch <nhiệm vụ>` | Chạy 1 nhiệm vụ bằng orchestrator |
| `/review on\|off\|auto` | Duyệt kết quả: orchestrator duyệt + sửa vòng lặp; chat tự soát (auto: khi có code/dài) |
| `/rounds <0-5>` | Số lần sửa tối đa khi chưa đạt (mặc định 2) |
| `/skills`, `/tên-skill [yêu cầu]` | Xem, gọi, cài, tạo skill |
| `/plugin` | Cài/bật/tắt/cập nhật/gỡ plugin, duyệt marketplace |
| `/style ngan\|vua\|chi-tiet\|<style>` | Độ dài/phong cách trả lời. `/style new <tên>` tạo output style (định dạng Claude Code: `.md` có frontmatter `name`, `description`); đọc cả `~/.claude/output-styles`, `.claude/output-styles` |
| `/rewind` (Esc Esc) | Quay lại trước một câu hỏi: hội thoại, code agent đã sửa, hoặc cả hai |
| `/btw <câu hỏi>` | Hỏi nhanh bên lề: dùng ngữ cảnh hiện tại, không lưu vào hội thoại (như `/btw` của agy) |
| `/permissions allow\|deny\|remove <luật>` | Luật quyền agent kiểu Claude Code |
| `/add-dir <thư mục>` | Thêm thư mục cho agent |
| `/fallback auto\|off\|provider:model` | Model dự phòng: khi model hết hạn mức (theo % từ CLI) hoặc báo 429/quá tải, tự chuyển sang nền tảng kia (auto) |
| `/notify on\|off\|<giây>\|test` | Thông báo khi lượt dài xong |
| `/statusline <lệnh>\|off` | Thêm dòng trạng thái do lệnh shell in ra (nhận JSON qua stdin như Claude Code) |
| `/hooks` | Xem hook UserPromptSubmit / Stop / SessionStart (khoá `hooks` trong config.json, định dạng Claude Code) |
| `/model <model> <effort>` | Chọn model kèm mức effort, ví dụ `/model claude:opus high` |
| `/ws`, `/workspace` | Workspace: tạo, đổi, đổi tên, xoá, thư mục, ghi chú, model riêng |
| `/expand` (hoặc Ctrl+O) | Mở/thu gọn chi tiết từng bước của lượt orchestrator vừa rồi |
| `/usage` | % hạn mức gói còn lại (5 giờ, tuần) + giờ hồi + token đã dùng |
| `/effort [chat\|planner\|executor\|review] low\|medium\|high\|xhigh\|max\|auto` | Mức suy nghĩ (`--effort` của `claude -p`): chung, hoặc riêng từng vai. `/effort` không tham số: xem mức của từng vai |
| `/init` | Claude đọc dự án (chỉ đọc) và viết `AIC.md`: ghi nhớ dự án luôn gửi kèm cho mọi model |
| `/export [file.md]` | Xuất hội thoại ra markdown |
| `/copy` | Chép câu trả lời gần nhất vào clipboard |
| `/doctor` | Kiểm tra claude, agy (phiên bản), hạn mức, thư mục dữ liệu, AIC.md |
| `/ledger [pin\|drop\|update\|clear]` | Sổ nhiệm vụ: ràng buộc nguyên văn, quyết định, file… |
| `/update` | Cập nhật lên bản mới nhất |
| `/status`, `/clear`, `/help` | |
| `/exit` (hoặc `exit`, `quit`, `:q`, Ctrl+D) | Thoát, lưu phiên |

## Workspace

Mỗi workspace là một không gian chat riêng: phiên riêng (`/resume` chỉ hiện phiên của workspace đang mở, `/resume all` để xem hết),
thư mục làm việc riêng, ghi chú riêng (luôn gửi kèm cho model) và tuỳ chọn model/chế độ riêng.

```bash
aic -w shop-api                 # mở (tạo nếu chưa có, thư mục = thư mục đang đứng)
aic -w shop-api -c              # tiếp tục phiên gần nhất của workspace
```

Trong REPL: `/ws` (menu), `/ws new <tên> [thư mục]`, `/ws <tên>` để đổi, `/ws rename`, `/ws delete` (hỏi xác nhận; phiên chuyển về `default`),
`/ws dir <thư mục>`, `/ws notes <ghi chú>`, `/ws set model claude:opus` (model riêng; `/ws set clear` để bỏ).
Mở `aic` trong thư mục đã gắn với một workspace thì tự vào workspace đó. Phiên cũ (trước 0.6) nằm trong `default`.

## Đổi model giữa chừng vẫn liền mạch: sổ nhiệm vụ

Bản tóm tắt viết tự do giữ được "sự kiện" nhưng hay đánh rơi **quy tắc, ràng buộc và quyết định ngầm**. Vì thế model nhận bàn giao dễ làm sai ý người dùng: ví dụ đã dặn "chỉ dùng POSIX sh" mà executor vẫn viết `#!/bin/bash`.

Từ 0.9, mỗi phiên có một **sổ nhiệm vụ** dùng chung cho mọi model:

| Mục | Cách ghi |
|---|---|
| Ràng buộc của người dùng | **Chép nguyên văn** câu có "phải / không được / luôn / đừng / chỉ dùng / từ giờ / must / never…" bằng heuristic, không tốn token. Model nhỏ chỉ được đề xuất câu trích có thật trong tin của bạn. |
| Đã chốt (kèm lý do), thông tin đã xác lập, tên gọi, file/code, việc còn mở | claude:haiku cập nhật kiểu **chỉ thêm hoặc sửa**, không viết lại cả bản, nên không bị tóm tắt chồng tóm tắt. File đính kèm không gửi cho bước này. |
| Giả định của executor | Executor ghi trong khối `<aic-notes>` (ẩn khỏi màn hình), aic đưa vào sổ. |
| File agent đã sửa, lệnh đã chạy | Lấy từ thao tác thật của agent; các model khác cũng thấy. |

**Gói bàn giao** dùng cùng một định dạng cho claude và agy. Nó đi kèm lượt đầu tiên sau khi đổi model, và mọi lượt planner → executor → người sửa của orchestrator. Gói gồm:
- yêu cầu ban đầu, nguyên văn
- ràng buộc, nguyên văn
- những gì đã chốt
- thông tin đã xác lập
- file liên quan
- việc còn mở
- code gần nhất, nguyên văn (khi hội thoại đã dài)

Lịch sử gửi cho model ghi rõ lượt nào do model nào trả lời.

- Đổi model mà sổ chưa có phần mới: aic cập nhật sổ ngay (1 lượt haiku, khoảng 1.6k token vào, 0.7k ra, 6 giây), rồi báo
  `↪ claude:haiku → agy:gemini-… · mang theo 5 tin gần nhất + sổ nhiệm vụ (1 ràng buộc)`.
- **Kiểm tra sau bàn giao:** ở lượt đầu sau khi đổi model, nếu sổ có ràng buộc thì câu trả lời được soát theo **từng ràng buộc** (`Vi phạm [C2]: …`). Vi phạm thì model viết lại. Người duyệt của orchestrator cũng kiểm từng ràng buộc; vi phạm bất kỳ cái nào là chưa đạt.
- Lệnh `/ledger`:
  - `/ledger`: xem sổ
  - `/ledger pin <câu>`: ghim thêm ràng buộc
  - `/ledger drop C2`: bỏ một mục
  - `/ledger update`: cập nhật ngay
  - `/ledger clear`: xoá sổ

**Đo thật** trên 10 hội thoại. Mỗi hội thoại đặt ràng buộc ở lượt đầu, chen một tài liệu dài, rồi đổi haiku ↔ gemini hoặc chuyển sang orchestrator. Câu trả lời cuối được chấm tự động bằng regex. Chạy với `/review off` để chỉ đo phần bàn giao:

| | Đạt | Trượt |
|---|---|---|
| 0.8 | 8/10 | 2 bài orchestrator: executor chỉ thấy 3.000 ký tự cuối, mất ràng buộc "POSIX sh" và "không dùng panic" |
| 0.9, lần 1 | 10/10 | |
| 0.9, lần 2 | 9/10 | Bài VND: mọi giá đều tính bằng VND, nhưng câu trả lời có nhắc "giá thường tính theo USD", nên regex chấm trượt |

Chạy lại: `python3 eval/handoff-eval.py dist/cli.js <nhãn>` (tốn hạn mức thật, khoảng 40 lượt gọi).

Chi phí thêm:
- Mỗi lần cập nhật sổ: 1 lượt haiku (khoảng 1.6k token vào, 0.7k ra).
- Mỗi lượt có gói bàn giao: thêm khoảng 200–500 token.

## Thoát

`exit`, `quit`, `:q`, `/exit` hoặc Ctrl+D (Ctrl+C hai lần ở dòng trống). aic dừng các tiến trình con, lưu phiên và nhắc lệnh mở lại (`aic -c`).

## Skill và plugin

Dùng chung định dạng với Claude Code, nên skill/plugin viết cho Claude Code dùng được luôn, với **cả Claude lẫn Gemini (agy)**:
nội dung skill được đưa vào prompt. Ở chế độ agent, model tự đọc `SKILL.md` khi yêu cầu khớp mô tả (như Claude Code).

**Gọi skill bằng `/tên-skill` luôn chạy bằng agent** (từ 0.13.1), dù đang ở chế độ chat hay orchestrator:
- Model ở chat và orchestrator không có tool, nên skill cần chạy script hay đọc file sẽ không làm được.
- Lượt gọi skill chạy bằng `claude` có tool, và hỏi trước khi chạy lệnh hoặc sửa file. Xong lượt đó, aic quay về chế độ cũ.
- Nếu skill thuộc plugin, aic nạp plugin bằng `--plugin-dir`. Nhờ vậy Claude Code tự chạy hook của plugin (SessionStart, PreToolUse…), ví dụ hook nạp đường dẫn repo và memory của ai-knowledge-hub.
- Thư mục của skill/plugin được thêm bằng `--add-dir`.
- Máy không có `claude` thì skill chạy theo chế độ hiện tại như trước.

```bash
aic skills add anthropics/skills docx pdf        # cài skill từ GitHub (owner/repo[/đường/dẫn], URL, thư mục)
aic skills new review-code                       # tạo khung ~/.ai-centralize/skills/review-code/SKILL.md
aic plugin install anthropics/skills             # repo là marketplace → chọn plugin để cài
aic plugin install example-skills@anthropic-agent-skills
aic plugin marketplace add owner/repo
aic plugin list | enable | disable | update | remove <tên>
```

Trong REPL: `/skills` (menu: dùng, xem, xoá, cài, tạo), `/plugin` (menu), gọi bằng `/tên-skill yêu cầu`, gõ `/` để thấy gợi ý.

| Nguồn được đọc | |
|---|---|
| `~/.ai-centralize/skills/*/SKILL.md`, `.aic/skills/` (dự án; cài bằng `--project`) | skill |
| `~/.ai-centralize/commands/*.md`, `.aic/commands/*.md` | lệnh tuỳ chỉnh (`$ARGUMENTS`, `$1`…) |
| `~/.ai-centralize/plugins/<tên>` (`skills/`, `commands/`) | plugin |
| `~/.claude/skills`, `~/.claude/commands`, `.claude/…`, plugin và marketplace đã cài trong Claude Code | dùng lại (tắt: `"claudeCompat": false` trong config) |

Hooks, agents và MCP của plugin chưa được hỗ trợ (danh sách plugin ghi rõ phần nào bị bỏ qua).

## Nơi lưu dữ liệu

Tất cả nằm trong `~/.ai-centralize` (đổi bằng `AIC_HOME`), không bị xoá khi cập nhật hay gỡ (trừ `aic uninstall --purge`):

| File / thư mục | Nội dung |
|---|---|
| `config.json` | model, chế độ, preset orchestrator, `/style`, plugin bật/tắt, marketplace, `claudeCompat` |
| `workspaces.json` | danh sách workspace (thư mục, ghi chú, model riêng), workspace đang dùng |
| `sessions/*.json` | các phiên chat (kèm tóm tắt chạy) |
| `quota.json` | % hạn mức gần nhất của Claude và agy |
| `checkpoints/*.json` | bản sao file trước khi agent sửa (cho `/rewind`), theo phiên |
| `output-styles/*.md` | output style tuỳ chỉnh |
| `input-history.json` | lịch sử câu đã gõ (↑/↓, Ctrl+R) |
| `skills/`, `commands/`, `plugins/` | skill, lệnh tuỳ chỉnh, plugin đã cài |
| `app/` | mã nguồn do trình cài đặt quản lý (Windows: `%LOCALAPPDATA%\ai-centralize\app`) |

## Chọn model

Bộ chọn gộp hai nguồn:

- `claude:` các model của Claude Code (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `opus`, `sonnet`, `haiku`), tính vào gói Claude Pro.
- `agy:` mọi model trong `agy models` (Gemini 4, `gemini-pro-orchestrator`, và cả Claude qua Antigravity), tính vào gói Google AI Pro.

Gõ một tên không có trong danh sách rồi Enter để dùng tên đó. Lựa chọn trong REPL được lưu vào
`~/.ai-centralize/config.json` (đổi thư mục bằng `AIC_HOME`). Cờ `--model`, `--planner`, `--executor`
chỉ áp dụng cho một lần chạy:

```bash
aic --planner claude:opus --executor agy:gemini-4-carbon-low --orch "..."
```

## Orchestrator hoạt động thế nào

Từ 0.11 có hai kiểu (`/orchestrator style lead|pipeline`, mặc định **lead**):

### Kiểu lead (mặc định): một model dẫn dắt liên tục

Ở 0.10, mỗi bước là một lượt gọi riêng, không nhớ gì. Executor chỉ thấy kết quả bước trước đã cắt ngắn, planner không thấy executor làm gì cho tới lúc duyệt, và câu hỏi tiếp theo phải lập kế hoạch lại từ đầu. Vì vậy các model làm việc rời rạc. Kiểu lead sửa như sau:

- **Lead** giữ cả nhiệm vụ trong **một phiên Claude liên tục**: `claude -p --input-format stream-json` sống suốt các vòng giao việc, và `--resume` để nối sang câu hỏi tiếp theo. Lead tự suy nghĩ, quyết định và tự viết câu trả lời.
- Lead **giao việc dài** (code/test dài, bảng lớn, tài liệu theo dàn ý) cho **helper** (executor, thường là agy Gemini) bằng khối `aic-delegate`. Bản giao việc tự đủ: quyết định của lead và ràng buộc nguyên văn của người dùng.
- **Helper cũng liền mạch**: aic nối tiếp cuộc hội thoại agy của nó (`agy --conversation`), nên lần giao sau nhớ lần trước, ví dụ "sửa file bạn vừa viết". Phần ngữ cảnh ~19k token của agy được đọc từ cache.
- Lead **kiểm tra** kết quả helper, giao lại kèm chỉ dẫn sửa nếu sai, rồi chèn nguyên văn bằng `{{helper:n}}`. Không phải chép lại, nên đỡ token đầu ra của model đắt.
- Câu trả lời dài hoặc có code: một người duyệt độc lập (`claude:haiku`) chấm thêm. Chưa đạt thì **lead sửa ngay trong phiên của nó**.
- **Model dẫn dắt** (`/orchestrator lead auto|planner|provider:model`): `auto` dùng Sonnet khi planner là Opus, để đỡ hạn mức 5h. Muốn Opus dẫn dắt thì đặt `/orchestrator lead planner`. Lead lỗi (bị từ chối, quá tải) thì aic tự chạy lại bằng pipeline.
- Khối tiến trình: mỗi lượt lead là một dòng (lead đang làm gì), mỗi việc giao là một dòng `↳ helper: việc · thời gian · token`. Ctrl+O xem từng lượt lead, bản giao và kết quả helper, các lần duyệt.

**Đo thật** trên 3 việc: sửa `calc.py` + viết test; so sánh cache LRU/LFU/TTL; câu hỏi tiếp theo "viết code cho phương án đã chốt". Planner Opus 5.5, executor gemini-4-hydrogen-low.
"Chi phí Claude" quy theo giá API (Opus $4/$20, Sonnet $2/$10, Haiku $0.1/$0.5 mỗi triệu token) để so được hạn mức giữa các model.

| | Chi phí Claude | Token agy vào (tính đủ) | Thời gian | Giám khảo mù (Opus, /150) |
|---|---|---|---|---|
| 0.10 pipeline | 150 | 64k | 101s | 131 |
| 0.11 lead Opus | 415 | 48k | 283s | – |
| **0.11 lead auto (Sonnet + duyệt Haiku)** | **84** | **11k** | 124s | **138, thắng 3/3 việc** |

Giám khảo chấm lead tốt hơn ở cả 3 việc. Riêng câu hỏi tiếp theo, lead bám đúng các con số đã chốt ở câu trước (số entry, TTL, jitter).
`eval/handoff-eval.py` (2 bài orchestrator đổi model giữa chừng, chạy 3 lần): pipeline 6/6. Lead 5/6: một lần Haiku (planner của bài) từ chối nhầm, nay tự chuyển sang pipeline.
Chạy lại eval: `STYLE=lead|pipeline python3 eval/handoff-eval.py <dist/cli.js> <tag>`.

### Mức dùng Claude (0.12): `/orchestrator budget eco|claude|balanced|quality`

Lead ở 0.11 tự viết nhiều nên tốn token Claude. Từ 0.12, mặc định là `claude`, tức tiết kiệm token Claude:

- **Chọn model lead theo độ khó.**
  - Việc thường (viết code theo mô tả, câu hỏi ngắn) do **Haiku** dẫn.
  - Việc cần suy luận (so sánh, phân tích, thiết kế, gỡ lỗi, yêu cầu dài) do **Sonnet** dẫn.
  - Đang có phiên Sonnet thì nối tiếp phiên đó, vì đọc từ cache rẻ.
- **Lead chỉ quyết định và kiểm tra.** Lead chạy effort low, trần 4000 token output mỗi lượt, mỗi lượt khoảng 120 từ. Mọi phần viết dài hơn khoảng 8 dòng (code, test, bảng, giải thích) đều giao cho agy. Câu trả lời cuối gồm `{{helper:n}}` và vài câu của lead.
- **Kết quả helper gửi vào lead ở dạng rút gọn** (phần đầu và phần cuối, kèm mã kiểm). Lead cần xem đủ thì xin bằng khối `aic-more`.
- **Kiểm tra code không tốn token:** aic kiểm cú pháp trên máy (`py_compile`, `node --check`, `sh -n`, JSON). Lỗi thì lead giao sửa.
- **Duyệt độc lập** chỉ chạy khi có code dài (từ 25 dòng). Haiku chỉ trả đạt/không đạt kèm tối đa 3 lỗi ngắn.
- **Việc phụ chạy bằng agy:** cập nhật sổ, tóm tắt, bàn giao chạy bằng executor agy thay vì Haiku.

Các mức khác:
- `eco`: agy dẫn dắt trong một hội thoại agy liên tục và tự viết hết. agy chỉ hỏi Claude (Sonnet, câu trả lời tối đa 150 từ, tối đa 2 lần) khi gặp quyết định khó, kèm Haiku duyệt code dài.
- `balanced`: Sonnet dẫn, effort medium, Haiku duyệt khi có code hoặc ràng buộc.
- `quality`: như 0.11.

Dòng trạng thái hiện token Claude của lượt trước (vào, cache, ra).

**Đo lại tuần tự** cùng 3 việc của 0.11, ngày 06/12, chạy lần lượt 0.10 → 0.11 → 0.12 → eco. Planner Opus, executor gemini-4-hydrogen-low.

| | Claude vào / cache / ra | Chi phí Claude quy đổi | agy vào / cache / ra | Thời gian | Hạn mức 5h |
|---|---|---|---|---|---|
| 0.10 pipeline | 19.6k / 2.4k / 5.2k | 182 m$ | 86k / 0 / 7.8k | 131s | 51% → 50% |
| 0.11 lead | 34.1k / 46.7k / 16.3k | 131 m$ | 14k / 117k / 9.8k | 198s | 50% → 49% |
| **0.12 (`claude`)** | **20.8k / 20.1k / 5.4k** | **47 m$ (−74% so với 0.10)** | 11k / 62k / 5.9k | **98s** | 49% → 49% |
| 0.12 `eco` | 6.5k / 0 / 1.8k (chỉ Haiku duyệt) | 2 m$ | 30k / 59k / 4.5k* | ≈ 74s | 49% → 49% |

\* Số của eco cộng cả 3 việc.

Chi phí quy đổi theo giá API: Opus $4/$20, Sonnet $2/$10, Haiku $0.1/$0.5 cho mỗi triệu token vào/ra. Hạn mức 5h chỉ hiện số nguyên phần trăm, nên chênh dưới 1% không đo được.

**Giám khảo mù** (Opus, tổng /150):
- 0.10 128, 0.12 129.
- 0.11 131, 0.12 132.
- 0.10 130, eco 137.
- 0.12 136, eco 132. eco yếu hơn ở việc phân tích.

Nói cách khác, chất lượng ngang nhau trong sai số của giám khảo.

**handoff-eval** (2 bài, mỗi kiểu chạy 3 lần):
- 0.12 đạt 6/6. Haiku dẫn: Claude khoảng 12k vào, 0.5–1.1k ra; mất 30–49s.
- eco đạt 6/6, không tốn token Claude, mất 15–55s.

### Kiểu pipeline (như 0.10)

Khi chạy, mỗi bước là một dòng cập nhật tại chỗ (○ chờ · ✻ đang chạy · ✓ xong); xong thì thu gọn còn
`● Orchestrator · kế hoạch 3 bước · đạt 9/10 · 19.6s · ctrl+o xem từng bước`, câu trả lời cuối hiện ngay bên dưới.
Ctrl+O (hoặc `/expand`) mở màn hình chi tiết: kế hoạch, kết quả từng bước, có thể mở/thu gọn từng mục (Enter, `a` = tất cả, `q` đóng).

1. **Planner** (mặc định `claude:claude-opus-5-5`) nhận nhiệm vụ, trả về kế hoạch JSON 1–4 bước kèm ghi chú chung cho executor. Câu hỏi ngắn, đơn giản thì bỏ bước này.
2. **Executor** (mặc định `agy:gemini-4-carbon-low`) chạy lần lượt từng bước: thấy bước liền trước đầy đủ, các bước cũ hơn rút gọn. **Bước cuối viết luôn câu trả lời hoàn chỉnh**, không cần lượt tổng hợp riêng.
3. **Duyệt** (bật mặc định, `/review off` để tắt): planner chấm theo 4 tiêu chí (đúng, đủ, đúng trọng tâm, code chạy được) và trả JSON gồm đạt/chưa, điểm /10, vấn đề cụ thể, cách sửa.
   - Đạt (≥ 8/10): trả kết quả.
   - Chưa đạt: executor sửa đúng các vấn đề đó rồi duyệt lại. Nếu người duyệt thấy sai từ cách tiếp cận, planner lập lại kế hoạch.
   - Dừng khi đạt, hết số lần sửa (`/rounds`, mặc định 2), hoặc điểm không tăng nữa; khi đó lấy bản có điểm cao nhất.
   - Câu trả lời ngắn, không có code thì không tốn lượt duyệt.
4. Khối tiến trình hiện từng vòng: `Duyệt lần 1 · chưa đạt 6/10 · 2 vấn đề`, `Sửa lần 1`, `Duyệt lần 2 · đạt 9/10`. Thu gọn thành `● Orchestrator · kế hoạch 2 bước · sửa 1 lần → đạt 9/10 · 31s`. Ctrl+O xem nhận xét từng lần duyệt.

**Chat tự soát** (`/review on|off|auto`, mặc định `auto`): khi câu trả lời có code hoặc dài, `claude:haiku` soát lại theo cùng tiêu chí. Chỉ khi thấy lỗi thật mới viết lại, hiện dưới tiêu đề "Bản đã sửa". **Agent** được dặn tự chạy build/test/lint sẵn có sau khi sửa code và báo đã kiểm tra bằng lệnh gì.

**Token đo thật** (cùng nhiệm vụ "viết script backup /var/www…", planner sonnet → executor gemini-4-carbon-low):

| | Lượt gọi | Token vào tính đủ | Token cache | Ra |
|---|---|---|---|---|
| 0.7 (không duyệt) | 2 | 21.7k | 0 | 1.1k |
| 0.8 (có duyệt) | 3 | 6.1k | 17k | 0.9k |

agy tự nạp ~17k token ngữ cảnh mỗi lượt. Cờ `--disable-slash-commands` giúp phần này được đọc từ cache, chỉ còn ~2k token tính đủ. `/trace` và `/usage` tách riêng cột "vào" và "cache".

Preset có sẵn (`/orchestrator`): `tiet-kiem`, `chat-luong`, `chi-claude`, `chi-google`, hoặc tự tạo.
Model mạnh chỉ đọc nhiệm vụ và viết kế hoạch ngắn, phần sinh nội dung dài do model rẻ làm, nên tốn ít hạn mức của model mạnh hơn. `/usage` cho thấy token theo từng model.

## Cấu trúc

```
install.sh / .ps1    cài, cập nhật, gỡ (macOS/Linux, Windows)
src/
  cli.ts             REPL, chế độ một lần (App = Commands + giao diện terminal)
  cmds.ts            lệnh quản lý dùng chung CLI và web: skills, plugin, workspace, rewind, init, export, doctor
  engine.ts          lõi không phụ thuộc giao diện: phiên, chế độ, orchestrator, agent → phát EngineEvent
  events.ts          kiểu sự kiện engine (dùng chung CLI và web)
  termview.ts        vẽ sự kiện engine ra terminal
  commands.ts        danh sách lệnh, system prompt, nhận diện việc đơn giản/phức tạp
  web/server.ts      aic web: HTTP + WebSocket, mã truy cập, API phiên/file/lệnh
  web/ws.ts          WebSocket tối giản (RFC 6455), không thêm thư viện
  lineinput.ts       ô nhập có gợi ý khi gõ (/ lệnh, @ file), Ctrl+O
  picker.ts          bộ chọn bằng phím mũi tên
  orchestrator.ts    planner → executor → tổng hợp → duyệt
  liveblock.ts       khối tiến trình cập nhật tại chỗ, thu gọn khi xong
  viewer.ts          màn hình chi tiết mở/thu gọn (Ctrl+O)
  codecheck.ts       kiểm cú pháp khối code trên máy (py_compile, node --check, sh -n, JSON)
  lead.ts            orchestrator kiểu lead: phiên claude liên tục, giao việc aic-delegate, {{helper:n}}
  agent.ts           chế độ agent (claude -p, hỏi phép từng thao tác, plan mode, danh sách việc)
  checkpoint.ts      điểm khôi phục file cho /rewind
  permrules.ts       luật allow/deny kiểu Claude Code
  hooks.ts           hook UserPromptSubmit/Stop/SessionStart, thông báo
  styles.ts          output style tuỳ chỉnh
  context.ts         tóm tắt chạy + chuyển giao ngữ cảnh khi đổi model
  workspace.ts       workspace (~/.ai-centralize/workspaces.json)
  session.ts         lưu/mở lại phiên
  extensions.ts      skill, lệnh tuỳ chỉnh, plugin, marketplace
  markdown.ts        hiển thị markdown theo luồng (ngắt dòng, bảng, code)
  config.ts          đọc/ghi ~/.ai-centralize/config.json
  update.ts          aic update / uninstall, báo bản mới
  usage.ts           đếm token theo model
  providers/
    types.ts         interface Provider chung
    claude-cli.ts    Claude qua `claude -p --output-format stream-json`
    agy-cli.ts       Antigravity qua `agy -p`, danh sách từ `agy models`
    subprocess.ts    chạy CLI con, gộp lịch sử thành prompt
    registry.ts      phân tích "provider:model"
web/                 giao diện React + Vite, build ra dist/webui (npm run build)
```

So sánh tính năng claude CLI / agy / aic và lý do chọn: [docs/feature-study.md](docs/feature-study.md).

Thêm nền tảng mới: viết class cài `Provider`, đăng ký trong `registry.ts`.

## Giả định (cần xác nhận)

- **`agy`** (đã xác nhận với bản 1.5.24): gọi `agy -p "<prompt>" --model <tên> --output-format stream-json --disable-slash-commands`. Mỗi lần gọi agy tự nạp khoảng 17 nghìn token ngữ cảnh (phần lớn đọc từ cache) và mất khoảng 12 giây; số token lấy từ event `result` của agy. Đổi cách gọi bằng `AIC_AGY_ARGS` nếu cần.
- `claude` và `agy` được tìm trong PATH, rồi trong `~/.local/bin`, nên không cần thêm vào PATH.
- `agy models` có cả `gemini-pro-orchestrator` (`-neon`, `-argon`) và Claude Opus/Sonnet 5.5. Dùng `/models agy` để xem.
- Backend `cli` không giữ phiên giữa các lần gọi: lịch sử (hoặc tóm tắt chạy + tin gần nhất khi hội thoại dài) được gộp vào prompt mỗi lượt. aic gọi `claude -p` với `--setting-sources project` để bỏ hook/plugin của bạn cho nhanh (bật lại bằng `AIC_CLAUDE_FULL=1`).
- Tên `opus`, `sonnet`, `haiku` dùng được với backend `cli` của Claude.
