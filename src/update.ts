import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DIR } from "./config.js";

/** Thư mục mã nguồn đang chạy (cha của dist/). */
export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const RAW = process.env.AIC_RAW_BASE ?? "https://raw.githubusercontent.com/neihc1405/ai-ide-centralize";
const isWin = process.platform === "win32";

/** Thông tin do install.sh / install.ps1 ghi lại; không có nghĩa là đang chạy từ mã nguồn tự clone. */
export interface InstallInfo {
  repo: string;
  branch: string;
  appDir: string;
  binDir: string;
  os: string;
}

export function installInfo(): InstallInfo | undefined {
  const f = join(APP_DIR, ".aic-install.json");
  if (!existsSync(f)) return undefined;
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * aic update / aic uninstall: chạy lại đúng script cài đặt (tải mới từ GitHub) với cùng thư mục cài.
 * Bản chạy từ mã nguồn tự clone thì không tự cập nhật, chỉ hướng dẫn.
 */
export function runInstaller(opts: { uninstall?: boolean; purge?: boolean } = {}): number {
  const info = installInfo();
  if (!info) {
    console.log(
      `Bản này chạy từ mã nguồn (${APP_DIR}), không cài bằng install.sh/install.ps1.\n` +
        `Cập nhật: cd "${APP_DIR}" && git pull && npm install && npm run build\n` +
        (isWin
          ? "Hoặc cài bản quản lý tự động: irm https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.ps1 | iex"
          : "Hoặc cài bản quản lý tự động: curl -fsSL https://raw.githubusercontent.com/neihc1405/ai-ide-centralize/main/install.sh | bash"),
    );
    return 1;
  }
  const env = {
    ...process.env,
    AIC_REPO: info.repo,
    AIC_BRANCH: info.branch,
    AIC_INSTALL_DIR: info.appDir,
    AIC_BIN_DIR: info.binDir,
  };
  const script = `install.${isWin ? "ps1" : "sh"}`;
  // Cài bằng git (kể cả repo riêng tư): chạy bản sao của script có sẵn trong thư mục cài
  // (script tự git fetch bằng đăng nhập GitHub của bạn). Không có git: tải script từ GitHub.
  const local = join(info.appDir, script);
  let localCopy: string | undefined;
  if (!process.env.AIC_INSTALL_URL && existsSync(join(info.appDir, ".git")) && existsSync(local)) {
    localCopy = join(mkdtempSync(join(tmpdir(), "aic-")), script); // chép ra ngoài: script sẽ ghi đè/xoá thư mục cài
    copyFileSync(local, localCopy);
  }
  const url = process.env.AIC_INSTALL_URL ?? `${RAW}/${info.branch}/${script}`;
  let r;
  if (isWin) {
    const flags = [opts.uninstall ? "-Uninstall" : "", opts.purge ? "-Purge" : ""].filter(Boolean);
    const args = localCopy
      ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", localCopy, ...flags]
      : ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `& ([scriptblock]::Create((Invoke-RestMethod '${url}'))) ${flags.join(" ")}`];
    r = spawnSync("powershell.exe", args, { stdio: "inherit", env });
  } else {
    const flags = [opts.uninstall ? "--uninstall" : "", opts.purge ? "--purge" : ""].filter(Boolean);
    r = localCopy
      ? spawnSync("bash", [localCopy, ...flags], { stdio: "inherit", env })
      : spawnSync("bash", ["-c", 'curl -fsSL "$0" | bash -s -- "$@"', url, ...flags], { stdio: "inherit", env });
  }
  if (r.error) {
    console.error(`Không chạy được trình cài đặt: ${r.error.message}`);
    return 1;
  }
  return r.status ?? 1;
}

const newer = (a: string, b: string) => {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
};

const CHECK_FILE = () => join(CONFIG_DIR, "update-check.json");

/**
 * Báo có bản mới (giống Claude Code): đọc kết quả lần kiểm tra trước,
 * rồi kiểm tra lại ngầm tối đa 1 lần/ngày. Tắt bằng AIC_NO_UPDATE_CHECK=1.
 *  - cài bằng git: so commit trên GitHub (git ls-remote, dùng đăng nhập sẵn có, không hỏi mật khẩu) với commit đang chạy
 *  - cài từ bản nén: so version trong package.json trên GitHub (chỉ được với repo công khai)
 */
export function updateNotice(current: string): string | undefined {
  const info = installInfo();
  if (!info || process.env.AIC_NO_UPDATE_CHECK) return undefined;
  let cache: { at: number; latest?: string; remoteSha?: string } = { at: 0 };
  try {
    cache = JSON.parse(readFileSync(CHECK_FILE(), "utf8"));
  } catch {
    /* chưa kiểm tra lần nào */
  }
  const save = (v: object) => {
    try {
      mkdirSync(CONFIG_DIR, { recursive: true });
      writeFileSync(CHECK_FILE(), JSON.stringify({ at: Date.now(), ...v }));
    } catch {
      /* bỏ qua */
    }
  };
  const stale = Date.now() - cache.at > 24 * 3600 * 1000;
  const git = existsSync(join(APP_DIR, ".git"));

  if (git) {
    const head = spawnSync("git", ["-C", APP_DIR, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
    if (stale) {
      const child = spawn("git", ["-C", APP_DIR, "ls-remote", "origin", `refs/heads/${info.branch}`], {
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "" },
      });
      let outS = "";
      child.stdout.setEncoding("utf8").on("data", (d) => (outS += d));
      const timer = setTimeout(() => child.kill(), 5000);
      timer.unref();
      child.on("close", (code) => {
        clearTimeout(timer);
        const sha = outS.trim().split(/\s+/)[0];
        if (code === 0 && sha) save({ remoteSha: sha });
      });
      child.unref();
    }
    return cache.remoteSha && head && cache.remoteSha !== head ? `commit ${cache.remoteSha.slice(0, 7)}` : undefined;
  }

  if (stale) {
    fetch(`${RAW}/${info.branch}/package.json`, { signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((pkg: any) => save({ latest: String(pkg.version ?? "") }))
      .catch(() => {});
  }
  return cache.latest && newer(cache.latest, current) ? cache.latest : undefined;
}
