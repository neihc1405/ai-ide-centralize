import { c } from "./ui.js";

/**
 * Lỗi thân thiện: một dòng nói chuyện gì xảy ra (tiếng Việt, ngắn) + một dòng gợi ý cách sửa.
 * Giữ thông báo gốc (rút gọn) để người dùng vẫn tra được.
 */
const RULES: { re: RegExp; what: string; fix: string }[] = [
  {
    re: /Không tìm thấy lệnh `claude`|claude: command not found|spawn claude ENOENT/i,
    what: "Chưa cài Claude Code (lệnh claude)",
    fix: "Cài: npm install -g @anthropic-ai/claude-code, rồi chạy claude một lần để đăng nhập. Xem docs/INSTALL.md",
  },
  {
    re: /Không tìm thấy lệnh `agy`|agy: command not found|spawn agy ENOENT/i,
    what: "Chưa cài Antigravity CLI (lệnh agy)",
    fix: "Cài agy theo docs/INSTALL.md, hoặc chỉ dùng Claude: /model claude:sonnet",
  },
  {
    re: /not logged in|please (run )?\/?login|invalid api key|authentication|unauthori[sz]ed|\b401\b|OAuth token has expired|log ?in again/i,
    what: "CLI chưa đăng nhập hoặc phiên đăng nhập đã hết hạn",
    fix: "Claude: chạy claude rồi /login · agy: chạy agy rồi đăng nhập Google · kiểm tra lại: /doctor",
  },
  {
    re: /\b429\b|rate.?limit|usage limit|quota|limit reached|hết hạn mức|resource.?exhausted/i,
    what: "Đã chạm hạn mức của gói",
    fix: "Xem /usage · chuyển nền tảng: /fallback auto hoặc /model agy:gemini-4-carbon-low",
  },
  {
    re: /\b529\b|overloaded|quá tải|\b503\b|unavailable/i,
    what: "Máy chủ model đang quá tải",
    fix: "Thử lại sau ít phút, hoặc bật /fallback auto để tự chuyển sang nền tảng kia",
  },
  {
    re: /ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network|fetch failed|socket hang up/i,
    what: "Lỗi mạng khi CLI gọi model",
    fix: "Kiểm tra kết nối Internet/VPN/proxy rồi gửi lại câu hỏi (↑ để lấy lại câu cũ)",
  },
  {
    re: /timed? ?out|ETIMEDOUT|print-timeout/i,
    what: "Model trả lời quá lâu nên bị ngắt",
    fix: "Gửi lại, chia nhỏ yêu cầu, hoặc dùng model nhanh hơn (/model)",
  },
  {
    re: /EACCES|permission denied/i,
    what: "Không có quyền đọc/ghi file",
    fix: "Kiểm tra quyền thư mục (ls -l) hoặc chạy aic trong thư mục của bạn",
  },
  {
    re: /prompt is too long|maximum context|context (length|window)|input is too long/i,
    what: "Hội thoại quá dài so với ngữ cảnh của model",
    fix: "Chạy /compact để tóm tắt, hoặc /clear để bắt đầu lại",
  },
];

export function friendlyError(msg: string): { what: string; fix: string; raw: string } {
  const raw = msg.replace(/\s+/g, " ").trim().slice(0, 220);
  for (const r of RULES) if (r.re.test(msg)) return { what: r.what, fix: r.fix, raw };
  return { what: raw || "Có lỗi không rõ", fix: "Thử lại; nếu lặp lại hãy chạy /doctor để kiểm tra claude/agy", raw: "" };
}

/** In lỗi: "✗ chuyện gì · ↳ cách sửa · (chi tiết)". */
export function formatError(msg: string): string {
  const f = friendlyError(msg);
  return (
    c.red(`  ✗ ${f.what}`) +
    "\n" +
    c.gray("    ↳ ") +
    f.fix +
    (f.raw && f.raw !== f.what ? "\n" + c.gray(`    chi tiết: ${f.raw}`) : "") +
    "\n"
  );
}
