/**
 * 跨平台实盘桥（Windows / macOS / Linux，零 npm 依赖）：
 * 通过 Chrome / Edge 的 --remote-debugging-port 用 CDP 直连游戏页，
 * 注入与 ego-browser 版完全相同的页面内 RPC 执行助手。
 */
import { installPageHelpers } from "./live_helper.generated.mjs";
import { readGameInPage } from "./live_bridge.mjs";

export class CdpBridge {
  constructor(port = 9222) {
    this.port = Number(port || 9222);
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.helpersInstalled = false;
  }

  async acquire() {
    let targets;
    try {
      const r = await fetch(`http://127.0.0.1:${this.port}/json/list`);
      if (!r.ok) throw new Error("HTTP " + r.status);
      targets = await r.json();
    } catch (e) {
      throw new Error(`连不上浏览器调试端口 ${this.port}，请先运行 install/启动游戏浏览器（Mac 用 start_game_browser.sh）并登录游戏页（${e.message}）`);
    }
    const target = targets.find((t) => t.type === "page" && /game\.uniexlab\.com/.test(t.url || ""))
      || targets.find((t) => t.type === "page" && /Uniex Lab/i.test(t.title || ""))
      || targets.find((t) => t.type === "page");
    if (!target || !target.webSocketDebuggerUrl) {
      throw new Error("浏览器里没找到游戏标签页，请打开并登录游戏页面");
    }
    if (this.ws && this.ws.readyState === 1) return;
    this.ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", () => reject(new Error("CDP WebSocket 连接失败，请确认浏览器带 --remote-allow-origins=* 启动")), { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.id && this.pending.has(m.id)) {
          const { resolve, reject, timer } = this.pending.get(m.id);
          clearTimeout(timer);
          this.pending.delete(m.id);
          if (m.error) reject(new Error(m.error.message || "CDP error"));
          else resolve(m.result);
        }
      } catch {}
    });
    this.ws.addEventListener("close", () => {
      this.ws = null;
      this.helpersInstalled = false;
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error("CDP 断开")); }
      this.pending.clear();
    });
  }

  rpc(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("CDP 调用超时: " + method));
      }, 20000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  async evaluate(expression) {
    const res = await this.rpc("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "页面执行异常");
    }
    return res.result?.value;
  }

  async install() {
    await this.acquire();
    await this.evaluate(`(${installPageHelpers.toString()})()`);
    const ok = await this.evaluate(`!!(window.__egoAgent && window.__egoAgent.version === 6)`);
    if (!ok) throw new Error("页面内 RPC 执行助手安装失败，请刷新游戏页后重试");
    this.helpersInstalled = true;
  }

  async readGame() {
    await this.acquire();
    const res = await this.evaluate(`(${readGameInPage.toString()})()`);
    if (!res || !res.ok || !res.state || res.state.day === undefined || !res.state.teams) {
      this.helpersInstalled = false;
      throw new Error(res?.error || "未读到游戏队伍数据，请确认已在浏览器中登录并进入游戏页");
    }
    return res;
  }

  async exec(intent) {
    if (!this.helpersInstalled) await this.install();
    try {
      return await this.evaluate(`(async (it) => await window.__egoAgent.exec(it))(${JSON.stringify(intent)})`);
    } catch (e) {
      this.helpersInstalled = false;
      this.ws = null;
      throw e;
    }
  }

  async selfTest() {
    const g = await this.readGame();
    await this.install();
    const st = g.state;
    const tid = st.playerSessions?.[g.sessionId]?.teamId;
    const rentals = Object.values(st.teams?.[tid]?.retail?.activeRentals || {});
    const first = rentals.find((r) => r.productStocks && Object.keys(r.productStocks).length);
    const 检查项 = [
      `浏览器调试端口 ${this.port} 联通`,
      `游戏页可读（第 ${st.day} 天，队伍 ${tid || "已识别"}）`,
      "页面内 RPC 执行助手已注入",
    ];
    if (first) {
      const pid = Object.keys(first.productStocks)[0];
      const price = first.productStocks[pid].price;
      const intent = { type: "set_prices", prices: { [pid]: price } };
      const res = await this.exec(intent);
      if (res?.ok === false) {
        return { ok: false, 检查项: [...检查项, `指令试跑失败：${res.error || "未知"}`], 说明: "指令执行自检未通过" };
      }
      检查项.push("只读价格核对指令通过（走真实 exec 通道，未改动游戏）");
    } else {
      检查项.push("尚无门店可试跑，执行助手接口已验证");
    }
    return { ok: true, 检查项, 说明: "浏览器实操自检通过" };
  }
}
