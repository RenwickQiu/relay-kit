// 页面内 RPC 执行助手（自动生成，请勿手改）
export const installPageHelpers = () => {
    if (window.__egoAgent && window.__egoAgent.version === 6) return true;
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
    function getStore() {
      try {
        if (window.__egoStore && typeof window.__egoStore.getState === "function" && window.__egoStore.getState().state) return window.__egoStore;
      } catch {}
      const s = locateStore();
      if (s) window.__egoStore = s;
      return s;
    }
    const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms));
    const SLUG = { "central area": "central", "jurong east": "jurong", "woodlands": "woodlands", "tampines": "tampines", "ang mo kio": "angmokio", "queenstown": "queenstown", "bedok": "bedok" };
    function valsOf(o) { return Array.isArray(o) ? o : (o && typeof o === "object" ? Object.values(o) : []); }
    const ag = {
      version: 6,
      getStore,
      team() {
        const store = getStore();
        const gs = store.getState();
        const st = gs.state;
        const sid = gs.room?.sessionId || gs.sessionId || gs.state?.sessionId;
        const ps = st.playerSessions?.[sid];
        const tid = ps?.teamId;
        return { st, gs, T: tid ? st.teams?.[tid] : null, sid, teamId: tid, pid: ps?.id };
      },
      currentDay() {
        try { return this.team().st.day; } catch { return null; }
      },
      async rpc(type, payload) {
        const store = getStore();
        const gs = store.getState();
        if (!gs.actions || typeof gs.actions.sendAsyncMessage !== "function") throw new Error("actions.sendAsyncMessage missing");
        return await gs.actions.sendAsyncMessage(type, payload);
      },
      async waitFor(fn, timeout = 4500, step = 55) {
        const end = Date.now() + timeout;
        while (Date.now() < end) {
          try { const v = fn(); if (v) return v; } catch {}
          await sleepIn(step);
        }
        return null;
      },
      locKey(lid, kind) {
        const { st } = this.team();
        const lc = st.locationConfig?.locations || {};
        const loc = lc[lid];
        const nm = (loc?.name || "").toLowerCase();
        const slug = SLUG[nm] || nm.replace(/\s+/g, "");
        return `${slug}_${kind === "warehouse" ? "wh" : "retail"}`;
      },
      findRental(kind, locKey) {
        const { T } = this.team();
        if (!T) return null;
        const map = kind === "warehouse" ? (T.warehouse?.activeRentals || {}) : (T.retail?.activeRentals || {});
        const list = valsOf(map);
        if (locKey) {
          const hit = list.find((r) => this.locKey(r.locationId, kind) === locKey);
          if (hit) return hit;
        }
        return list[0] || null;
      },
      rentalLocId(kind, locKey) {
        const r = this.findRental(kind, locKey);
        return r ? r.id : null;
      },
      async exec(intent) {
        const ag = this;
        const t = intent.type;
        const errs = [];
        try {
          if (t === "rent_warehouse" || t === "rent_retail") {
            const isWh = t === "rent_warehouse";
            const kind = isWh ? "warehouse" : "retail";
            const locId = intent.locationId;
            const { T } = ag.team();
            const activeMap = isWh ? (T.warehouse?.activeRentals || {}) : (T.retail?.activeRentals || {});
            const already = valsOf(activeMap).find((r) => r.locationId === locId);
            if (already) return { ok: true, skipped: "already active", rentalId: already.id };
            const txMap = isWh ? (T.warehouse?.transactions || {}) : (T.retail?.transactions || {});
            // 复用同地点已有的 pending 交易（防止重复 addTx）
            const existingPending = valsOf(txMap).find((x) => x.status === "pending" && x.type === "new" && x.locationId === locId);
            let txId = existingPending?.id;
            const before = new Set(Object.keys(txMap));
            if (!txId) {
              if (isWh) await ag.rpc("warehouse.client_addTxForWarehouseRental", { locationId: locId, contractId: intent.contractId, space: Number(intent.space) });
              else await ag.rpc("retail.client_addTxForRetailRental", { locationId: locId, contractId: intent.contractId, space: Number(intent.space) });
              const tx = await ag.waitFor(() => {
                const { T: T2 } = ag.team();
                const cur = isWh ? (T2.warehouse?.transactions || {}) : (T2.retail?.transactions || {});
                return valsOf(cur).find((x) => !before.has(x.id) && x.status === "pending");
              }, 4500);
              if (!tx) return { ok: false, error: "no pending rental tx (cash/validation?)" };
              txId = tx.id;
            }
            if (isWh) await ag.rpc("warehouse.client_approveWarehouseRentalTx", { transactionId: txId });
            else await ag.rpc("retail.client_approveRetailRentalTx", { transactionId: txId });
            const active = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              const cur = isWh ? (T2.warehouse?.activeRentals || {}) : (T2.retail?.activeRentals || {});
              return valsOf(cur).find((r) => r.locationId === locId);
            }, 3500);
            if (active) return { ok: true, tx: txId, rentalId: active.id };
            const { T: T2 } = ag.team();
            const txNow = (isWh ? T2.warehouse?.transactions : T2.retail?.transactions)?.[txId];
            if (txNow && txNow.status === "approved") return { ok: true, tx: txId, rentalId: null, note: "approved; activation lag" };
            return { ok: false, error: "rental not active after approve", tx: txId, txStatus: txNow?.status };
          }
          if (t === "set_prices") {
            const prices = intent.prices || {};
            const { T, st } = ag.team();
            const products = valsOf(st.productsConfig?.products);
            const pids = Object.keys(prices).filter((pid) => products.some((p) => p.id === pid));
            const stores = valsOf(T.retail?.activeRentals);
            const items = [];
            for (const r of stores) {
              for (const pid of pids) {
                const cur = r.productStocks?.[pid]?.price;
                const target = Number(prices[pid]);
                if (cur === undefined || cur === null || Math.abs(Number(cur) - target) > 0.011) {
                  items.push({ rentalId: r.id, productId: pid, price: target });
                }
              }
            }
            if (!items.length) return { ok: true, skipped: "prices already set", stores: stores.length };
            await ag.rpc("retail.client_setProductPrice", items);
            await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.retail?.activeRentals).every((r) => Object.keys(prices).every((pid) => Math.abs(Number(r.productStocks?.[pid]?.price ?? -1) - Number(prices[pid])) <= 0.011));
            }, 2500);
            return { ok: true, count: items.length, stores: stores.length };
          }
          if (t === "loan") {
            const { T } = ag.team();
            const fin = T?.finance || {};
            const before = new Set(Object.keys(fin.loanTransactions || {}));
            const loanId = intent.loanId;
            const amount = Number(intent.amount);
            if (!loanId || !(amount > 0)) return { ok: false, error: "bad loan intent" };
            await ag.rpc("finance.client_addLoanTx", { loanId, loanAmount: amount });
            let tx = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.finance?.loanTransactions).find((x) => x && !before.has(x.id) && x.loanId === loanId);
            }, 6000);
            if (!tx) return { ok: false, error: "no loan tx after addLoanTx" };
            if (tx.status === "pending") {
              // try approval if the client requires a second step; harmless if unsupported
              try { await ag.rpc("finance.client_approveLoanTx", { transactionId: tx.id }); } catch (e) { errs.push(String(e && e.message ? e.message : e).slice(0, 120)); }
              tx = await ag.waitFor(() => {
                const { T: T2 } = ag.team();
                const z = T2.finance?.loanTransactions?.[tx.id];
                return z && z.status === "approved" ? z : null;
              }, 6000) || tx;
            }
            return { ok: tx.status === "approved", tx: tx.id, status: tx.status, note: tx.status === "approved" ? "approved" : "pending (verify live loan approval)" };
          }
          if (t === "procure") {
            const { T } = ag.team();
            const wh = ag.findRental("warehouse", intent.rentalLocKey || null);
            if (!wh) return { ok: false, error: "no active warehouse for procurement" };
            const before = new Set(Object.keys(T.procurement?.transactions || {}));
            const payload = {
              deliveryType: intent.deliveryType || "immediate", vendorId: intent.vendorId,
              rentalId: wh.id, rentalType: intent.rentalType || "warehouse",
              products: (intent.products || []).map((x) => ({ productId: x.productId, quantity: Number(x.quantity) })),
            };
            if (payload.deliveryType === "future") payload.days = Math.max(5, Number(intent.days || 5));
            if (payload.deliveryType === "blanket") payload.shipmentAgreement = intent.shipmentAgreement || "10%_5d";
            await ag.rpc("procurement.client_addTxForProcurement", payload);
            const tx = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.procurement?.transactions).find((x) => !before.has(x.id) && x.status === "pending");
            }, 4500);
            if (!tx) return { ok: false, error: "no pending procurement tx (blocked/credit/validation?)" };
            await ag.rpc("procurement.client_approvedProcurementTx", { transactionId: tx.id });
            const ok = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.procurement?.transactions).find((x) => x.id === tx.id && x.status === "approved");
            }, 5000);
            return ok ? { ok: true, tx: tx.id } : { ok: false, error: "procurement tx not approved", tx: tx.id };
          }
          if (t === "dedicate_machines") {
            const items = (intent.items || []).filter((x) => x.wmId && x.productId);
            if (!items.length) return { ok: true, skipped: "nothing" };
            const B = 5;
            let okCount = 0;
            for (let i = 0; i < items.length; i += B) {
              const chunk = items.slice(i, i + B);
              const { T } = ag.team();
              const before = new Set(Object.keys(T.warehouseMachine?.transactions || {}));
              const rs = await Promise.allSettled(chunk.map((c) => ag.rpc("warehouse.client_addTxForWarehouseMachineUpdate", { warehouseMachineId: c.wmId, isDedicated: true, dedicatedProductId: c.productId })));
              for (const rr of rs) if (rr.status === "rejected") errs.push(String(rr.reason?.message || rr.reason).slice(0, 120));
              const txs = await ag.waitFor(() => {
                const { T: T2 } = ag.team();
                const cur = valsOf(T2.warehouseMachine?.transactions).filter((x) => !before.has(x.id) && x.status === "pending");
                return cur.length ? cur : null;
              }, 8000);
              if (!txs) { errs.push("no pending update tx"); continue; }
              await Promise.allSettled(txs.map((x) => ag.rpc("warehouse.client_approveWarehouseMachineTx", { transactionId: x.id })));
              const good = await ag.waitFor(() => {
                const { T: T2 } = ag.team();
                const am = valsOf(T2.warehouseMachine?.activeMachines);
                return chunk.every((c) => am.some((m) => m.id === c.wmId && m.isDedicated && m.dedicatedProductId === c.productId)) ? true : null;
              }, 8000);
              if (good) okCount += chunk.length; else errs.push("dedicate not confirmed for chunk");
            }
            return { ok: okCount === items.length, okCount, total: items.length, errors: errs };
          }
          if (t === "buy_machines") {
            const machineId = intent.machineId;
            const productId = intent.productId;
            const needed0 = Math.max(0, Number(intent.needed ?? 0));
            const wh = ag.findRental("warehouse", intent.rentalLocKey || intent.locKey || null);
            if (!wh) return { ok: false, error: "no active warehouse for machines" };
            const rentalId = wh.id;
            const deadline = Date.now() + Math.min(Number(intent.budgetMs) || 26000, 10000);
            const B = 1;
            let needed = needed0, bought = 0, adopted = 0;
            const newMachines = [];
            async function dedicateWm(ids) {
              const uniq = [...new Set(ids.filter(Boolean))];
              if (!uniq.length) return 0;
              let ok = 0;
              for (let i = 0; i < uniq.length; i += B) {
                const chunk = uniq.slice(i, i + B);
                try {
                  const { T } = ag.team();
                  const before = new Set(Object.keys(T.warehouseMachine?.transactions || {}));
                  await Promise.allSettled(chunk.map((id) => ag.rpc("warehouse.client_addTxForWarehouseMachineUpdate", { warehouseMachineId: id, isDedicated: true, dedicatedProductId: productId })));
                  const txs = await ag.waitFor(() => {
                    const { T: T2 } = ag.team();
                    const cur = valsOf(T2.warehouseMachine?.transactions).filter((x) => !before.has(x.id) && x.status === "pending" && x.type === "update");
                    return cur.length ? cur : null;
                  }, 550);
                  if (txs) {
                    await Promise.allSettled(txs.map((x) => ag.rpc("warehouse.client_approveWarehouseMachineTx", { transactionId: x.id })));
                    ok += chunk.length;
                  }
                } catch {}
              }
              return ok;
            }
            // 1) adopt existing pending new txs (approve + dedicate attempt, no wait for activeMachines lag)
            {
              const { T } = ag.team();
              const pend = valsOf(T.warehouseMachine?.transactions).filter((x) => x.status === "pending" && x.type === "new");
              if (pend.length) {
                const pIds = pend.map((x) => x.warehouseMachineId).filter(Boolean);
                await Promise.allSettled(pend.map((x) => ag.rpc("warehouse.client_approveWarehouseMachineTx", { transactionId: x.id })));
                const adopt = pIds.slice(0, needed);
                if (adopt.length) {
                  adopted += adopt.length; needed -= adopt.length;
                  for (const id of adopt) newMachines.push({ wmId: id });
                }
              }
            }
            // 2) buy in batches of 4; approval is success (activation may lag until next day; pending file prevents double-buy)
            while (needed > 0 && Date.now() < deadline) {
              const batch = Math.min(needed, B);
              const { T } = ag.team();
              const beforeTx = new Set(Object.keys(T.warehouseMachine?.transactions || {}));
              const rs = await Promise.allSettled(Array.from({ length: batch }, () => ag.rpc("warehouse.client_addTxForWarehouseMachine", { machineId, rentalId })));
              for (const rr of rs) if (rr.status === "rejected") errs.push(String(rr.reason?.message || rr.reason).slice(0, 120));
              const txs = await ag.waitFor(() => {
                const { T: T2 } = ag.team();
                const cur = valsOf(T2.warehouseMachine?.transactions).filter((x) => !beforeTx.has(x.id) && x.status === "pending" && x.type === "new");
                return cur.length ? cur : null;
              }, 3000);
              if (!txs) { errs.push("no pending machine tx batch"); break; }
              await Promise.allSettled(txs.map((x) => ag.rpc("warehouse.client_approveWarehouseMachineTx", { transactionId: x.id })));
              const txIds = txs.map((x) => x.id);
              const wmIds = (await ag.waitFor(() => {
                const { T: T2 } = ag.team();
                const cur = valsOf(T2.warehouseMachine?.transactions);
                const ids = txIds.map((id) => { const z = cur.find((q) => q && q.id === id); return z && z.warehouseMachineId; }).filter(Boolean);
                return ids.length === txIds.length ? ids : null;
              }, 1200)) || [];
              if (!wmIds.length) { errs.push("approved tx has no warehouseMachineId after approval"); break; }
              bought += wmIds.length; needed -= wmIds.length;
              for (const id of wmIds) newMachines.push({ wmId: id });
              await sleepIn(250 + Math.floor(Math.random() * 350));
            }
            return { ok: needed <= 0 || (bought + adopted) > 0, bought, adopted, remaining: Math.max(0, needed), newMachines, errors: errs.slice(0, 3) };
          }
          if (t === "deal") {
            await ag.rpc("wholesale.client_acceptDealOffer", { offerId: intent.offerId });
            await sleepIn(260);
            return { ok: true };
          }
          if (t === "bid") {
            await ag.rpc("wholesale.client_bidOffer", { offerId: intent.offerId, bidPrice: Number(intent.bidPrice) });
            await sleepIn(260);
            return { ok: true };
          }
          if (t === "marketing") {
            const { T } = ag.team();
            const mk = T.marketing || {};
            const active = valsOf(mk.activeMarketingCampaigns).concat(valsOf(mk.scheduledMarketingCampaigns));
            if (active.some((c) => c && c.rentalId === intent.rentalId && c.productId === intent.productId && c.platform === intent.platform && Math.abs(Number(c.dailyAmount || 0) - Number(intent.dailyAmount)) < 0.01)) {
              return { ok: true, skipped: "already active" };
            }
            const before = new Set(Object.keys(mk.marketingTransactions || {}));
            await ag.rpc("marketing.client_addTxForRetailProductMarketing", {
              rentalId: intent.rentalId, productId: intent.productId, platform: intent.platform, dailyAmount: Number(intent.dailyAmount),
            });
            const tx = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.marketing?.marketingTransactions).find((x) => !before.has(x.id) && x.status === "pending");
            }, 4000);
            if (!tx) return { ok: false, error: "no pending marketing tx" };
            await ag.rpc("marketing.client_approveRetailProductMarketingTx", { transactionId: tx.id });
            await sleepIn(220);
            return { ok: true, tx: tx.id };
          }
          if (t === "allocate_pickup") {
            const allocs = [];
            if (Array.isArray(intent.allocations) && intent.allocations.length) {
              for (const a of intent.allocations) {
                const wh = ag.findRental("warehouse", a.rentalLocKey || null);
                const q = Number(a.quantity);
                if (wh && q > 0) allocs.push({ rentalId: wh.id, quantity: q });
              }
            } else {
              const wh = ag.findRental("warehouse", intent.rentalLocKey || null);
              const q = Number(intent.quantity);
              if (wh && q > 0) allocs.push({ rentalId: wh.id, quantity: q });
            }
            if (!allocs.length) return { ok: false, error: "no warehouse for pickup allocation" };
            await ag.rpc("wholesale.client_allocateForOrderPickup", { orderId: intent.orderId, allocations: allocs });
            await sleepIn(320);
            return { ok: true, count: allocs.length };
          }
          if (t === "allocate_b2b_shipping") {
            const wh = ag.findRental("warehouse", intent.fromLocKey || null);
            if (!wh) return { ok: false, error: "no warehouse" };
            const { T } = ag.team();
            const beforeAlloc = Number(T.wholesale?.orders?.[intent.orderId]?.product?.allocatedQuantity || 0);
            await ag.rpc("shipping.client_allocateWholesaleShippingOrder", {
              transportCompanyId: intent.transportCompanyId, fromRentalId: wh.id, wholesaleOrderId: intent.orderId,
              desiredProductCounts: [{ productId: intent.productId, quantity: Number(intent.quantity) }],
            });
            await sleepIn(700);
            const { T: T2 } = ag.team();
            const oo = T2.wholesale?.orders?.[intent.orderId];
            const afterAlloc = Number(oo?.product?.allocatedQuantity || 0);
            const shp = valsOf(T2.shipping?.shippingOrders).some((x) => x.toWholesaleOrderId === intent.orderId);
            if (afterAlloc > beforeAlloc || shp) return { ok: true, allocNow: afterAlloc };
            return { ok: false, error: "shipping allocation rejected: need full remaining qty in single warehouse", allocNow: afterAlloc };
          }
          if (t === "store_transfer") {
            const wh = ag.findRental("warehouse", intent.fromLocKey || null);
            let dest = ag.findRental("retail", intent.toLocKey || null);
            if (!dest) dest = ag.findRental("warehouse", intent.toLocKey || null);
            if (!wh || !dest) return { ok: false, error: "source/destination rental not active" };
            const products = (intent.products || []).map((x) => ({ productId: x.productId, quantity: Number(x.quantity) })).filter((x) => x.quantity > 0);
            if (!products.length) return { ok: true, skipped: "empty" };
            const { T } = ag.team();
            const beforeTx = new Set(Object.keys(T.shipping?.transactions || {}));
            const beforeOrders = new Set(Object.keys(T.shipping?.shippingOrders || {}));
            await ag.rpc("shipping.client_addTxForShippingOrder", {
              transportCompanyId: intent.transportCompanyId, fromRentalId: wh.id, toRentalId: dest.id, desiredProductCounts: products,
            });
            const tx = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.shipping?.transactions).find((x) => !beforeTx.has(x.id) && x.status === "pending");
            }, 4000);
            if (!tx) return { ok: false, error: "no pending shipping tx" };
            await ag.rpc("shipping.client_approveShippingOrderTx", { transactionId: tx.id });
            const order = await ag.waitFor(() => {
              const { T: T2 } = ag.team();
              return valsOf(T2.shipping?.shippingOrders).find((o) => !beforeOrders.has(o.id) && o.toRentalId === dest.id && o.fromRentalId === wh.id && o.status === "waiting-allocation");
            }, 4500);
            if (!order) return { ok: false, error: "no waiting-allocation shipping order", tx: tx.id };
            await ag.rpc("shipping.client_allocateShippingOrder", { orderId: order.id, allocateProducts: products });
            await sleepIn(320);
            return { ok: true, tx: tx.id, orderId: order.id };
          }
          return { ok: false, error: "unknown intent type " + t };
        } catch (e) {
          return { ok: false, error: String(e && e.message ? e.message : e).slice(0, 280), errors: errs };
        }
      },
    };
    window.__egoAgent = ag;
    return true;
  };
