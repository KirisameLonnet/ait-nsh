#!/usr/bin/env node
// Serves a packaged NSH web build and captures 390x844 @3x light & dark progressive-blur
// screenshots in headless Chromium via CDP.

import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import path from "node:path";

const [webDir, outDir, prefix = "blur-phone"] = process.argv.slice(2);
if (!webDir || !outDir) {
  console.error("Usage: node web-blur.mjs <webDir> <outDir> [prefix]");
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const CHROME =
  path.join(homedir(), ".cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function startStaticServer(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      let filePath = path.join(dir, urlPath === "/" ? "index.html" : urlPath);
      if (!existsSync(filePath)) filePath = path.join(dir, "index.html");
      const ext = path.extname(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      });
      createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function launchChrome() {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      CHROME,
      [
        "--headless",
        "--no-sandbox",
        "--disable-gpu-sandbox",
        "--remote-debugging-port=0",
        "--window-size=390,844",
        "--force-device-scale-factor=3",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    const onData = (chunk) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) resolve({ proc, browserWsUrl: match[1] });
    };
    proc.stderr.on("data", onData);
    proc.once("exit", (code) => reject(new Error(`chrome exited ${code}: ${stderr}`)));
  });
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = (e) => rej(new Error(`ws error: ${e.message || e}`));
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(`${msg.error.code}: ${msg.error.message}`));
      else res(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ws, send };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { server, port } = await startStaticServer(webDir);
const { proc, browserWsUrl } = await launchChrome();

try {
  const hostPort = new URL(browserWsUrl).port;
  const targets = await fetch(`http://127.0.0.1:${hostPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  const { ws, send } = await connectCdp(pageTarget.webSocketDebuggerUrl);

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  });
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  await send("Page.navigate", { url: `http://127.0.0.1:${port}/` });

  // Wait for app content to render
  const deadline = Date.now() + 25_000;
  let rendered = false;
  while (Date.now() < deadline) {
    const res = await send("Runtime.evaluate", {
      expression: `(() => {
        const text = document.body ? document.body.innerText : "";
        return { len: text.length, hasSummary: text.includes("Summary of adjustments") || text.includes("UI Foundation") };
      })()`,
      returnByValue: true,
    });
    if (res.result?.value?.hasSummary) {
      rendered = true;
      break;
    }
    await sleep(300);
  }
  if (!rendered) {
    const diag = await send("Runtime.evaluate", {
      expression: `JSON.stringify({ title: document.title, body: (document.body?.innerText || "").slice(0, 500), html: (document.body?.innerHTML || "").slice(0, 500) })`,
      returnByValue: true,
    });
    throw new Error(`Web app did not render expected content: ${diag.result?.value}`);
  }

  await sleep(250);

  // Scroll the main timeline container to the middle so dense text passes behind BOTH top bubbles & bottom composer
  const scrollInfo = await send("Runtime.evaluate", {
    expression: `(() => {
      const candidates = Array.from(document.querySelectorAll("*")).filter((el) => {
        const style = getComputedStyle(el);
        return (style.overflowY === "auto" || style.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 80;
      });
      candidates.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
      const target = candidates[0];
      if (!target) return { found: false };
      const mid = Math.round((target.scrollHeight - target.clientHeight) * 0.52);
      target.scrollTop = mid;
      return { found: true, scrollHeight: target.scrollHeight, clientHeight: target.clientHeight, scrollTop: target.scrollTop, count: candidates.length };
    })()`,
    returnByValue: true,
  });
  console.log("scrollInfo:", JSON.stringify(scrollInfo.result?.value));
  await sleep(250);

  for (const scheme of ["light", "dark"]) {
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    await sleep(300);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const outPath = path.join(outDir, `${prefix}-${scheme}.png`);
    writeFileSync(outPath, Buffer.from(data, "base64"));
    console.log("captured:", outPath);
  }

  ws.close();
} finally {
  proc.kill("SIGKILL");
  server.close();
}
