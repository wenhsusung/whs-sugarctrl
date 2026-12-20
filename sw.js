/* 穩糖生活 Service Worker（v2.1.4 起）
 * 用途：把 App 頁面快取在裝置上，沒有網路時也能從主畫面開啟。
 * 策略：頁面採「網路優先、離線改用快取」，有網路時一律取得最新版；
 *       GitHub API 等跨網域請求完全不攔截（同步仍直接連 GitHub）。
 * 部署：與 App 的 HTML 檔放在同一個資料夾（例如 GitHub Pages 同一層）。
 */
var CACHE_NAME = "steady-sugar-shell-v1";
var NETWORK_TIMEOUT_MS = 4000;

self.addEventListener("install", function () {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k.indexOf("steady-sugar-shell-") === 0 && k !== CACHE_NAME) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

// 快取鍵去掉 ?v=… 等查詢字串與 #，避免同一頁面存成多份
function cacheKey(url) {
  var u = new URL(url);
  u.search = "";
  u.hash = "";
  return u.href;
}

function fetchWithTimeout(request, ms) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () { if (!done) { done = true; reject(new Error("timeout")); } }, ms);
    fetch(request).then(function (res) {
      if (!done) { done = true; clearTimeout(timer); resolve(res); }
    }, function (err) {
      if (!done) { done = true; clearTimeout(timer); reject(err); }
    });
  });
}

async function fromCache(url) {
  var cache = await caches.open(CACHE_NAME);
  var hit = await cache.match(cacheKey(url), { ignoreSearch: true });
  if (hit) return hit;
  // 主畫面圖示的啟動網址可能與快取的檔名不同（例如 ./ 與 xxx.html），改用最近快取的頁面
  var keys = await cache.keys();
  if (keys.length) return cache.match(keys[keys.length - 1]);
  return null;
}

async function pageNetworkFirst(request) {
  var cache = await caches.open(CACHE_NAME);
  try {
    var res = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
    if (res && res.ok && res.type !== "opaque") {
      await cache.put(cacheKey(request.url), res.clone());
      return res;
    }
    var cached = await fromCache(request.url);
    return cached || res;
  } catch (e) {
    var hit = await fromCache(request.url);
    if (hit) return hit;
    return new Response(
      "<!DOCTYPE html><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
      "<body style='font-family:-apple-system,sans-serif;padding:24px;line-height:1.6'>" +
      "<h3>⚡ 目前沒有網路</h3><p>此裝置尚未快取穩糖生活，請在有網路時開啟一次，之後即可離線使用。</p></body>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // GitHub API 等跨網域請求不攔截
  var accept = req.headers.get("accept") || "";
  if (req.mode === "navigate" || accept.indexOf("text/html") !== -1) {
    event.respondWith(pageNetworkFirst(req));
  }
});

// 頁面第一次開啟時（尚未受 Service Worker 控制）主動要求快取目前頁面
self.addEventListener("message", function (event) {
  var data = event.data || {};
  if (data.type !== "CACHE_PAGE" || !data.url) return;
  var port = event.ports && event.ports[0];
  event.waitUntil((async function () {
    try {
      var u = new URL(data.url);
      if (u.origin !== self.location.origin) throw new Error("網址來源不符");
      var res = await fetch(data.url, { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      var cache = await caches.open(CACHE_NAME);
      await cache.put(cacheKey(data.url), res);
      if (port) port.postMessage({ ok: true });
    } catch (e) {
      // 抓不到最新版時，若已有快取仍視為就緒
      var hit = await fromCache(data.url);
      if (port) port.postMessage(hit ? { ok: true } : { ok: false, error: String((e && e.message) || e) });
    }
  })());
});
