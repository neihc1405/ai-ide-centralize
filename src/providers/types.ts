// Lớp provider chung: mọi nền tảng AI cắm vào CLI qua interface này.

export type Role = "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
  /** Ảnh đính kèm (đường dẫn tuyệt đối trên máy), chỉ ở tin của người dùng. */
  images?: string[];
  /** Model đã viết tin này (chỉ với tin của trợ lý). */
  model?: string;
}

export interface Usage {
  /** Token vào không nằm trong cache (tính đầy đủ vào hạn mức). */
  inputTokens: number;
  outputTokens: number;
  /** Token vào đọc từ cache (rẻ hơn nhiều). */
  cachedTokens?: number;
}

/** Quyền dùng tool của model: chỉ chat, được đọc file, hoặc được sửa file (trong thư mục đang đứng). */
export type ToolsMode = "off" | "read" | "edit";

/** Một lần model gọi tool, để hiện kiểu Claude Code: ● Read(src/cli.ts) ⎿ Đọc 120 dòng. */
export interface ToolEvent {
  id: string;
  name: string;
  /** Tham số chính, ví dụ đường dẫn file hoặc lệnh. */
  detail: string;
  state: "start" | "done" | "error";
  output?: string;
  /** Tham số gốc của tool (để hiện diff khi sửa file). */
  input?: Record<string, any>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  system?: string;
  maxTokens?: number;
  /** Gọi mỗi khi có đoạn text mới (streaming). */
  onText?: (delta: string) => void;
  /** Trạng thái phụ (ví dụ "đang dùng tool ls") để hiện trên spinner. */
  onStatus?: (status: string) => void;
  signal?: AbortSignal;
  /** Mặc định "off": chạy trong thư mục tạm rỗng, không tool. */
  tools?: ToolsMode;
  /** Thư mục làm việc khi có tool (thường là thư mục bạn đang đứng). */
  cwd?: string;
  onTool?: (e: ToolEvent) => void;
  /** Mức suy nghĩ (--effort của claude/agy). */
  effort?: string;
  /** Nối tiếp một phiên/cuộc hội thoại của CLI (agy --conversation): chỉ gửi tin mới. */
  resume?: string;
  /** Tổng token luỹ kế của cuộc hội thoại tới lần trước (agy báo usage luỹ kế khi nối tiếp). */
  prevTotals?: Totals;
}

/** Token luỹ kế thô của một cuộc hội thoại agy. */
export interface Totals {
  input: number;
  output: number;
  cache: number;
}

export interface ChatResult {
  text: string;
  usage: Usage;
  /** Thời gian xử lý phía API (nếu CLI báo), để tách khỏi thời gian khởi động CLI. */
  apiMs?: number;
  /** Id phiên/cuộc hội thoại của CLI (để nối tiếp lần sau). */
  sessionId?: string;
  /** Token luỹ kế thô của cuộc hội thoại (agy). */
  totals?: Totals;
}

export interface Provider {
  /** Tiền tố dùng trong tên model, ví dụ "claude" trong "claude:claude-sonnet-5-5". */
  readonly id: string;
  readonly displayName: string;
  /** Model gợi ý sẵn, dùng khi chưa gọi được API liệt kê model. */
  readonly suggestedModels: string[];
  isConfigured(): boolean;
  /** Mô tả ngắn cách cấu hình xác thực còn thiếu. */
  authHint(): string;
  listModels(): Promise<string[]>;
  chat(req: ChatRequest): Promise<ChatResult>;
}
