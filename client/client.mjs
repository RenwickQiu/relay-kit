/** 联机版客户端（全中文日志、链路指标、浏览器实操）：零 npm 依赖，Node 22。
 *  只支持实盘执行（live）；模拟模式（mock）已取消，config/identity 里的 mode 不再生效。
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LiveBridge } from "./live_bridge.mjs";
import { CdpBridge } from "./cdp_bridge.mjs";
import { 中文日志, 日志目录, 中文时间, 写简洁日志 } from "./logutil.mjs";
import { 检查更新, 重启自己 } from "./updater.mjs";
import { 是自动地址, 解析自动地址, 保存上次地址 } from "./connect_addr.mjs";
import { 启动游戏浏览器 as 拉起游戏浏览器 } from "./browser_launcher.mjs";

const 根目录 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const 运行目录 = process.env.UXL_RUNTIME_DIR || path.join(根目录, "runtime");
fs.mkdirSync(运行目录, { recursive: true });

function 读参数() {
  const out = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
const argv = 读参数();
const envCfg = {};
if (process.env.CLIENT_ID) envCfg.clientId = process.env.CLIENT_ID;
if (process.env.DISPLAY_NAME) envCfg.displayName = process.env.DISPLAY_NAME;
if (process.env.UXL_SERVER) envCfg.server = process.env.UXL_SERVER;
if (process.env.UXL_MODE) envCfg.mode = process.env.UXL_MODE;
if (process.env.UXL_TOKEN) envCfg.token = process.env.UXL_TOKEN;
if (process.env.UI_PORT) envCfg.uiPort = process.env.UI_PORT;
if (process.env.UXL_BRIDGE) envCfg.bridge = process.env.UXL_BRIDGE;
const 身份文件 = path.join(运行目录, "identity.json");
let 已存身份 = {};
for (const p of [身份文件, path.join(运行目录, "身份.json")]) {
  try { 已存身份 = JSON.parse(fs.readFileSync(p, "utf8")) || {}; if (Object.keys(已存身份).length) break; } catch {}
}
const cfg = Object.assign(
  JSON.parse(fs.readFileSync(path.join(根目录, "client", "config.json"), "utf8")),
  已存身份, envCfg, argv
);
const CLIENT_ID = String(cfg.clientId || `c_${crypto.randomBytes(3).toString("hex")}`);
const 名称文件 = path.join(运行目录, `名称_${CLIENT_ID}.json`);
let 保存的名字 = "";
try { 保存的名字 = JSON.parse(fs.readFileSync(名称文件, "utf8")).displayName || ""; } catch {}
let DISPLAY_NAME = String(cfg.displayName || 保存的名字 || CLIENT_ID);
const MODE = "live";
const BRIDGE_TYPE = String(cfg.bridge || "cdp");
const 版本 = "2.3.12";
const POLL_MS = Number(cfg.pollMs || 3000);
const UI_PORT = Number(cfg.uiPort || 8780);
const 守卫 = { minCash: 1050000, criticalCash: 700000 };
const 自动连接 = 是自动地址(cfg.server);
let 当前地址 = 自动连接 ? "" : String(cfg.server);
let 候选地址 = [];
let 候选序号 = 0;
async function 刷新自动候选() {
  const r = await 解析自动地址(根目录);
  候选地址 = r.urls && r.urls.length ? r.urls : ["ws://127.0.0.1:8766"];
  return r;
}
function 保存身份() {
  try {
    fs.writeFileSync(身份文件, JSON.stringify({
      clientId: CLIENT_ID, displayName: DISPLAY_NAME, mode: MODE, uiPort: UI_PORT,
      server: 自动连接 ? "auto" : 当前地址, bridge: BRIDGE_TYPE,
    }, null, 2), "utf8");
  } catch {}
}

// 启动前自动检查更新：有新版则更新并自动重启（离线/无更新时正常启动）
const 启动更新 = await 检查更新({ 根目录, 跳过: process.env.UXL_JUST_UPDATED === "1" });
if (启动更新.已更新) {
  console.log(`[自动更新] ${启动更新.旧} → ${启动更新.新}（${启动更新.方式}），正在重启客户端…`);
  重启自己(根目录);
}

const log = new 中文日志("客户端", CLIENT_ID);
// 自动连接：从 GitHub 地址索引读取房主当前隧道地址（失败回退上次成功地址/本机）
if (自动连接) {
  const r = await 刷新自动候选();
  当前地址 = 候选地址[0];
  console.log(`[自动连接] 从「${r.来源}」获取候选地址：${候选地址.join(" → ")}`);
  log.信息("自动解析服务端地址", `来源：${r.来源}，候选：${候选地址.join(" → ")}`, { "备注": r.来源 });
}
保存身份();
const local = {
  connected: false, frozen: true,
  handshakeState: "未连接", handshakeMs: null,
  rttMs: null, jitterMs: null, rttList: [], lossRate: 0,
  reconnectCount: 0, heartbeatLost: 0, probeTimeout: 0, cmdTimeout: 0,
  probeTotal: 0, probeAck: 0, hbCount: 0, cmdTotal: 0,
  browserState: "正在检查浏览器游戏页…",
  server: 当前地址, autoConnect: 自动连接, clientId: CLIENT_ID, displayName: DISPLAY_NAME,
  mode: MODE, version: 版本,
  hasLease: false, leaseEpoch: 0, busyCmdId: null, candidates: [], replaced: false,
  lastError: null, notice: "点「一键全链路自检」验证心跳与游戏实操；托管由服务端自动下发到本岗",
  recentLogs: [],
};
let view = {};
let ws = null;
function 创建桥() {
  if (BRIDGE_TYPE === "ego") return typeof claimTaskSpace === "function" ? new LiveBridge() : new CdpBridge(cfg.cdpPort);
  return new CdpBridge(cfg.cdpPort);
}
let bridge = 创建桥();
const 幂等文件 = path.join(运行目录, `已执行_${CLIENT_ID}.json`);
let 浏览器已拉起 = false;
let 浏览器拉起次数 = 0;
function 启动游戏浏览器() {
  if (浏览器已拉起) return false;
  浏览器已拉起 = true;
  浏览器拉起次数 += 1;
  try {
    const r = 拉起游戏浏览器();
    if (!r.ok) {
      记("告警", "自动打开游戏浏览器失败", r.原因);
      local.browserState = r.原因;
      return false;
    }
    记("信息", "自动打开游戏浏览器", `已拉起 ${r.名称}（来源：${r.来源}），首次若要求登录请登录一次并保持窗口打开`,
      { "浏览器": r.名称, "配置目录": r.profile });
    local.browserState = `已自动打开 ${r.名称}，等待进入游戏页…`;
    return true;
  } catch (e) {
    记("告警", "自动打开游戏浏览器失败", String(e?.message || e).slice(0, 180));
    return false;
  }
}
let 已执行 = {};
try { 已执行 = JSON.parse(fs.readFileSync(幂等文件, "utf8")); } catch {}
let 探测序号 = 0;
const 探测在途 = new Map();
let 心跳序号 = 0;
let 连接开始时间 = 0;
let 已记录浏览器就绪 = false;

function 保存幂等() {
  try { fs.writeFileSync(幂等文件, JSON.stringify(已执行, null, 2), "utf8"); } catch {}
}
function 应用改名(新名字, 通知服务端) {
  新名字 = String(新名字 || "").trim().slice(0, 30);
  if (!新名字) return false;
  const 旧名字 = DISPLAY_NAME;
  DISPLAY_NAME = 新名字;
  local.displayName = 新名字;
  保存身份();
  try { fs.writeFileSync(名称文件, JSON.stringify({ displayName: 新名字 }, null, 2), "utf8"); } catch {}
  if (通知服务端) send({ type: "rename", clientId: CLIENT_ID, displayName: 新名字 });
  if (旧名字 !== 新名字) 记("信息", "修改名字", `${旧名字} → ${新名字}`, { "备注": 新名字 });
  console.log(`[名字已改为] ${新名字}（已保存，其他人已同步看到）`);
  return true;
}
function 指纹(o) {
  try { return crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 16); }
  catch { return crypto.createHash("sha256").update(String(o)).digest("hex").slice(0, 16); }
}
function 压缩状态(s) {
  return {
    stateGzip: zlib.gzipSync(Buffer.from(JSON.stringify(s), "utf8")).toString("base64"),
    stateHash: 指纹(s),
  };
}
function send(msg) {
  if (ws && ws.readyState === 1) { ws.send(JSON.stringify(msg)); return true; }
  return false;
}
function 记(level, event, desc, fields) {
  const rec = log.记录(level, event, desc, { "代号": CLIENT_ID, ...(fields || {}) });
  if (["告警", "错误", "审计", "握手成功", "握手失败", "自动重连",
    "链路汇总", "租约变更", "浏览器实操就绪", "浏览器实操失败", "指令执行完成"].includes(event)) {
    local.recentLogs.unshift({ "时间": rec["时间"], "级别": level, "事件": event, "说明": desc });
    local.recentLogs = local.recentLogs.slice(0, 30);
  }
}
function 刷新丢包率() {
  const srv = view.serverLink || {};
  local.heartbeatLost = srv.heartbeatLost || 0;
  local.cmdTimeout = srv.cmdTimeout || 0;
  const total = Math.max(1, local.hbCount + local.probeTotal + local.cmdTotal);
  local.lossRate = Math.round(1000 * (local.heartbeatLost + local.probeTimeout + local.cmdTimeout) / total) / 10;
  return local.lossRate;
}

function 规范化状态(raw, sessionId) {
  const st = raw.state || raw;
  const sid = sessionId || raw.sessionId || null;
  const tid = st.playerSessions?.[sid]?.teamId;
  const T = tid ? st.teams?.[tid] : null;
  const kpis = {};
  let score = 0;
  for (const [k, v] of Object.entries(T?.kpi || {})) {
    if ((v?.weight || 0) > 0) { kpis[k] = Math.round((v.score || 0) * 100) / 100; score += v.score || 0; }
  }
  const c = T?.metrics?.current || {};
  const arr = (o) => (o ? Object.values(o) : []);
  const rentals = [...arr(T?.warehouse?.activeRentals), ...arr(T?.retail?.activeRentals)];
  const totalSpace = rentals.reduce((a, r) => a + (r.space || 0), 0);
  const occSpace = rentals.reduce((a, r) => a + (r.spaceOccupied || 0), 0);
  return {
    day: st.day || 1, score: Math.round(score * 100) / 100, kpis, sessionId: sid, state: st,
    metrics: {
      cash: Math.round(c.cashInBank || 0),
      warehousePct: totalSpace ? Math.round(occSpace / totalSpace * 1000) / 10 : 0,
      delinquent: T?.delinquentOccurrences || 0,
      late: T?.lateB2BShipmentCount || 0,
      bankrupt: !!T?.bankruptOnDay,
    },
  };
}

function 本地风控(metrics, intent) {
  const 原因 = [];
  if (metrics.cash !== undefined && metrics.cash < 守卫.criticalCash) 原因.push(`现金低于红线 ${metrics.cash}`);
  if (metrics.delinquent) 原因.push(`逾期 ${metrics.delinquent} 次`);
  if (metrics.late) 原因.push(`延迟交付 ${metrics.late} 次`);
  if (metrics.bankrupt) 原因.push("已破产");
  const 危险放行 = ["pickup", "allocate", "allocate_pickup", "allocate_b2b_shipping", "store_transfer", "set_prices", "pricing", "wait", "procure", "loan"];
  if (原因.length && intent && !危险放行.includes(intent.type)) {
    return { rejected: true, reason: "本地风控熔断：" + 原因.join("；") };
  }
  return { rejected: false, reasons: 原因 };
}

async function 上报状态() {
  if (!local.connected) return;
  try {
    const n = 规范化状态(await bridge.readGame(), null);
    if (MODE === "live" && n.state?.teams) {
      local.browserState = `已接管浏览器游戏页 · 第 ${n.day} 天`;
      local.lastError = null;
      if (!已记录浏览器就绪) {
        已记录浏览器就绪 = true;
        记("信息", "浏览器实操就绪", "已通过浏览器调试接口接管游戏页，可执行真实游戏指令",
          { "天数": n.day, "浏览器状态": local.browserState, "备注": BRIDGE_TYPE });
      }
    }
    const enc = 压缩状态(n.state);
    send({ type: "state", clientId: CLIENT_ID, leaseEpoch: local.leaseEpoch,
      day: n.day, score: n.score, kpis: n.kpis, metrics: n.metrics,
      sessionId: n.sessionId, mode: MODE, ...enc });
  } catch (e) {
    const raw = String(e?.message || e);
    if (MODE === "live" && !浏览器已拉起 && /连不上浏览器调试端口/.test(raw) && process.env.UXL_NO_BROWSER !== "1") {
      启动游戏浏览器();
      local.lastError = "已自动打开游戏浏览器：若页面要求登录，请在游戏窗口登录一次，之后保持窗口打开即可";
      local.notice = local.lastError;
      return;
    }
    const msg = `未接管游戏页：${raw}`;
    local.browserState = msg.slice(0, 120);
    local.lastError = `游戏页未就绪：${msg.slice(0, 90)}（请在自动拉起的浏览器登录游戏页并保持窗口打开）`;
    local.notice = local.lastError;
    记("告警", "浏览器实操失败", msg, { "浏览器状态": local.browserState, "错误": raw.slice(0, 220) });
  }
}

async function 执行指令(msg) {
  const { cmdId, leaseEpoch, intent, note, seq } = msg;
  local.notice = note || "执行指令中";
  记("信息", "收到指令", note || intent?.type, { "指令编号": cmdId, "租约批次": leaseEpoch, "天数": view.day });
  写简洁日志("确认", `✓ [收到] #${seq} ${note} · 来自服务端`);
  if (Number(leaseEpoch) < Number(local.leaseEpoch || 0)) {
    send({ type: "ack", clientId: CLIENT_ID, cmdId, leaseEpoch, accepted: false, reason: "租约已过期" });
    记("警告", "拒绝过期指令", "租约批次不匹配，拒绝执行", { "指令编号": cmdId, "租约批次": leaseEpoch });
    return;
  }
  if (leaseEpoch !== undefined) local.leaseEpoch = leaseEpoch;
  const 缓存 = 已执行[cmdId];
  if (缓存) {
    send({ type: "ack", clientId: CLIENT_ID, cmdId, leaseEpoch, accepted: true, reason: "重复指令已缓存" });
    send({ type: "result", clientId: CLIENT_ID, cmdId, leaseEpoch, ...缓存, duplicate: true });
    记("警告", "重复指令已拦截", "直接返回上次执行结果，未重复操作", { "指令编号": cmdId });
    return;
  }
  let norm;
  try { norm = 规范化状态(await bridge.readGame(), null); } catch (e) {
    send({ type: "ack", clientId: CLIENT_ID, cmdId, leaseEpoch, accepted: false, reason: "游戏页不可用" });
    记("错误", "拒绝指令", "读取游戏状态失败", { "指令编号": cmdId, "错误": String(e?.message || e).slice(0, 180) });
    return;
  }
  const g = 本地风控(norm.metrics, intent);
  if (g.rejected) {
    send({ type: "ack", clientId: CLIENT_ID, cmdId, leaseEpoch, accepted: false, reason: g.reason });
    记("告警", "本地风控拦截", g.reason, { "指令编号": cmdId, "原因": g.reason });
    local.notice = g.reason;
    return;
  }
  send({ type: "ack", clientId: CLIENT_ID, cmdId, leaseEpoch, accepted: true });
  local.busyCmdId = cmdId;
  local.cmdTotal += 1;
  const t0 = Date.now();
  try {
    if (intent?.type === "自检") {
      const res = await bridge.selfTest();
      const payload = {
        ok: !!res?.ok, 自检结果: res,
        error: res?.ok ? null : (res?.说明 || "自检失败"),
        day: norm.day, score: norm.score, kpis: norm.kpis, metrics: norm.metrics,
        ...压缩状态(norm.state), doneAt: 中文时间(),
      };
      已执行[cmdId] = payload;
      保存幂等();
      send({ type: "result", clientId: CLIENT_ID, cmdId, leaseEpoch, ...payload });
      写简洁日志("自检", `${res?.ok ? "✓ 自检通过" : "✗ 自检失败"}：${(res?.检查项 || []).join("；")}`);
      写简洁日志("确认", `✓ [已执行并回传] #${seq} 自检`);
      记("信息", "自检完成", res?.说明 || "", { "指令编号": cmdId, "说明": (res?.检查项 || []).join("；") });
      return;
    }
    const res = await bridge.exec(intent);
    const after = 规范化状态(await bridge.readGame(), null);
    const payload = {
      ok: res?.ok !== false,
      error: res?.ok === false ? (res.error || "执行失败") : null,
      rpcResponse: res ? JSON.stringify(res).slice(0, 1500) : null,
      day: after.day, score: after.score, kpis: after.kpis, metrics: after.metrics,
      sessionId: after.sessionId, ...压缩状态(after.state), doneAt: 中文时间(),
    };
    已执行[cmdId] = payload;
    保存幂等();
    send({ type: "result", clientId: CLIENT_ID, cmdId, leaseEpoch, ...payload });
    写简洁日志("确认", `${payload.ok ? "✓ [已执行并回传]" : "✗ [执行失败]"} #${seq} ${note}`);
    const ms = Date.now() - t0;
    fs.appendFileSync(path.join(日志目录, "浏览器执行.jsonl"), JSON.stringify({
      "时间": 中文时间(), "指令编号": cmdId, "指令类型": intent?.type,
      "说明": note, "耗时毫秒": ms, "成功": payload.ok, "错误": payload.error,
      "状态指纹": payload.stateHash, "代号": CLIENT_ID, "执行端": DISPLAY_NAME,
      "岗位": msg.post || "", "岗位负责人": msg.负责人 || "", "执行方式": msg.dispatch || "岗位本人",
    }, null, 0) + "\n", "utf8");
    记("信息", "指令执行完成", `${note}（${payload.ok ? "成功" : "失败"}，耗时 ${ms} 毫秒）`,
      { "指令编号": cmdId, "天数": after.day, "分数": after.score, "备注": `${ms} 毫秒` });
  } catch (e) {
    const payload = {
      ok: false, error: String(e?.message || e).slice(0, 280),
      day: norm.day, score: norm.score, kpis: norm.kpis, metrics: norm.metrics,
      ...压缩状态(norm.state), doneAt: 中文时间(),
    };
    已执行[cmdId] = payload;
    保存幂等();
    send({ type: "result", clientId: CLIENT_ID, cmdId, leaseEpoch, ...payload });
    记("错误", "指令执行失败", String(e?.message || e).slice(0, 220), { "指令编号": cmdId });
  } finally {
    local.busyCmdId = null;
  }
}

async function 处理消息(msg) {
  switch (msg.type) {
    case "welcome": {
      local.handshakeMs = Math.max(0, Date.now() - 连接开始时间);
      local.handshakeState = "握手成功";
      local.hasLease = msg.holderClientId === CLIENT_ID;
      if (msg.leaseEpoch !== undefined) local.leaseEpoch = msg.leaseEpoch;
      local.notice = "已连接服务端";
      保存上次地址(根目录, 当前地址);
      记("信息", "握手成功", `握手耗时 ${local.handshakeMs} 毫秒，服务端版本 ${msg.serverVersion}`,
        { "握手耗时毫秒": local.handshakeMs, "租约批次": msg.leaseEpoch, "备注": msg.serverVersion });
      await 上报状态();
      break;
    }
    case "view":
      view = msg;
      if (msg.holderClientId !== undefined) local.hasLease = msg.holderClientId === CLIENT_ID;
      if (msg.leaseEpoch !== undefined) local.leaseEpoch = msg.leaseEpoch;
      刷新丢包率();
      break;
    case "pong": {
      const t0 = 探测在途.get(msg.seq);
      探测在途.delete(msg.seq);
      if (t0 !== undefined) {
        local.probeAck += 1;
        const rtt = Math.max(0, Date.now() - t0);
        const last = local.rttList.length ? local.rttList[local.rttList.length - 1] : rtt;
        const jitter = Math.abs(rtt - last);
        local.rttList.push(rtt);
        if (local.rttList.length > 40) local.rttList.shift();
        local.rttMs = rtt;
        local.jitterMs = jitter;
        刷新丢包率();
        记("信息", "链路探测回执",
          `第 ${msg.seq} 次探测：延迟 ${rtt} 毫秒，抖动 ${jitter} 毫秒，丢包率 ${local.lossRate}%`,
          { "延迟毫秒": rtt, "抖动毫秒": jitter, "丢包率": local.lossRate });
      }
      break;
    }
    case "lease":
      local.leaseEpoch = msg.leaseEpoch;
      local.hasLease = !!msg.granted;
      local.notice = msg.granted ? "你是当前操作端，服务端指令将下发到本机" : `已让出操作权（${msg.reason || ""}）`;
      记("信息", "租约变更", local.notice, { "租约批次": msg.leaseEpoch, "原因": msg.reason });
      break;
    case "release_request":
      local.notice = `有人申请接管（${msg.reason || ""}），正在让出操作权`;
      记("信息", "收到接管请求", msg.reason || "", { "租约批次": msg.leaseEpoch });
      setTimeout(() => send({ type: "ui_action", clientId: CLIENT_ID, action: "release", actor: DISPLAY_NAME }), 800);
      break;
    case "command":
      await 执行指令(msg);
      break;
    case "renamed":
      if (msg.displayName) 应用改名(msg.displayName, false);
      break;
    case "set_mode":
      // 模拟模式已取消：客户端始终保持实盘，忽略服务端的模式切换指令
      break;
    case "ready_probe":
      send({
        type: "ready_reply", clientId: CLIENT_ID, probeId: msg.probeId, t: msg.t,
        mode: MODE, day: view.day ?? null, busy: !!local.busyCmdId,
        connected: local.connected, browserReady: MODE === "live" && local.browserState.startsWith("已接管"),
        browserState: local.browserState, displayName: DISPLAY_NAME,
      });
      break;
    case "cancel":
      if (local.busyCmdId === msg.cmdId) {
        local.busyCmdId = null;
        local.notice = `指令已作废：${msg.reason || ""}`;
        记("警告", "指令作废", msg.reason || "", { "指令编号": msg.cmdId });
      }
      break;
    case "command_settled": {
      const okConfirm = msg.reconciled === "成功" || msg.reconciled === "通过";
      写简洁日志("确认", `${okConfirm ? "✓ [服务端已确认]" : "✗ [服务端未确认]"} ${msg.note || ""}`);
      记("信息", "服务端对账回执", `${msg.note || ""} → ${msg.reconciled}`, { "指令编号": msg.cmdId, "备注": msg.reconciled });
      break;
    }
    case "config":
      if (msg.msg) local.notice = msg.msg;
      break;
    case "replaced":
      被顶替 = true;
      local.replaced = true;
      local.lastError = msg.reason || "同一代号已在其他窗口登录，本窗口停止重连";
      local.notice = local.lastError;
      local.connected = false;
      local.handshakeState = "已被顶替";
      记("警告", "同代号被顶替", local.lastError);
      try { if (ws) ws.close(); } catch {}
      break;
    case "error":
      local.lastError = `服务端拒绝：${msg.reason}`;
      local.frozen = true;
      local.handshakeState = "握手失败";
      记("告警", "握手失败", local.lastError, { "原因": msg.reason });
      break;
    default:
      break;
  }
}

function 发探测() {
  if (!local.connected) return;
  const seq = ++探测序号;
  const t = Date.now();
  探测在途.set(seq, t);
  local.probeTotal += 1;
  send({ type: "ping", seq, t });
  setTimeout(() => {
    if (探测在途.has(seq)) {
      探测在途.delete(seq);
      local.probeTimeout += 1;
      刷新丢包率();
      记("警告", "链路探测超时", `第 ${seq} 次探测 5 秒无回执，累计超时 ${local.probeTimeout} 次`,
        { "丢包率": local.lossRate, "原因": "探测超时" });
    }
  }, 5000);
}

function 发心跳() {
  if (!local.connected) return;
  local.hbCount += 1;
  const seq = ++心跳序号;
  send({ type: "heartbeat", clientId: CLIENT_ID, leaseEpoch: local.leaseEpoch,
    hbSeq: seq, busyCmdId: local.busyCmdId, rttMs: local.rttMs,
    jitterMs: local.jitterMs, lossRate: 刷新丢包率(), mode: MODE });
  if (local.hbCount % 10 === 0) {
    记("信息", "链路汇总",
      `延迟 ${local.rttMs ?? "-"} 毫秒，抖动 ${local.jitterMs ?? "-"} 毫秒，丢包率 ${local.lossRate}%，握手 ${local.handshakeMs ?? "-"} 毫秒，重连 ${local.reconnectCount} 次`,
      { "延迟毫秒": local.rttMs, "抖动毫秒": local.jitterMs, "丢包率": local.lossRate,
        "握手耗时毫秒": local.handshakeMs, "重连次数": local.reconnectCount });
  }
}

let 重连定时器 = null;
let 连接序号 = 0;
let 被顶替 = false;
function 安排重连(延迟毫秒) {
  if (重连定时器 || 被顶替) return;
  重连定时器 = setTimeout(async () => {
    重连定时器 = null;
    if (被顶替) return;
    if (自动连接) {
      // 每次重连都先刷新一次地址索引（带 2.5 秒上限，不阻塞太久）；隧道重启换地址后可立刻切到新地址
      const 旧首 = 候选地址[0] || "";
      try {
        const 刷新 = (async () => { const r = await 刷新自动候选(); return r; })();
        const r = await Promise.race([刷新, new Promise((res) => setTimeout(() => res(null), 2500))]);
        const 新首 = 候选地址[0] || "";
        if (新首 && (新首 !== 旧首 || !候选地址.includes(当前地址))) {
          const 旧 = 当前地址;
          当前地址 = 新首;
          候选序号 = 0;
          local.server = 新首;
          记("信息", "自动切换服务端地址", `${旧 || "无"} → ${新首}`,
            { "备注": `来源 ${r?.来源 || "地址索引"}（新隧道地址优先）` });
        } else if (候选地址.length > 1) {
          const i = 候选地址.indexOf(当前地址);
          候选序号 = (i + 1) % 候选地址.length;
          const 新 = 候选地址[候选序号];
          if (新 && 新 !== 当前地址) {
            const 旧 = 当前地址;
            当前地址 = 新;
            local.server = 新;
            记("信息", "自动切换服务端地址", `${旧} → ${新}`,
              { "备注": `候选 ${候选序号 + 1}/${候选地址.length}` });
          }
        }
      } catch {}
    }
    连接();
  }, 延迟毫秒);
  记("信息", "自动重连", `${Math.round(延迟毫秒 / 100) / 10} 秒后重新发起握手`, { "重连次数": local.reconnectCount });
}

function 连接() {
  if (被顶替) return;
  const 本次 = ++连接序号;
  local.connected = false;
  local.frozen = true;
  local.handshakeState = "握手中";
  连接开始时间 = Date.now();
  local.candidates = [...候选地址];
  记("信息", "发起握手", `连接 ${当前地址}（第 ${local.reconnectCount + 1} 次尝试）`, { "备注": 当前地址 });
  let 本次已收尾 = false;
  let 握手超时定时器 = null;
  let 当前连接 = null;
  const 清超时 = () => { if (握手超时定时器) { clearTimeout(握手超时定时器); 握手超时定时器 = null; } };
  const 收尾并重连 = (级别, 事件, 说明, 字段, 延迟) => {
    if (本次 !== 连接序号 || 本次已收尾) return;
    本次已收尾 = true;
    清超时();
    local.connected = false;
    local.frozen = true;
    local.reconnectCount += 1;
    local.notice = "与服务端断开，已冻结操作，正在自动重连…";
    记(级别, 事件, 说明, { "重连次数": local.reconnectCount, ...(字段 || {}) });
    if (被顶替) return;
    const 退避 = Math.min(6000, 1500 + local.reconnectCount * 500);
    安排重连(延迟 || 退避);
  };
  try { ws = new WebSocket(当前地址); 当前连接 = ws; } catch (e) {
    local.handshakeState = "握手失败";
    local.lastError = "服务端地址格式无效";
    收尾并重连("错误", "握手失败", local.lastError, { "原因": local.lastError }, 3000);
    return;
  }
  // 连接/握手超时：避免地址不可达（黑洞/半开连接）时无限等待，9 秒无 welcome 就换地址重试
  握手超时定时器 = setTimeout(() => {
    if (本次 !== 连接序号 || 本次已收尾) return;
    local.handshakeState = "握手超时";
    local.lastError = "连接或握手超时（9 秒），正在换地址重试";
    记("警告", "握手超时", `连接 ${当前地址} 超过 9 秒未完成握手，切换候选地址重试`, { "原因": "握手超时" });
    try { 当前连接.close(); } catch {}
    收尾并重连("告警", "握手超时", local.lastError, { "原因": "连接或握手超时" });
  }, 9000);
  当前连接.addEventListener("open", () => {
    if (本次 !== 连接序号) return;
    local.connected = true;
    local.frozen = false;
    local.lastError = null;
    local.notice = "正在与服务端交换握手信息…";
    send({ type: "hello", clientId: CLIENT_ID, displayName: DISPLAY_NAME,
      token: cfg.token, mode: MODE, version: 版本, 握手开始时间: 连接开始时间 });
  });
  当前连接.addEventListener("message", (ev) => {
    if (本次 !== 连接序号) return;
    try {
      const m = JSON.parse(String(ev.data));
      if (m && (m.type === "welcome" || m.type === "error")) 清超时();
      处理消息(m);
    }
    catch (e) { 记("错误", "消息解析失败", String(e?.message || e).slice(0, 180)); }
  });
  当前连接.addEventListener("close", (ev) => {
    if (本次 !== 连接序号 || 本次已收尾) return;
    if (被顶替) { local.connected = false; local.handshakeState = "已被顶替"; return; }
    local.handshakeState = "连接断开";
    收尾并重连("警告", "连接断开", `关闭码 ${ev.code}，原因：${ev.reason || "无"}`,
      { "原因": String(ev.reason || ev.code) });
  });
  当前连接.addEventListener("error", () => {
    if (本次 !== 连接序号 || 本次已收尾) return;
    local.lastError = "连不上服务端，请确认服务端已启动、地址与共享口令一致";
    local.notice = local.lastError;
    local.handshakeState = "握手失败";
    收尾并重连("告警", "握手失败", local.lastError, { "原因": "连接失败（将自动重试）" });
  });
}

const 睡眠 = (ms) => new Promise((r) => setTimeout(r, ms));
async function 全链路自检() {
  const 起点 = Date.now(), 起始回执 = local.probeAck;
  const 检查 = [];
  let 通过 = true;
  const 记检 = (ok, 文本) => { 检查.push(`${ok ? "✓" : "✗"} ${文本}`); if (!ok) 通过 = false; };
  while (Date.now() - 起点 < 12000 && local.probeAck - 起始回执 < 2) await 睡眠(300);
  const 回执增量 = local.probeAck - 起始回执;
  const 我 = (view.members || []).find((m) => m.clientId === CLIENT_ID);
  记检(local.connected && local.handshakeState === "握手成功", `服务端握手成功（${local.handshakeState}，地址 ${local.server}）`);
  记检(回执增量 >= 2, `心跳包二次验证：收到 ${回执增量} 次服务端回执（要求 ≥2）`);
  记检(!local.lastError, `无未解决告警（${local.lastError || "无"}）`);
  记检(!!(我 && 我.online), `服务端成员表确认本人在线（${DISPLAY_NAME} / ${CLIENT_ID}）`);
  记检(MODE === "live" && local.browserState.startsWith("已接管"), `游戏页已接管（${local.browserState}）`);
  let 游戏天数 = null;
  try {
    const g = await bridge.readGame();
    游戏天数 = g?.state?.day ?? g?.day ?? null;
    记检(!!(g?.state?.teams) && Number.isFinite(游戏天数), `游戏状态实时可读（第 ${游戏天数} 天）`);
    const 实操 = await bridge.selfTest();
    记检(!!实操?.ok, `真实指令通道实操：${(实操?.检查项 || []).join("；") || 实操?.说明 || "失败"}`);
  } catch (e) {
    记检(false, `游戏页实操自检异常：${String(e?.message || e).slice(0, 160)}`);
  }
  const out = {
    通过, 代号: CLIENT_ID, 名字: DISPLAY_NAME, 岗位: 我?.post || "",
    模式: MODE, 地址: local.server, 耗时毫秒: Date.now() - 起点,
    心跳回执增量: 回执增量, 天数: 游戏天数, browserState: local.browserState,
    lastError: local.lastError, 检查,
    说明: 通过 ? "全链路自检通过：连接稳定 + 心跳双向 + 游戏页实操可用（非只读看板）" : "全链路自检未通过，按失败项修复后重测",
  };
  local.自检结果 = out;
  记("信息", "全链路自检", out.说明, { "备注": 检查.join(" | ") });
  return out;
}

function 启动界面() {
  const uiFile = path.join(根目录, "client", "ui.html");
  const server = http.createServer((req, res) => {
    let url = (req.url || "/").split("?")[0];
    try { url = decodeURIComponent(url); } catch {} // 中文路径会被浏览器编码，必须先解码再匹配
    if (req.method === "GET" && (url === "/" || url === "/index.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(uiFile));
    }
    if (req.method === "GET" && url === "/view") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ view, local }));
    }
    if (req.method === "GET" && url === "/诊断.json") {
      const out = { "时间": 中文时间(), "客户端": CLIENT_ID, "本机状态": local, "服务端视图": view };
      for (const f of ["中文日志.log", "指令确认.log", "自检.log", "链路日志.jsonl", "浏览器执行.jsonl", "告警.log", "按钮操作.log"]) {
        const p = path.join(日志目录, f);
        if (fs.existsSync(p)) out[f] = fs.readFileSync(p, "utf8").split("\n").filter(Boolean).slice(-300);
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="客户端诊断_${CLIENT_ID}.json"` });
      return res.end(JSON.stringify(out, null, 2));
    }
    if (req.method === "GET" && url === "/确认日志") {
      const out = { "指令确认.log": [], "操作流水.log": [], "自检.log": [], "中文日志.log": [] };
      for (const f of Object.keys(out)) {
        const p = path.join(日志目录, f);
        if (fs.existsSync(p)) out[f] = fs.readFileSync(p, "utf8").split("\n").filter(Boolean).slice(-60);
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify(out, null, 2));
    }
    if (req.method === "POST" && (url === "/改名" || url === "/rename")) {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on("end", () => {
        let name = "";
        try { name = JSON.parse(body || "{}").displayName || ""; } catch {}
        const ok = 应用改名(name, true);
        res.writeHead(ok ? 200 : 400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok, displayName: DISPLAY_NAME }));
      });
      return;
    }
    if ((req.method === "GET" || req.method === "POST") && (url === "/自检" || url === "/selfcheck")) {
      全链路自检().then((out) => {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(out, null, 2));
      }).catch((e) => {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ 通过: false, 错误: String(e?.message || e) }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  server.on("error", (e) => {
    if (e && e.code === "EADDRINUSE") {
      console.log(`[提示] 看板端口 ${UI_PORT} 已被占用，说明客户端已经在运行，本次重复启动自动退出。`);
      try { log.警告("重复启动已拦截", `看板端口 ${UI_PORT} 已被占用，本实例自动退出（已有客户端在运行）`); } catch {}
      process.exit(0);
    }
    console.log("[提示] 看板启动失败：" + String(e?.message || e));
  });
  server.listen(UI_PORT, "127.0.0.1", () => {
    记("信息", "看盘界面已启动", `http://127.0.0.1:${UI_PORT}（实盘模式）`);
    console.log(`[客户端 ${DISPLAY_NAME}] 看盘界面: http://127.0.0.1:${UI_PORT}  模式: ${MODE}  服务端: ${当前地址}${自动连接 ? "（自动连接）" : ""}`);
    if (process.env.UXL_NO_BROWSER !== "1") {
      const url = `http://127.0.0.1:${UI_PORT}`;
      try {
        if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
        else if (process.platform === "darwin") spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
        else spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
      } catch {}
    }
  });
}

记("信息", "客户端已启动", `模式 ${MODE}，桥接 ${BRIDGE_TYPE}，${自动连接 ? "自动连接" : "手动地址"}`, { "备注": 当前地址 });
启动界面();
连接();
setInterval(发探测, 2000);
setInterval(发心跳, 3000);
setInterval(上报状态, POLL_MS);
console.log(`[客户端 v${版本}] 零配置启动：名字/岗位由服务端分配，只走实盘模式，看盘页可改名。当前名字：${DISPLAY_NAME}`);
const 输入 = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
输入.on("line", (line) => {
  const m = /^(?:名字|name)\s+(.+)$/i.exec(String(line || "").trim());
  if (!m) return;
  应用改名(m[1], true);
});
输入.on("error", () => {});
setInterval(async () => {
  try {
    const r = await 检查更新({ 根目录 });
    if (r.已更新) {
      记("信息", "客户端自动更新", `${r.旧} → ${r.新}（${r.方式}），正在自动重启`, { "备注": r.方式 });
      console.log(`[自动更新] 已更新到 ${r.新}（${r.方式}），正在自动重启客户端…`);
      重启自己(根目录);
    }
  } catch {}
}, 5 * 60 * 1000);
process.on("uncaughtException", (e) => 记("错误", "未捕获异常", String(e?.stack || e).slice(0, 600)));
process.on("unhandledRejection", (e) => 记("错误", "未处理拒绝", String(e?.stack || e).slice(0, 600)));
