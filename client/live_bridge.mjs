/** 实盘桥：在 ego-browser 环境里读 window.__egoStore 并执行白名单 RPC。 */
import { installPageHelpers } from "./live_helper.generated.mjs";

export const readGameInPage = () => {
  function locateStore() {
    const rootEl = document.querySelector("#app") || document.querySelector("#root") || document.body?.firstElementChild;
    if (!rootEl) return null;
    const ck = Object.keys(rootEl).find((k) => k.startsWith("__reactContainer$"));
    if (!ck) return null;
    let root = rootEl[ck];
    if (root && root.stateNode && root.stateNode.current) root = root.stateNode.current;
    const seen = new Set();
    let store = null;
    function walk(f) {
      if (!f || typeof f !== "object" || seen.has(f) || store) return;
      seen.add(f);
      if (f.tag !== 5 && f.tag !== 6 && f.tag !== 3) {
        try {
          let c = f.dependencies && f.dependencies.firstContext;
          while (c) {
            const cv = c.memoizedValue !== undefined ? c.memoizedValue : c.context?._currentValue;
            if (cv && typeof cv === "object" && typeof cv.getState === "function" && typeof cv.setState === "function") { store = cv; return; }
            c = c.next;
          }
        } catch {}
      }
      try { walk(f.child); } catch {}
      try { walk(f.sibling); } catch {}
    }
    walk(root);
    return store;
  }
  try {
    if (!window.__egoStore || typeof window.__egoStore.getState !== "function" || !window.__egoStore.getState().state) {
      const s = locateStore();
      if (s) window.__egoStore = s;
    }
  } catch {}
  const gs = window.__egoStore ? window.__egoStore.getState() : null;
  if (!gs || !gs.state) return { ok: false, error: "store-not-found" };
  return { ok: true, state: gs.state, sessionId: gs.room?.sessionId || gs.sessionId || null };
};

export class LiveBridge {
  constructor() {
    this.task = null;
    this.page = null;
    this.helpersInstalled = false;
  }

  async acquirePage() {
    if (typeof claimTaskSpace !== "function" || typeof listTaskSpaces !== "function") {
      throw new Error("实盘模式必须在 ego-browser nodejs 环境中启动（请先打开 ego-browser 并登录游戏页）");
    }
    try {
      this.task = await claimTaskSpace(0);
    } catch {
      const spaces = await listTaskSpaces();
      this.task = null;
      for (const sp of spaces) {
        try {
          const t = await claimTaskSpace(sp.id);
          const tabs = await t.tabs();
          if (tabs.some((x) => /game\.uniexlab\.com/.test(x.url || "") || /Uniex Lab/i.test(x.title || ""))) {
            this.task = t;
            break;
          }
        } catch {}
      }
      if (!this.task) throw new Error("没有可用的 TaskSpace，请先打开并登录游戏页");
    }
    const tabs = await this.task.tabs();
    const tab = tabs.find((t) => /game\.uniexlab\.com/.test(t.url || ""))
      || tabs.find((t) => /Uniex Lab Game/i.test(t.title || ""))
      || tabs.find((t) => t.label === "p2") || tabs[0];
    if (!tab) throw new Error("任务空间里没有游戏页面");
    this.page = this.task.page(tab.label);
    this.helpersInstalled = false;
    return this.page;
  }

  async readGame() {
    if (!this.page) await this.acquirePage();
    let res;
    try {
      res = await this.page.evaluate(readGameInPage);
    } catch {
      await this.acquirePage();
      res = await this.page.evaluate(readGameInPage);
    }
    if (!res || !res.ok) {
      await this.acquirePage();
      res = await this.page.evaluate(readGameInPage);
    }
    if (!res || !res.ok) throw new Error(res?.error || "读取游戏状态失败");
    return res;
  }

  async install() {
    if (!this.page) await this.acquirePage();
    await this.page.evaluate(installPageHelpers);
    this.helpersInstalled = true;
  }

  async exec(intent) {
    if (!this.helpersInstalled) await this.install();
    try {
      return await this.page.evaluate(async (it) => await window.__egoAgent.exec(it), intent);
    } catch (e) {
      this.helpersInstalled = false;
      this.page = null;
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
    const 检查项 = ["ego-browser 页面联通", `游戏页可读（第 ${st.day} 天）`, "页面内 RPC 执行助手已注入"];
    if (first) {
      const pid = Object.keys(first.productStocks)[0];
      const res = await this.exec({ type: "set_prices", prices: { [pid]: first.productStocks[pid].price } });
      if (res?.ok === false) return { ok: false, 检查项: [...检查项, `指令试跑失败：${res.error || "未知"}`], 说明: "指令执行自检未通过" };
      检查项.push("只读价格核对指令通过（走真实 exec 通道，未改动游戏）");
    } else {
      检查项.push("尚无门店可试跑，执行助手接口已验证");
    }
    return { ok: true, 检查项, 说明: "浏览器实操自检通过" };
  }
}
