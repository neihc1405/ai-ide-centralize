# So sánh tính năng: Claude Code CLI · Antigravity CLI (agy) · aic

Nguồn: `claude --help` (2.1.336) và help của các lệnh con (`mcp`, `plugin`, `agents`), tài liệu Claude Code (chế độ tương tác, lệnh `/`, cài đặt, bộ nhớ, hook, checkpoint, output style, statusline, sub-agent, phím tắt); `agy --help` (1.5.24), các lệnh con (`usage`, `models`, `conversations`, `mcp`, `plugin`, `agents`, `acp`) và `agy changelog` (1.5.22 đến 1.5.24).

Ràng buộc của aic: chỉ gọi `claude -p` và `agy -p` bằng gói đã mua. Không dùng API key, không đọc token OAuth, không gọi HTTP trực tiếp. Vì vậy những tính năng cần giao diện tương tác riêng của từng CLI (hoặc cần token) thì aic không làm được.

Chú thích cột "aic": **0.10** là mới thêm ở bản này, **có** là đã có từ trước.

## Nhập liệu và phím tắt

| Tính năng | claude | agy | aic | Có làm? |
|---|---|---|---|---|
| Gợi ý lệnh `/` khi gõ | có | có | có | – |
| `@file`/thư mục, gợi ý khớp mờ | có | có | **0.10** (khớp mờ) | Có: dùng hằng ngày, công ít |
| `!lệnh` shell, kết quả vào ngữ cảnh | có | có | có | – |
| `#` ghi nhanh vào bộ nhớ | có (bản cũ) | không | không | Không: `/init` và sửa `AIC.md` đã đủ; dễ gõ nhầm với markdown |
| Xuống dòng (`\`+Enter, Shift+Enter) | có | có | có (`\`+Enter) | Shift+Enter cần `/terminal-setup` theo từng terminal, nên bỏ |
| Ctrl+R tìm lịch sử | có | có | có | – |
| Esc Esc: sửa câu trước / rewind | có | có (checkpoint) | **0.10** | Có: giá trị cao |
| Xếp hàng câu hỏi khi model đang chạy | có | có | có | – |
| Vim mode | có | có | không | Không: readline của Node không có vim mode; tự viết thì tốn công, ít người dùng |
| Dán ảnh / `@ảnh.png` | có | có | không | Để sau: phải mở tool Read cho chat và chép ảnh vào thư mục tạm; tốn token |
| Chủ đề màu `/theme` | có | có | không | Không: aic dùng màu ANSI cơ bản, theo theme của terminal |

## Chế độ, quyền và an toàn

| Tính năng | claude | agy | aic | Có làm? |
|---|---|---|---|---|
| Shift+Tab đổi chế độ | default → acceptEdits → plan | default / accept-edits / auto / plan | chat → orch → agent hỏi → tự sửa → **plan (0.10)** | Có |
| Plan mode (chỉ đọc, duyệt rồi làm) | `--permission-mode plan` + ExitPlanMode | `--mode plan` | **0.10** (qua claude, hộp duyệt 3 lựa chọn) | Có: giá trị cao, an toàn |
| Hộp xin phép từng thao tác | có | có | có | – |
| Luật allow/deny `Bash(npm test:*)` | `permissions` trong settings, `--allowedTools`/`--disallowedTools` | `/permissions`, rule Ask | **0.10** (`/permissions allow\|deny`, lựa chọn "luôn cho phép" lưu luật) | Có |
| Checkpoint + `/rewind` (hội thoại, code) | có | có (checkpoint) | **0.10** (sao lưu file trước khi agent sửa) | Có |
| `--add-dir` | có | có | **0.10** `/add-dir` | Có: công ít |
| Sandbox | có | `--sandbox` | agy luôn chạy `--sandbox` | – |

## Phiên và ngữ cảnh

| Tính năng | claude | agy | aic | Có làm? |
|---|---|---|---|---|
| `-c` / `-r` / `/resume` có lọc | có | có (`conversations list`) | có (bộ chọn có lọc) | – |
| `/compact`, `/context`, `/cost`/`/usage` | có | có | có (thêm % 5h/tuần của cả hai gói) | – |
| `/btw` hỏi bên lề, không lưu | không | có | **0.10** | Có: tiện, công ít |
| Bộ nhớ dự án (CLAUDE.md, GEMINI.md/AGENTS.md) | có | có | có (`AIC.md`, `/init`) | – |
| Fork phiên (`--fork-session`, `session/fork`) | có | có (ACP) | không | Không: `/rewind` đã bao phần lớn nhu cầu |
| Đặt tên phiên (`--name`, `/rename`) | có | có | tự lấy câu đầu | Để sau |
| `conversations clean/compact` (dọn đĩa) | không | có | không | Để sau |

## Mở rộng và tuỳ biến

| Tính năng | claude | agy | aic | Có làm? |
|---|---|---|---|---|
| Skill, lệnh tuỳ chỉnh, plugin, marketplace | có | có (`plugin import` từ claude) | có (định dạng Claude Code) | – |
| Hook (PreToolUse, PostToolUse, UserPromptSubmit, Stop, SessionStart…) | có | có (`hooks.json`) | **0.10**: UserPromptSubmit, Stop, SessionStart trong aic. PreToolUse/PostToolUse do claude tự chạy từ `.claude/settings.json` | Có, phần aic làm được |
| Output style tuỳ chỉnh | có (`.claude/output-styles`) | không | **0.10** (`/style new`, đọc cả thư mục của Claude Code) | Có |
| Statusline tuỳ chỉnh | có (lệnh nhận JSON) | có | **0.10** `/statusline <lệnh>` | Có: công ít |
| Sub-agent (`.claude/agents`, `--agents`) | có | có (`--agent`) | không | Không: orchestrator đã chia việc planner/executor; thêm Task tool cho agent làm tốn token |
| MCP (`mcp add/list`) | có | có | không (gọi với `--strict-mcp-config` cho nhanh) | Không: MCP làm mỗi lần gọi chậm và tốn ngữ cảnh. Ai cần thì đặt `AIC_CLAUDE_FULL=1` |
| Structured output `--json-schema` | có | có | không | Để sau: review JSON hiện tại parse ổn; agy chỉ áp schema cho kết quả cuối |

## Model và hạn mức

| Tính năng | claude | agy | aic | Có làm? |
|---|---|---|---|---|
| `/model` có chọn effort | có | có | **0.10** `/model <model> <effort>` (có `/effort` từ 0.7) | Có |
| Model dự phòng khi quá tải | `--fallback-model` (cùng hãng) | không | **0.10** `/fallback`: chuyển sang nền tảng kia khi hết % hạn mức hoặc lỗi 429/quá tải | Có: hai gói bù cho nhau |
| Xem hạn mức | `/usage` | `agy usage` | có, cả hai, trên dòng trạng thái | – |
| Nhiều model trong một lượt | không | không | orchestrator, sổ nhiệm vụ khi đổi model | Điểm riêng của aic |

## Tiện ích khác

| Tính năng | claude | agy | aic | Có làm? |
|---|---|---|---|---|
| Thông báo khi xong việc dài | có (cấu hình) | có (Remote Control) | **0.10**: chuông và thông báo hệ thống, lượt ≥ 30 giây | Có |
| Danh sách việc (todo) | TaskCreate/TaskUpdate (bản cũ TodoWrite) | có | **0.10**: checklist ☐ ◼ ☒ | Có |
| Shell chạy nền | có (`run_in_background`, `/bashes`) | có | không | Không: cần quản lý tiến trình nền và giao diện riêng; dùng terminal khác thì đơn giản hơn |
| Báo có bản mới, `update` | có | có | có | – |
| `/doctor`, `/export`, `/copy`, `/init` | có | một phần | có | – |
| Remote control, voice, swarm, ACP | có / không | có | không | Không: ngoài phạm vi một CLI chat |

## Đã kiểm tra thật (AIC_HOME tạm, claude:haiku)

- Plan mode: Claude trình kế hoạch, aic hiện hộp duyệt. Chọn "Có, tự sửa file" thì agent tạo và sửa file, quyền chuyển sang tự sửa.
- Danh sách việc: TaskCreate/TaskUpdate hiện thành checklist, cập nhật ☐ → ◼ → ☒.
- Esc Esc chọn "Hội thoại và code": file agent sửa được trả về nội dung cũ, file agent tạo bị xoá, hội thoại bị cắt, câu cũ được điền lại.
- Luật `deny Bash(rm:*)`: lệnh `rm keep.txt` bị chặn và không hỏi; Claude báo lại cho người dùng.
- Hook UserPromptSubmit: stdout của hook được gửi kèm câu hỏi và model làm theo. Hook Stop nhận JSON có `last_assistant_message`.
- Fallback: dùng một claude giả trả lỗi 429, aic tự chuyển sang `agy:gemini-4-carbon-low` và trả lời được.
- Statusline, `/style new` và chọn style, `/model … low`, `/add-dir`, `/btw` (không lưu vào lịch sử), gợi ý `@kp` → `@keep.txt`.
