/** 客户端自动更新：优先 git pull --ff-only；无 git 时按 version.json 清单从 GitHub 下载。
 *  不覆盖 client/config.json（保留队友自己的服务端地址/口令/端口）。
 *  环境变量：UXL_NO_UPDATE=1 关闭；UXL_NO_GIT_UPDATE=1 跳过 git 只用下载；UXL_UPDATE_BASE 覆盖下载源（测试用）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const 仓库 = "RenwickQiu/relay-kit";
const 分支 = "main";
const 超时毫秒 = 6000;

function 时间() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function 写更新日志(根目录, 文本) {
  try {
    const dir = path.join(根目录, "日志");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "更新.log"), `[${时间()}] ${文本}\n`, "utf8");
  } catch {}
}
function 读本地版本(根目录) {
  try { return JSON.parse(fs.readFileSync(path.join(根目录, "client", "version.json"), "utf8")); }
  catch { return { version: "0" }; }
}
function 比较版本(a, b) {
  const pa = String(a || "0").split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "0").split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
function 运行(cmd, args, 超时 = 15000) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 超时, windowsHide: true });
  return { ok: r.status === 0, out: String(r.stdout || "").trim(), err: String(r.stderr || r.error?.message || "").trim() };
}
function 编码路径(相对路径) {
  return 相对路径.split("/").map(encodeURIComponent).join("/");
}
function 读取令牌(根目录) {
  if (process.env.UXL_GH_TOKEN) return process.env.UXL_GH_TOKEN.trim();
  try {
    const t = fs.readFileSync(path.join(根目录, "runtime", "gh_token.txt"), "utf8").trim();
    if (t) return t;
  } catch {}
  try {
    const r = spawnSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 3000, windowsHide: true });
    if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim();
  } catch {}
  return "";
}

/** 优先走 GitHub API（不经过 CDN 缓存，刚推送的新版立即可见）；失败或测试模式再退 raw 地址。 */
async function 拉取文件(根目录, 相对路径) {
  const 令牌 = 读取令牌(根目录);
  const 请求头 = { "User-Agent": "relay-client", ...(令牌 ? { Authorization: `Bearer ${令牌}` } : {}) };
  if (!process.env.UXL_UPDATE_BASE) {
    try {
      const api = `https://api.github.com/repos/${仓库}/contents/${编码路径(相对路径)}?ref=${分支}&t=${Date.now()}`;
      const r = await fetch(api, {
        signal: AbortSignal.timeout(8000), cache: "no-store",
        headers: { "Accept": "application/vnd.github.raw+json", ...请求头 },
      });
      if (r.ok) return await r.text();
    } catch {}
  }
  const 源 = process.env.UXL_UPDATE_BASE || `https://raw.githubusercontent.com/${仓库}/${分支}/`;
  const res = await fetch(`${源}${编码路径(相对路径)}`, { signal: AbortSignal.timeout(超时毫秒), cache: "no-store", headers: 请求头 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

/** 返回 {已更新, 方式, 旧, 新, 原因} */
export async function 检查更新({ 根目录, 跳过 = false }) {
  if (process.env.UXL_NO_UPDATE === "1") return { 已更新: false, 原因: "已关闭自动更新" };
  if (跳过) return { 已更新: false, 原因: "刚更新完跳过启动检查" };
  const 本地 = 读本地版本(根目录);

  // 1) git 路线：已 clone 的队友直接 fast-forward（只在自己落后远端时更新）
  if (fs.existsSync(path.join(根目录, ".git")) && process.env.UXL_NO_GIT_UPDATE !== "1") {
    const 旧 = 运行("git", ["-C", 根目录, "rev-parse", "HEAD"]);
    const 拉 = 运行("git", ["-C", 根目录, "fetch", "--quiet", "origin", 分支], 12000);
    if (旧.ok && 拉.ok) {
      const 落后 = 运行("git", ["-C", 根目录, "rev-list", "--count", `HEAD..origin/${分支}`]);
      const 落后数 = 落后.ok ? parseInt(落后.out, 10) || 0 : 0;
      if (落后数 > 0) {
        const 新 = 运行("git", ["-C", 根目录, "rev-parse", `origin/${分支}`]);
        运行("git", ["-C", 根目录, "checkout", "--", "服务端地址.json"], 6000);
        const 合 = 运行("git", ["-C", 根目录, "merge", "--ff-only", `origin/${分支}`], 15000);
        const 合后 = 运行("git", ["-C", 根目录, "rev-parse", "HEAD"]);
        if (合.ok && 新.ok && 合后.ok && 合后.out === 新.out) {
          写更新日志(根目录, `git 自动更新成功：${旧.out.slice(0, 8)} → ${新.out.slice(0, 8)}（落后 ${落后数} 个提交）`);
          return { 已更新: true, 方式: "git", 旧: 旧.out.slice(0, 8), 新: 新.out.slice(0, 8) };
        }
        写更新日志(根目录, `git 自动更新失败（${合.err.slice(0, 120)}），改用下载方式`);
      } else {
        return { 已更新: false, 方式: "git", 原因: "已是最新" };
      }
    } else {
      写更新日志(根目录, `git 检查失败（${(拉.err || 旧.err).slice(0, 120)}），改用下载方式`);
    }
  }

  // 2) 下载路线：没有 git 或 git 失败时，按 version.json 清单下载客户端文件
  try {
    const 远端 = JSON.parse(await 拉取文件(根目录, "client/version.json"));
    if (比较版本(远端.version, 本地.version) <= 0) {
      return { 已更新: false, 方式: "下载", 原因: "已是最新" };
    }
    const 文件列表 = Array.isArray(远端.files) ? 远端.files.filter((f) => /^client\/[\w.\-\u4e00-\u9fff]+$/.test(f)) : [];
    if (!文件列表.length) throw new Error("version.json 缺少 files 清单");
    for (const f of 文件列表) {
      if (f === "client/version.json") continue;
      const 文本 = await 拉取文件(根目录, f);
      const 目标 = path.join(根目录, f);
      fs.mkdirSync(path.dirname(目标), { recursive: true });
      const 临时 = 目标 + ".tmp";
      fs.writeFileSync(临时, 文本, "utf8");
      fs.renameSync(临时, 目标);
    }
    fs.writeFileSync(path.join(根目录, "client", "version.json"), JSON.stringify(远端, null, 2), "utf8");
    写更新日志(根目录, `下载自动更新成功：${本地.version} → ${远端.version}（${文件列表.length} 个文件）`);
    return { 已更新: true, 方式: "下载", 旧: 本地.version, 新: 远端.version };
  } catch (e) {
    const 原因 = "检查更新失败：" + String(e?.message || e).slice(0, 120);
    写更新日志(根目录, 原因);
    return { 已更新: false, 原因 };
  }
}

/** 用当前代码和参数重新启动自己（继承 stdio 与环境变量），旧进程等待新进程结束后退出。 */
export function 重启自己(根目录) {
  const 入口 = path.join(根目录, "client", "client.mjs");
  const r = spawnSync(process.execPath, [入口, ...process.argv.slice(2)], {
    stdio: "inherit", env: { ...process.env, UXL_JUST_UPDATED: "1" },
  });
  process.exit(r.status ?? 0);
}
