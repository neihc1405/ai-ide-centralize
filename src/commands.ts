import type { Effort, EffortRole } from "./config.js";

/** Hằng số và hàm dùng chung giữa CLI, engine và giao diện web. */

/** Câu hỏi ngắn, không phải việc viết/sửa/thiết kế: bỏ bước lập kế hoạch (đỡ 1 lượt model mạnh). */
export function isSimpleTask(task: string): boolean {
  const t = task.trim();
  if (t.length > 90 || t.includes("\n") || t.includes("```")) return false;
  return !/(viết|tạo|code|script|hàm|class|so sánh|phân tích|thiết kế|kế hoạch|refactor|sửa|tối ưu|triển khai|deploy|các bước|hướng dẫn|giải thích chi tiết|write|build|implement|design|compare|fix)/i.test(t);
}
/** Bảng phím tắt (gõ "?" ở ô trống, hoặc /keys). */
export const SHORTCUTS = [
  "/          danh sách lệnh",
  "@file      đính kèm file/thư mục",
  "!lệnh      chạy shell, kết quả vào ngữ cảnh",
  "\\ + Enter  xuống dòng",
  "↑ ↓        chọn gợi ý (khi có) / lịch sử",
  "Enter Tab  lấy gợi ý đang chọn · Esc đóng",
  "Ctrl+R     tìm trong lịch sử",
  "Shift+Tab  đổi chế độ chat/orch/agent",
  "Esc        dừng model đang trả lời",
  "Esc Esc    quay lại câu trước (rewind)",
  "Ctrl+O     xem chi tiết lượt vừa rồi",
  "Ctrl+C ×2  thoát (hoặc gõ exit)",
  "/usage     hạn mức · /usage live",
  "/model     đổi model · /help đủ lệnh",
];

/** Việc cần suy luận nhiều (phân tích, thiết kế, gỡ lỗi…): lead dùng model mạnh hơn khi tiết kiệm token Claude. */
export function isComplexTask(task: string): boolean {
  const t = task.trim();
  if (t.length > 600) return true;
  if ((t.match(/(^|\n)\s*(\d+[.)]|[-*•])\s/g) ?? []).length >= 4) return true;
  return /(so sánh|phân tích|thiết kế|kiến trúc|đánh giá|chiến lược|tối ưu|gỡ lỗi|debug|nguyên nhân|vì sao|tại sao|refactor|trade-?off|đánh đổi|chọn giữa|migrat|bảo mật|security|hiệu năng|performance|compare|design|architect|analy[sz]|root cause)/i.test(t);
}

export const SYSTEM_PROMPT = "Bạn là trợ lý lập trình trong terminal. Trả lời ngắn gọn, chính xác, dùng markdown khi cần.";

/** Danh sách lệnh: dùng cho /help và gợi ý khi gõ. */
export const COMMANDS: { name: string; args?: string; desc: string }[] = [
  { name: "/help", desc: "Xem trợ giúp" },
  { name: "/model", args: "[provider:model] [effort]", desc: "Chọn model chat (kèm mức effort tuỳ chọn)" },
  { name: "/orchestrator", desc: "Chọn hoặc tạo cấu hình orchestrator (preset)" },
  { name: "/orch", args: "<nhiệm vụ>", desc: "Chạy 1 nhiệm vụ bằng orchestrator" },
  { name: "/planner", args: "[provider:model] [effort]", desc: "Chọn model lập kế hoạch/dẫn dắt (menu + effort)" },
  { name: "/executor", args: "[provider:model] [effort]", desc: "Chọn model thực thi (menu + effort)" },
  { name: "/mode", args: "[chat|orch|agent]", desc: "Chat thường, orchestrator hay agent" },
  { name: "/permissions", args: "[ask|edit|plan|allow|deny|remove] …", desc: "Quyền agent (hỏi/tự sửa/lập kế hoạch) và luật allow/deny kiểu Claude Code" },
  { name: "/review", args: "on|off|auto", desc: "Duyệt kết quả: orchestrator duyệt + sửa vòng lặp; chat tự soát (auto: khi có code/dài)" },
  { name: "/rounds", args: "<0-5>", desc: "Số lần sửa tối đa khi người duyệt chấm chưa đạt (mặc định 2)" },
  { name: "/steps", args: "<số>", desc: "Số bước tối đa planner được chia" },
  { name: "/notes", args: "<chỉ dẫn>", desc: "Chỉ dẫn thêm cho planner (trống để xoá)" },
  { name: "/models", args: "[claude|agy]", desc: "Liệt kê model" },
  { name: "/status", desc: "Xem cấu hình hiện tại" },
  { name: "/usage", desc: "% hạn mức gói còn lại (5 giờ, tuần) + token đã dùng · /usage live tự cập nhật" },
  { name: "/keys", desc: "Bảng phím tắt (hoặc gõ ? ở ô trống)" },
  { name: "/effort", args: "[chat|planner|executor|review] [low|medium|high|xhigh|max|auto]", desc: "Mức suy nghĩ (--effort) chung hoặc theo vai" },
  { name: "/rewind", desc: "Quay lại trước một câu hỏi: cắt hội thoại và/hoặc trả file agent đã sửa (Esc Esc)" },
  { name: "/btw", args: "<câu hỏi>", desc: "Hỏi nhanh bên lề: dùng ngữ cảnh hiện tại nhưng không lưu vào hội thoại" },
  { name: "/add-dir", args: "<thư mục>", desc: "Cho agent đọc/sửa thêm thư mục ngoài thư mục làm việc" },
  { name: "/fallback", args: "[auto|off|provider:model]", desc: "Model dự phòng khi hết hạn mức/quá tải (auto: nền tảng kia)" },
  { name: "/notify", args: "[on|off|<giây>]", desc: "Báo chuông + thông báo hệ thống khi lượt chạy lâu xong" },
  { name: "/statusline", args: "[lệnh|off]", desc: "Thêm một dòng trạng thái do lệnh shell của bạn in ra (như Claude Code)" },
  { name: "/hooks", desc: "Xem hook đang cấu hình (UserPromptSubmit, Stop, SessionStart)" },
  { name: "/ledger", args: "[pin|drop|update|clear]", desc: "Sổ nhiệm vụ: ràng buộc nguyên văn, quyết định, file… mọi model đều nhận khi bàn giao" },
  { name: "/init", desc: "Phân tích dự án, tạo AIC.md (ghi nhớ dự án luôn gửi kèm)" },
  { name: "/export", args: "[file.md]", desc: "Xuất hội thoại ra file markdown" },
  { name: "/copy", desc: "Chép câu trả lời gần nhất vào clipboard · /copy code [n] chép khối code" },
  { name: "/doctor", desc: "Kiểm tra claude, agy, đăng nhập, hạn mức, thư mục dữ liệu" },
  { name: "/trace", desc: "Thời gian từng giai đoạn của lượt vừa rồi (tìm chỗ chậm)" },
  { name: "/verbose", args: "on|off", desc: "Hiện thêm: thời gian/token mỗi lượt, kết quả từng bước" },
  { name: "/skills", args: "[add|new|remove|show] …", desc: "Xem, gọi, cài (GitHub/đường dẫn), tạo skill" },
  { name: "/plugin", args: "[install|marketplace|enable|disable|update|remove] …", desc: "Cài và quản lý plugin, marketplace" },
  { name: "/style", args: "[ngan|vua|chi-tiet|<style>|new <tên>]", desc: "Độ dài/phong cách trả lời; output style tuỳ chỉnh dạng Claude Code" },
  { name: "/workspace", args: "[new|switch|list|rename|delete|dir|notes|set] …", desc: "Workspace chat riêng (alias /ws)" },
  { name: "/ws", args: "[tên]", desc: "Đổi workspace nhanh" },
  { name: "/expand", desc: "Xem chi tiết từng bước của lượt orchestrator vừa rồi (Ctrl+O)" },
  { name: "/resume", desc: "Mở lại một phiên trò chuyện đã lưu" },
  { name: "/compact", desc: "Tóm tắt hội thoại để giảm ngữ cảnh" },
  { name: "/context", desc: "Ngữ cảnh đang dùng bao nhiêu token" },
  { name: "/cost", desc: "Như /usage" },
  { name: "/clear", desc: "Bắt đầu hội thoại mới" },
  { name: "/update", desc: "Cập nhật aic lên bản mới nhất" },
  { name: "/exit", desc: "Thoát (hoặc gõ exit, quit, :q, Ctrl+D)" },
];

export const HELP =
  "Lệnh (gõ / để thấy gợi ý, Tab để điền):\n" +
  COMMANDS.map((c) => `  ${(c.name + (c.args ? " " + c.args : "")).padEnd(34)} ${c.desc}`).join("\n") +
  `
Phím tắt: Esc hoặc Ctrl+C khi đang trả lời = dừng · Ctrl+C khi đang gõ = xoá dòng, 2 lần ở dòng trống = thoát
  Thoát: exit · quit · :q · /exit · Ctrl+D (phiên được lưu, mở lại bằng aic -c)
  Ctrl+O = mở chi tiết lượt vừa chạy (các bước orchestrator, kết quả từng tool của agent)
  Ctrl+R = tìm trong lịch sử câu đã gõ (lưu giữa các lần mở) · gõ trong lúc model đang trả lời = xếp hàng, Enter để gửi tiếp
  Shift+Tab = đổi chế độ: chat → orchestrator → agent (hỏi khi sửa) → agent (tự sửa file) → agent (lập kế hoạch) · ↑/↓ = lịch sử · \ rồi Enter = xuống dòng
  Esc Esc (ô trống) = quay lại câu trước để sửa (/rewind), có thể trả cả file agent đã sửa
  @đường/dẫn = đính kèm file · !lệnh = chạy lệnh shell, kết quả đưa vào ngữ cảnh
Skill/plugin: /tên-skill [yêu cầu] để gọi · /skills add owner/repo · /plugin install owner/repo
  Dùng chung định dạng với Claude Code (SKILL.md, commands/*.md, .claude-plugin/); skill trong ~/.claude cũng dùng được.
Chế độ agent: Claude đọc file, sửa code, chạy lệnh trong thư mục hiện tại; sửa file/chạy lệnh đều hỏi bạn trước.
Lựa chọn được lưu vào ~/.ai-centralize/config.json.
Tên model không có tiền tố sẽ được đoán (claude-*, opus/sonnet/haiku → claude; gemini-* → agy).`;

/** Điểm khớp mờ cho gợi ý @file: chuỗi con > đầu tên file > các ký tự theo thứ tự. 0 = không khớp. */
export function fuzzyScore(q: string, f: string): number {
  if (!q) return 1;
  const fl = f.toLowerCase();
  const base = fl.slice(fl.lastIndexOf("/", fl.length - 2) + 1);
  if (base.startsWith(q)) return 1000;
  if (fl.startsWith(q)) return 900;
  const i = fl.indexOf(q);
  if (i >= 0) return 800 - Math.min(i, 300) + (base.includes(q) ? 100 : 0);
  let j = 0;
  let score = 400;
  let prev = -1;
  for (let k = 0; k < fl.length && j < q.length; k++)
    if (fl[k] === q[j]) {
      if (prev >= 0 && k !== prev + 1) score -= Math.min(k - prev, 20);
      prev = k;
      j++;
    }
  return j === q.length ? Math.max(1, score) : 0;
}

/** Lỗi hết hạn mức / quá tải: thử lại bằng model dự phòng. */
export const LIMIT_RE = /rate.?limit|usage limit|quota|exhaust|overload|529|too many requests|limit reached|resource_exhausted|hết hạn mức/i;

export const ROLE_NAME: Record<EffortRole, string> = { model: "chat", planner: "planner", executor: "executor", review: "review" };
export const EFFORT_HINT: Record<Effort, string> = {
  low: "nhanh, ít token nhất",
  medium: "cân bằng",
  high: "suy nghĩ kỹ hơn, tốn token hơn",
  xhigh: "rất kỹ",
  max: "tối đa, tốn hạn mức nhất",
};

/** Gợi ý ngắn cạnh tên model trong bộ chọn. */
export function modelHint(m: string, current: boolean): string {
  const tag = current ? "đang dùng · " : "";
  const id = m.replace(/^\w+:/, "");
  if (m.startsWith("claude:")) {
    if (/opus/.test(id)) return tag + "Claude Opus · mạnh nhất, tốn hạn mức nhất · chọn effort sau";
    if (/sonnet/.test(id)) return tag + "Claude Sonnet · cân bằng · chọn effort sau";
    if (/haiku/.test(id)) return tag + "Claude Haiku · nhanh, rẻ · chọn effort sau";
    return tag + "Claude · chọn effort sau";
  }
  const lvl = id.match(/-(low|medium|high|xhigh|max)$/)?.[1];
  return tag + "Antigravity" + (lvl ? ` · mức ${lvl}` : /orchestrator/.test(id) ? " · orchestrator" : "");
}
