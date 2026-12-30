/** 客户端自动连接：从 GitHub 上的地址索引（服务端地址.json）读取房主当前地址。
 *  房主 server/tunnel.py 每次隧道建立/断开都会更新该索引（含 wss 异地地址 + lan 同局域网地址）。
 *  优先走 GitHub API（不走 CDN 缓存，隧道重启换地址能立刻拿到），失败再退 raw 地址。
 *  候选顺序：索引里的 wss → lan → 上次成功地址 → 本机 127.0.0.1；失败会自动切换并定期重新拉取。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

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

const 仓库 = "RenwickQiu/relay-kit";
const 文件名 = encodeURIComponent("服务端地址.json");
const 主索引 = `https://api.github.com/repos/${仓库}/contents/${文件名}?ref=main`;
const 备索引 = `https://raw.githubusercontent.com/${仓库}/main/${文件名}`;

export function 是自动地址(server) {
  return !server || String(server).trim().toLowerCase() === "auto";
}

async function 拉取索引(根目录) {
  const 覆盖 = process.env.UXL_ADDRESS_URL;
  const t = Date.now();
  const 令牌 = 读取令牌(根目录);
  const 请求头 = { "User-Agent": "relay-client", ...(令牌 ? { Authorization: `Bearer ${令牌}` } : {}) };
  if (覆盖) {
    const r = await fetch(`${覆盖}${覆盖.includes("?") ? "&" : "?"}t=${t}`, { signal: AbortSignal.timeout(4500), cache: "no-store", headers: 请求头 });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  }
  try {
    const r = await fetch(`${主索引}&t=${t}`, {
      signal: AbortSignal.timeout(4500), cache: "no-store",
      headers: { "Accept": "application/vnd.github.raw+json", ...请求头 },
    });
    if (r.ok) return await r.json();
  } catch {}
  const r = await fetch(`${备索引}?t=${t}`, { signal: AbortSignal.timeout(4500), cache: "no-store", headers: 请求头 });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return await r.json();
}

export async function 解析自动地址(根目录) {
  const 缓存文件 = path.join(根目录, "runtime", "上次服务端地址.json");
  const 候选 = [];
  let 来源 = "本机默认";
  try {
    const d = await 拉取索引(根目录);
    if (d && d.wss && d["在线"] !== false) {
      候选.push(String(d.wss).trim());
      if (d.lan) 候选.push(String(d.lan).trim());
      来源 = "GitHub 地址索引";
    }
  } catch {}
  try {
    const d = JSON.parse(fs.readFileSync(缓存文件, "utf8"));
    if (d && d.server) {
      候选.push(String(d.server));
      if (来源 === "本机默认") 来源 = "上次成功地址";
    }
  } catch {}
  候选.push("ws://127.0.0.1:8766");
  const 去重 = [...new Set(候选.filter(Boolean))];
  return { urls: 去重, 来源 };
}

export function 保存上次地址(根目录, url) {
  try {
    fs.mkdirSync(path.join(根目录, "runtime"), { recursive: true });
    fs.writeFileSync(path.join(根目录, "runtime", "上次服务端地址.json"),
      JSON.stringify({ server: url, 时间: new Date().toISOString() }, null, 2), "utf8");
  } catch {}
}
