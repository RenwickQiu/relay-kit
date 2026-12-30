/** 挑选并启动带调试端口的游戏浏览器（Edge / Chrome / Brave / Vivaldi / 360 / QQ 等 Chromium 系都能用）。
 *  顺序：UXL_BROWSER 指定 → 系统默认浏览器 → 正在运行的浏览器 → 已安装的浏览器。
 *  Firefox / Safari 没有 CDP 调试接口，不参与启动，只在提示里说明。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const 游戏地址 = "https://game.uniexlab.com";

const 浏览器名 = {
  edge: "Microsoft Edge",
  chrome: "Google Chrome",
  chromium: "Chromium",
  brave: "Brave",
  vivaldi: "Vivaldi",
  opera: "Opera",
  "360": "360 浏览器",
  qq: "QQ 浏览器",
  sogou: "搜狗浏览器",
};

function 归类(exe) {
  const n = path.basename(String(exe || "")).toLowerCase();
  if (!n) return null;
  if (/webview|crashpad|proxy|sandbox|helper/.test(n)) return null;
  if (/msedge|microsoft edge/.test(n)) return "edge";
  if (/firefox/.test(n)) return "firefox";
  if (/safari/.test(n)) return "safari";
  if (/chromium/.test(n)) return "chromium";
  if (/brave/.test(n)) return "brave";
  if (/vivaldi/.test(n)) return "vivaldi";
  if (/opera/.test(n)) return "opera";
  if (/qqbrowser/.test(n)) return "qq";
  if (/sogou/.test(n)) return "sogou";
  if (/^360/.test(n) || /360se|360chrome/.test(n)) return "360";
  if (/chrome/.test(n)) return "chrome";
  return null;
}

function 去重(列表) {
  const 见过 = new Set();
  const out = [];
  for (const x of 列表) {
    if (!x || !x.key || 见过.has(x.key)) continue;
    见过.add(x.key);
    out.push(x);
  }
  return out;
}

function 跑(命令, 参数, 超时 = 4000) {
  try {
    return execFileSync(命令, 参数, { encoding: "utf8", timeout: 超时, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  } catch (e) {
    return String(e?.stdout || "");
  }
}

function windows候选() {
  const 默认 = (() => {
    const 输出 = 跑("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice", "/v", "ProgId"]);
    const m = /ProgId\s+REG_SZ\s+(\S+)/i.exec(输出);
    if (!m) return null;
    const cmd = 跑("reg", ["query", `HKCR\\${m[1].trim()}\\shell\\open\\command`, "/ve"]);
    const e = /([A-Za-z]:\\[^"]+?\.exe)/i.exec(cmd);
    return e ? e[1] : null;
  })();
  const 目录 = [process.env.LOCALAPPDATA, process.env["ProgramFiles(x86)"], process.env.ProgramFiles,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")].filter(Boolean);
  const 相对 = [
    "Google/Chrome/Application/chrome.exe",
    "Chromium/Application/chrome.exe",
    "BraveSoftware/Brave-Browser/Application/brave.exe",
    "Microsoft/Edge/Application/msedge.exe",
    "Vivaldi/Application/vivaldi.exe",
    "Opera/opera.exe",
    "360/360se6/Application/360se.exe",
    "360se6/Application/360se.exe",
    "Tencent/QQBrowser/QQBrowser.exe",
    "SogouExplorer/SogouExplorer.exe",
  ];
  const 已安装 = [];
  for (const d of 目录) for (const p of 相对) {
    const f = path.join(d, p);
    if (fs.existsSync(f)) 已安装.push(f);
  }
  const 进程 = [];
  for (const line of 跑("tasklist", ["/FO", "CSV", "/NH"], 5000).split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line);
    if (m && !进程.includes(m[1])) 进程.push(m[1]);
  }
  const 运行中 = [];
  for (const 名字 of 进程) {
    const 已知 = 已安装.find((p) => path.basename(p).toLowerCase() === 名字.toLowerCase());
    if (已知) { 运行中.push(已知); continue; }
    const 输出 = 跑("reg", ["query", `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${名字}`, "/ve"]);
    const m = /REG_SZ\s+(.+)$/m.exec(输出);
    const p = m && m[1].trim().replace(/^"|"$/g, "");
    if (p && fs.existsSync(p)) 运行中.push(p);
  }
  return { 默认, 运行中, 已安装 };
}

function mac默认() {
  const plist = path.join(os.homedir(), "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist");
  try {
    const j = JSON.parse(跑("plutil", ["-convert", "json", "-o", "-", plist], 5000));
    const h = (j.LSHandlers || []).find((x) => x && x.LSHandlerURLScheme === "http");
    const id = String(h?.LSHandlerRoleAll || h?.LSHandlerRoleViewer || "");
    const 表 = {
      "com.google.chrome": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "com.microsoft.edgemac": "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "org.chromium.Chromium": "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "com.brave.Browser": "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "com.vivaldi.Vivaldi": "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
      "com.operasoftware.Opera": "/Applications/Opera.app/Contents/MacOS/Opera",
    };
    if (表[id]) return 表[id];
    if (/firefox/.test(id)) return "firefox";
    if (/safari/.test(id)) return "safari";
  } catch {}
  return null;
}

function mac候选() {
  const 应用 = [
    ["chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    ["chromium", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
    ["edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    ["brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
    ["vivaldi", "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
    ["opera", "/Applications/Opera.app/Contents/MacOS/Opera"],
  ];
  const 运行中 = [];
  for (const line of 跑("ps", ["-axo", "comm="], 5000).split(/\r?\n/)) {
    const f = line.trim();
    if (f && !f.endsWith(".app")) 运行中.push(f);
  }
  const 已安装 = 应用.map(([, p]) => p).filter((p) => fs.existsSync(p));
  return { 默认: mac默认(), 运行中, 已安装 };
}

function linux默认() {
  const id = 跑("xdg-mime", ["query", "default", "x-scheme-handler/http"]).trim();
  if (!id) return null;
  const 目录 = [path.join(os.homedir(), ".local/share/applications"), "/usr/share/applications", "/var/lib/flatpak/exports/share/applications"];
  for (const d of 目录) {
    const f = path.join(d, id);
    if (!fs.existsSync(f)) continue;
    const m = /^Exec=(.+)$/m.exec(fs.readFileSync(f, "utf8"));
    if (!m) continue;
    const 首 = m[1].trim().replace(/^["']|["']$/g, "").split(/\s+/)[0];
    return 首.includes("/") ? 首 : 跑("which", [首]).trim() || 首;
  }
  return null;
}

function linux候选() {
  const 已安装 = [];
  for (const c of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "brave-browser", "vivaldi-stable", "opera"]) {
    const p = 跑("which", [c]).trim();
    if (p && fs.existsSync(p)) 已安装.push(p);
  }
  return { 默认: linux默认(), 运行中: [], 已安装 };
}

function 转候选(列表, 来源) {
  const out = [];
  for (const x of 列表) {
    const exe = typeof x === "string" ? x : x?.exe;
    if (!exe) continue;
    const key = 归类(exe);
    if (!key || !浏览器名[key]) continue;
    if (exe.includes("/") || exe.includes("\\")) {
      if (!fs.existsSync(exe)) continue;
    }
    out.push({ key, 名称: 浏览器名[key], exe, 来源 });
  }
  return out;
}

export function 选择浏览器() {
  const 指定 = String(process.env.UXL_BROWSER || "").trim();
  if (指定) {
    const 先 = 转候选([指定], "环境变量 UXL_BROWSER")[0];
    if (先) return 先;
  }
  const 平台 = process.platform;
  const 集 = 平台 === "win32" ? windows候选() : 平台 === "darwin" ? mac候选() : linux候选();
  const 候选 = 去重([
    ...转候选([集.默认].filter(Boolean), "系统默认浏览器"),
    ...转候选(集.运行中, "正在运行的浏览器"),
    ...转候选(集.已安装, "已安装的浏览器"),
  ]);
  if (候选.length) return 候选[0];
  return { ok: false, 原因: "未找到可调试的浏览器：请安装 Google Chrome / Microsoft Edge / Brave 等 Chromium 系浏览器（Firefox / Safari 不支持调试接管）" };
}

export function 启动游戏浏览器({ url = 游戏地址, port = Number(process.env.UXL_CDP_PORT || 9222) } = {}) {
  const 选 = 选择浏览器();
  if (选.ok === false) return { ok: false, 原因: 选.原因 };
  const profile = path.join(os.homedir(), 选.key === "chrome" ? ".relay-cdp-profile" : `.relay-cdp-profile-${选.key}`);
  try { fs.mkdirSync(profile, { recursive: true }); } catch {}
  const 参数 = [`--remote-debugging-port=${port}`, "--remote-allow-origins=*", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", url];
  const 子 = spawn(选.exe, 参数, { detached: true, stdio: "ignore" });
  子.unref();
  return { ok: true, key: 选.key, 名称: 选.名称, exe: 选.exe, 来源: 选.来源, profile, port };
}

const 直接运行 = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (直接运行) {
  const r = 启动游戏浏览器();
  if (r.ok) {
    console.log(`[启动浏览器] ${r.名称}（来源：${r.来源}）`);
    console.log(`[说明] 独立配置目录 ${r.profile}，在打开的窗口登录游戏页后保持窗口打开`);
  } else {
    console.log(`[失败] ${r.原因}`);
    process.exitCode = 1;
  }
}
