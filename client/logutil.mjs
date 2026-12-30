/** 全中文日志（客户端）：与服务端同字段，重点记录握手反馈、延迟、丢包率。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const 根目录 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const 日志目录 = path.join(根目录, "日志");
const MAX_LOG_BYTES = 20 * 1024 * 1024;

export const 链路事件 = new Set([
  "发起握手", "握手成功", "握手失败", "连接断开", "自动重连",
  "链路探测回执", "链路汇总", "租约变更", "浏览器实操就绪", "浏览器实操失败",
]);

export function 中文时间() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

function 追加轮转(p, text) {
  try {
    if (fs.existsSync(p) && fs.statSync(p).size > MAX_LOG_BYTES) {
      const bak = p + ".1";
      if (fs.existsSync(bak)) fs.unlinkSync(bak);
      fs.renameSync(p, bak);
    }
    fs.appendFileSync(p, text, "utf8");
  } catch {}
}

export function 写简洁日志(分类, 文本) {
  fs.mkdirSync(日志目录, { recursive: true });
  const 文件 = { "确认": "指令确认.log", "自检": "自检.log" }[分类] || `${分类}.log`;
  追加轮转(path.join(日志目录, 文件), `[${中文时间().slice(11, 23)}] ${文本}\n`);
}

const 显示字段 = ["代号", "指令编号", "租约批次", "天数", "分数", "延迟毫秒", "抖动毫秒",
  "丢包率", "握手耗时毫秒", "重连次数", "说明", "原因", "错误", "备注", "浏览器状态"];

export class 中文日志 {
  constructor(角色, 名称) {
    this.角色 = 角色;
    this.名称 = 名称;
    fs.mkdirSync(日志目录, { recursive: true });
  }

  记录(级别, 事件, 说明 = "", 字段 = {}) {
    const rec = {
      "时间": 中文时间(), "级别": 级别, "角色": this.角色,
      "名称": this.名称, "事件": 事件, "说明": 说明, ...字段,
    };
    const line = JSON.stringify(rec);
    const extra = 显示字段.filter(k => 字段[k] !== undefined && 字段[k] !== null)
      .map(k => `${k}=${String(字段[k]).slice(0, 160)}`).join(" ");
    const human = `[${rec["时间"]}] [${级别}] [${this.角色}·${this.名称}] ${事件}：${说明}` + (extra ? ` | ${extra}` : "");
    追加轮转(path.join(日志目录, "中文日志.log"), human + "\n");
    追加轮转(path.join(日志目录, "事件日志.jsonl"), line + "\n");
    if (链路事件.has(事件)) 追加轮转(path.join(日志目录, "链路日志.jsonl"), line + "\n");
    if (级别 === "告警" || 级别 === "错误") 追加轮转(path.join(日志目录, "告警.log"), human + "\n");
    if (级别 === "审计") 追加轮转(path.join(日志目录, "按钮操作.log"), human + "\n");
    try {
      fs.writeFileSync(path.join(日志目录, `状态_客户端_${this.名称}.json`), JSON.stringify(rec, null, 2), "utf8");
    } catch {}
    return rec;
  }
  信息(e, s, f) { return this.记录("信息", e, s, f); }
  警告(e, s, f) { return this.记录("警告", e, s, f); }
  错误(e, s, f) { return this.记录("错误", e, s, f); }
  告警(e, s, f) { return this.记录("告警", e, s, f); }
  审计(e, s, f) { return this.记录("审计", e, s, f); }
}
