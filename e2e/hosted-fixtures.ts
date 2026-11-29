import type { BrowserContext, Page, WebSocketRoute } from "@playwright/test";

export const fixtureAuthHost = "https://nexus-fixture.example";
export const chartRoute = "/chart/?symbol=BYBIT%3ABTCUSDT&interval=5";
export const fixtureOwnerId = "7d25ea41-6e15-4047-b12c-6aa4f4e17dd7";
const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const now = Math.floor(Date.now() / 1000);
const rows = new Map<string, unknown[]>();

export async function mockHosted(context: BrowserContext, origin: string, owner = true, expired = false) {
  const hostname = new URL(origin).hostname;
  if (hostname !== "127.0.0.1" && hostname !== "localhost") throw new Error("Hosted fixtures require a local build");

  let user = {
    id: fixtureOwnerId,
    email: "cyberproggrame@gmail.com",
    app_metadata: { nexus_owner: owner },
    user_metadata: { full_name: "Fixture Owner", workstation_avatar: "graphite", nexus_owner: true },
  };
  function session(expires: number) {
    const payload = Buffer.from(JSON.stringify({ sub: user.id, exp: expires })).toString("base64url");
    return { user, access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.fixture`, refresh_token: "local-fixture-only",
      expires_at: expires, expires_in: 3600, token_type: "bearer" };
  }
  await context.addInitScript(({ origin, session }) => {
    if (location.origin !== origin || localStorage.getItem("fixture-initialized")) return;
    localStorage.setItem("sb-nexus-fixture-auth-token", JSON.stringify(session));
    localStorage.setItem("fixture-initialized", "yes");
  }, { origin, session: session(now + (expired ? -60 : 3600)) });

  let refreshes = 0;
  let writable = true;
  const writes: Array<{ path: string; body: unknown }> = [];
  const remote = new Map<string, Record<string, unknown>>();
  const watchlists = new Map<string, Record<string, unknown>>();
  let watchlistSequence = 0;
  await context.route(`${fixtureAuthHost}/**`, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path.endsWith("/token")) {
      refreshes++;
      return route.fulfill({ json: session(now + 3600), headers });
    }
    if (path.endsWith("/user")) return route.fulfill({ json: user, headers });
    if (request.method() !== "GET" && path.startsWith("/rest/v1/")) {
      let body: unknown;
      try { body = request.postDataJSON(); } catch { body = null; }
      writes.push({ path, body });
      if (!writable) return route.fulfill({ status: 503, json: { message: "Fixture temporarily unavailable" }, headers });
      if (path.endsWith("/watchlists") && Array.isArray(body)) {
        for (const row of body) {
          const key = `${row.user_id}:${row.name}`;
          const previous = watchlists.get(key);
          const id = previous?.id ?? row.id ?? `aaaaaaaa-aaaa-4aaa-8aaa-${String(++watchlistSequence).padStart(12, "0")}`;
          watchlists.set(key, { ...previous, ...row, id });
        }
        return route.fulfill({ json: body, headers });
      }
      if (path.endsWith("/drawings") && Array.isArray(body)) {
        for (const row of body) remote.set(`${row.user_id}:${row.symbol}:${row.drawing_id}`, row);
        return route.fulfill({ json: body, headers });
      }
      return route.fulfill({ json: Array.isArray(body) ? body : [], headers });
    }
    const filters = new URL(request.url()).searchParams;
    const requestedSymbol = filters.get("symbol")?.slice(3);
    const requestedOwner = filters.get("user_id")?.slice(3);
    const drawings = [...remote.values()].filter(row => row.symbol === requestedSymbol && row.user_id === requestedOwner);
    const lists = [...watchlists.values()].filter(row => row.user_id === requestedOwner);
    return route.fulfill({ json: path.endsWith("/drawings") ? drawings : path.endsWith("/watchlists") ? lists : [], headers });
  });
  await context.route("https://api.bybit.com/**", async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const q = url.searchParams;
    let list: unknown[] = [];
    if (p.endsWith("instruments-info")) list = symbols.map(symbol => ({
      symbol, status: "Trading", baseCoin: symbol.slice(0, -4), quoteCoin: "USDT", priceFilter: { tickSize: "0.01" },
    }));
    if (p.endsWith("/tickers")) list = symbols.map(symbol => ({
      symbol, lastPrice: "60120", prevPrice24h: "59500", highPrice24h: "61300", lowPrice24h: "59000", price24hPcnt: "0.0104", volume24h: "5000",
    }));
    if (p.endsWith("kline")) {
      const interval = q.get("interval");
      const step = interval === "D" ? 86400 : Number(interval || 5) * 60;
      const end = Math.floor(Math.min(now, Number(q.get("end") || Infinity) / 1000) / step) * step;
      const count = Math.min(700, Number(q.get("limit") || 700));
      const key = [step, end, count, p.includes("-price-")].join(":");
      list = rows.get(key) ?? Array.from({ length: count }, (_, index) => {
        const time = end - index * step;
        const price = 60000 + Math.sin(time / step * 0.125) * 420 + Math.cos(time / step * 0.045) * 280;
        const close = price + Math.sin(time / step * 0.91) * 88;
        const values = [time * 1000, price, Math.max(price, close) + 35, Math.min(price, close) - 32, close];
        if (!p.includes("-price-")) values.push(100 + time / step % 97);
        return values.map(String);
      });
      rows.set(key, list);
    }
    return route.fulfill({ json: { retCode: 0, result: { list } }, headers: { "access-control-allow-origin": "*" } });
  });
  const clients = new Map<WebSocketRoute, Set<string>>();
  function send(ws: WebSocketRoute, topic: string, price: number, time: number) {
    ws.send(JSON.stringify({
      topic, ts: time,
      data: topic.startsWith("publicTrade") ? [{ T: time, p: String(price) }] : { markPrice: String(price), indexPrice: String(price) },
    }));
  }
  await context.routeWebSocket("wss://stream.bybit.com/**", ws => {
    const topics = new Set<string>();
    clients.set(ws, topics);
    ws.onClose(() => clients.delete(ws));
    ws.onMessage(raw => {
      const message = JSON.parse(String(raw)) as { op: string; args?: string[] };
      for (const topic of message.args ?? []) {
        if (message.op === "unsubscribe") topics.delete(topic);
        if (message.op === "subscribe") {
          topics.add(topic);
          send(ws, topic, 60120, Date.now());
        }
      }
    });
  });
  return {
    refreshes: () => refreshes,
    writes,
    savedDrawings: () => [...remote.values()],
    setWritable(value: boolean) { writable = value; },
    setServerOwner(value: boolean) { user = { ...user, app_metadata: { nexus_owner: value } }; },
    async switchOwner(page: Page, id: string) {
      user = { ...user, id };
      await page.evaluate(next => {
        const key = "sb-nexus-fixture-auth-token";
        localStorage.setItem(key, JSON.stringify(next));
        const channel = new BroadcastChannel(key);
        channel.postMessage({ event: "SIGNED_IN", session: next });
        channel.close();
      }, session(Math.floor(Date.now() / 1000) + 3600));
    },
    closeConnection() { for (const ws of clients.keys()) ws.close({ code: 1012 }); },
    emitTick(price: number, time = Date.now()) {
      for (const [ws, topics] of clients) for (const topic of topics) send(ws, topic, price, time);
    },
  };
}

export async function openHosted(page: Page, url = chartRoute) {
  await page.goto(url);
  await page.locator(".nexus-shell").waitFor();
  await page.locator(".nexus-startup").waitFor({ state: "hidden" });
  await page.locator(".nexus-chart-surface canvas").first().waitFor();
}
