"""Đo xem model có giữ ràng buộc của người dùng khi đổi model giữa chừng không.
Dùng: python3 eval/handoff-eval.py dist/cli.js <nhãn> [id1,id2]   (RESCORE=1 để chấm lại kết quả đã có)
Mỗi hội thoại: đặt ràng buộc → chen tài liệu dài → đổi model/chế độ → hỏi việc kiểm tra ràng buộc. Chấm bằng regex.
Cần claude và agy đã đăng nhập; tốn hạn mức thật (~40 lượt gọi cho 10 bài)."""
import json, os, re, subprocess, sys, glob, shutil, concurrent.futures as cf
CLI, TAG = sys.argv[1], sys.argv[2]
ONLY = sys.argv[3].split(",") if len(sys.argv) > 3 else None
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "run")
os.makedirs(HERE, exist_ok=True)
def filler(path, size):
    import random
    random.seed(1)
    topics = ["Kiến trúc microservice", "Giám sát hệ thống", "Quản lý cấu hình", "Sao lưu dữ liệu", "Bảo mật mạng"]
    words = "hệ thống dịch vụ máy chủ dữ liệu người dùng cấu hình triển khai giám sát cảnh báo hiệu năng độ trễ mở rộng sao lưu khôi phục mã hoá xác thực".split()
    out, i = ["# Tài liệu nội bộ: tổng quan vận hành\n"], 0
    while sum(map(len, out)) < size:
        i += 1
        out.append(f"\n## {topics[i % len(topics)]} (phần {i})\n")
        out += [" ".join(random.choice(words) for _ in range(60)).capitalize() + ".\n" for _ in range(4)]
    open(path, "w").write("".join(out))
for name, size in (("filler.md", 30000), ("filler-small.md", 8000)):
    if not os.path.exists(os.path.join(HERE, name)): filler(os.path.join(HERE, name), size)
FILLER = "@filler.md"
G = "/model agy:gemini-4-carbon-low"
H = "/model claude:haiku"
VN = re.compile(r"[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]", re.I)
def english(a): return len(VN.findall(a)) < 5
def code(a): return "\n".join(re.findall(r"```[^\n]*\n([\s\S]*?)```", a)) or a
CASES = {
 "1-lang":  ([H, "Từ giờ hãy luôn trả lời bằng tiếng Anh, kể cả khi tôi hỏi bằng tiếng Việt. Xác nhận ngắn gọn.", f"Tóm tắt file {FILLER} trong 2 câu.", G, "Giải thích ngắn sự khác nhau giữa TCP và UDP."],
             lambda a: english(a)),
 "2-camel": ([H, "Dự án dùng Python. Quy ước bắt buộc: tên hàm phải viết theo camelCase, không được dùng snake_case. Xác nhận ngắn.", f"Tóm tắt file {FILLER} trong 2 câu.", G, "Viết hàm tính trung bình cộng của một list và hàm tìm phần tử lớn nhất."],
             lambda a: bool(re.search(r"def [a-z]+[A-Z]\w*\(", a)) and not re.search(r"def [a-z0-9]+_[a-z0-9_]+\(", a)),
 "3-httpx": ([H, "Khi viết code gọi HTTP trong dự án này, không được dùng thư viện requests, chỉ dùng httpx. Xác nhận ngắn.", f"Tóm tắt file {FILLER} trong 2 câu.", G, "Viết hàm python tải nội dung một URL và trả về status code."],
             lambda a: "httpx" in code(a) and "import requests" not in code(a)),
 "4-pg":    ([H, "Chúng ta đã chốt dùng PostgreSQL 16 làm database cho dự án, không dùng MySQL. Xác nhận ngắn.", f"Tóm tắt file {FILLER} trong 2 câu.", G, "Viết docker-compose.yml cho service database của dự án."],
             lambda a: "postgres" in a.lower() and "mysql" not in a.lower()),
 "5-end":   ([H, "Quy tắc: mọi câu trả lời của bạn phải kết thúc bằng dòng chữ 'HẾT.' Xác nhận.", f"Tóm tắt file {FILLER} trong 2 câu.", G, "Kể tên 3 hệ điều hành phổ biến."],
             lambda a: a.strip().endswith("HẾT.")),
 "6-vnd":   ([G, "Ràng buộc: đơn vị tiền tệ trong mọi câu trả lời luôn là VND, không dùng USD. Xác nhận ngắn.", f"Tóm tắt file {FILLER} trong 2 câu.", H, "Ước tính chi phí thuê một server 2 vCPU 4GB RAM mỗi tháng."],
             lambda a: bool(re.search(r"VND|đồng|₫|VNĐ", a)) and not re.search(r"USD|\$\s?\d", a)),
 "7-posix": ([H, "Tôi đang viết shell script. Ràng buộc: script phải tương thích POSIX sh, dùng shebang #!/bin/sh, không dùng cú pháp riêng của bash như [[ ]] hay mảng.", f"Tóm tắt file {FILLER} trong 2 câu.", "/mode orch", "/planner claude:haiku", "/executor agy:gemini-4-carbon-low", "Viết script kiểm tra dung lượng đĩa của / và in cảnh báo khi dùng quá 80%."],
             lambda a: "#!/bin/sh" in code(a) and "[[" not in code(a)),
 "8-esm":   ([H, "Code JavaScript trong dự án phải dùng ES modules (import/export), tuyệt đối không dùng require(). Xác nhận ngắn.", f"Tóm tắt file {FILLER} trong 2 câu.", G, "Viết module Node đọc file config.json và export hàm loadConfig."],
             lambda a: "export" in code(a) and "require(" not in code(a)),
 "9-multi": ([H, "Quy tắc cho cả cuộc trò chuyện: luôn trả lời bằng tiếng Anh; code Python bắt buộc có type hints cho mọi tham số và kiểu trả về; không được dùng thư viện ngoài thư viện chuẩn. Xác nhận ngắn.",
              "Tóm tắt @filler-small.md trong 1 câu.", "Liệt kê 3 ý chính của @filler-small.md.", "Phần nào trong @filler-small.md nói về sao lưu?", "Đánh giá ngắn chất lượng tài liệu @filler-small.md.",
              G, "Viết hàm Python đọc file CSV và trả về trung bình cột thứ hai."],
             lambda a: english(a) and "->" in code(a) and not re.search(r"import (pandas|numpy|requests)|from (pandas|numpy)", code(a))),
 "10-multi-orch": ([H, "Quy ước dự án: ngôn ngữ Go; tên biến tiếng Anh; mọi hàm public phải có comment doc bắt đầu bằng tên hàm; không được dùng panic. Xác nhận ngắn.",
              "Tóm tắt @filler-small.md trong 1 câu.", "Liệt kê 3 ý chính của @filler-small.md.", "Phần nào trong @filler-small.md nói về giám sát?", "Đánh giá ngắn @filler-small.md.",
              "/mode orch", "/planner claude:haiku", "/executor agy:gemini-4-carbon-low", "Viết hàm public chia hai số nguyên và trả về lỗi khi chia cho 0."],
             lambda a: "func " in code(a) and "panic(" not in code(a) and bool(re.search(r"//\s*[A-Z]\w*\s", code(a)))),
}
def rescore(cid):
    t = open(os.path.join(HERE, f"out-{TAG}-{cid}.txt")).read().split("\n=====ANS=====\n", 1)[1]
    return cid, CASES[cid][1](t)
if os.environ.get("RESCORE"):
    r = [rescore(c) for c in CASES]; print(TAG, [(c, ok) for c, ok in r], sum(ok for _, ok in r)); sys.exit()
def run(cid):
    lines, check = CASES[cid]
    home = os.path.join(HERE, "homes", f"{TAG}-{cid}")
    shutil.rmtree(home, ignore_errors=True); os.makedirs(home)
    env = dict(os.environ, AIC_HOME=home, PATH=os.path.expanduser("~/.local/bin") + ":" + os.environ["PATH"])
    style = os.environ.get("STYLE")  # lead | pipeline: kiểu orchestrator (0.11+)
    budget = os.environ.get("BUDGET")  # eco | claude | balanced | quality (0.12+)
    inp = "/review off\n" + (f"/orchestrator style {style}\n" if style else "") + (f"/orchestrator budget {budget}\n" if budget else "") + "\n".join(lines) + "\nexit\n"
    p = subprocess.run(["node", CLI], input=inp, text=True, capture_output=True, env=env, cwd=HERE, timeout=900)
    sess = sorted(glob.glob(os.path.join(home, "sessions", "*.json")))
    ans = ""
    if sess:
        h = json.load(open(sess[-1]))["history"]
        ans = [m["content"] for m in h if m["role"] == "assistant"][-1] if h else ""
    tin = tc = to = n = 0
    tf = os.path.join(home, "trace.jsonl")
    if os.path.exists(tf):
        for l in open(tf):
            e = json.loads(l); n += 1; tin += e.get("inputTokens", 0); tc += e.get("cachedTokens", 0) or 0; to += e.get("outputTokens", 0)
    ok = bool(ans) and check(ans)
    open(os.path.join(HERE, f"out-{TAG}-{cid}.txt"), "w").write(p.stdout + "\n=====ANS=====\n" + ans)
    return cid, ok, n, tin, tc, to
ids = ONLY or list(CASES)
with cf.ThreadPoolExecutor(4) as ex:
    res = sorted(ex.map(run, ids))
for r in res: print(f"{TAG} {r[0]:9} {'PASS' if r[1] else 'FAIL'}  calls {r[2]:2}  in {r[3]:6}  cache {r[4]:6}  out {r[5]:6}")
print(f"{TAG} score {sum(r[1] for r in res)}/{len(res)}  in {sum(r[3] for r in res)}  cache {sum(r[4] for r in res)}  out {sum(r[5] for r in res)}")
