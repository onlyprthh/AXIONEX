/**
 * `npm run dev:all` — boots the TV relay server and Vite together.
 *
 * Relay on :8787 (its own `npm run dev`, tsx watch) + `vite` on :5173.
 * Both children are killed when this process exits (Ctrl+C / SIGTERM).
 *
 * Proxy note: on networks whose egress forces an HTTP CONNECT proxy (this
 * dev VM), the relay needs TV_PROXY_URL to reach TradingView. If a local
 * proxy answers on 127.0.0.1:18080, it is passed through automatically;
 * otherwise the relay runs direct, exactly like on Render.
 */
import { spawn } from "node:child_process";
import net from "node:net";

const LOCAL_PROXY = { host: "127.0.0.1", port: 18080 };

function proxyReachable() {
  return new Promise((resolve) => {
    const socket = net.connect(LOCAL_PROXY.port, LOCAL_PROXY.host);
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(500, () => done(false));
  });
}

const children = [];
const run = (name, command, args, env) => {
  const child = spawn(command, args, { stdio: "inherit", shell: process.platform === "win32", env });
  children.push(child);
  child.on("exit", (code, signal) => {
    console.log(`[dev:all] ${name} exited (${signal ?? `code ${code}`})`);
    shutdown(signal ? 1 : (code ?? 1));
  });
  return child;
};

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
  setTimeout(() => process.exit(code), 1000).unref();
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

const useProxy = await proxyReachable();
const relayEnv = { ...process.env };
if (useProxy && !relayEnv.TV_PROXY_URL) {
  relayEnv.TV_PROXY_URL = `http://${LOCAL_PROXY.host}:${LOCAL_PROXY.port}`;
  console.log(`[dev:all] local proxy detected — relay will use TV_PROXY_URL=${relayEnv.TV_PROXY_URL}`);
}

run("tv-relay-server", "npm", ["--prefix", "tv-relay-server", "run", "dev"], relayEnv);
run("vite", "npm", ["run", "dev"], process.env);
