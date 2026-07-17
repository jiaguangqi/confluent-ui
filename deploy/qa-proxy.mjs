import { createServer } from "node:http";
import { request } from "node:https";

const listenPort = Number(process.env.QA_PROXY_PORT || 44175);
const upstreamPort = Number(process.env.QA_UPSTREAM_PORT || 44174);
const adminPassword = process.env.QA_ADMIN_PASSWORD || "";

function qaLogin(outgoing) {
  if (!adminPassword) {
    outgoing.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    outgoing.end("QA_ADMIN_PASSWORD 未配置");
    return;
  }
  const body = JSON.stringify({ account: "admin", password: adminPassword });
  const upstream = request({
    hostname: "127.0.0.1",
    port: upstreamPort,
    path: "/api/v2/auth/login",
    method: "POST",
    headers: { host: "192.0.2.10:4174", "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    rejectUnauthorized: false
  }, (response) => {
    response.resume();
    const cookies = (response.headers["set-cookie"] || []).map((value) => value.replace(/;\s*Secure/gi, ""));
    outgoing.writeHead(response.statusCode === 200 ? 302 : 502, { location: "/", "set-cookie": cookies });
    outgoing.end();
  });
  upstream.on("error", () => { outgoing.writeHead(502); outgoing.end(); });
  upstream.end(body);
}

createServer((incoming, outgoing) => {
  if (incoming.url === "/__qa_login") {
    qaLogin(outgoing);
    return;
  }
  const upstream = request({
    hostname: "127.0.0.1",
    port: upstreamPort,
    path: incoming.url,
    method: incoming.method,
    headers: { ...incoming.headers, host: "192.0.2.10:4174" },
    rejectUnauthorized: false
  }, (response) => {
    const headers = { ...response.headers };
    if (headers["set-cookie"]) headers["set-cookie"] = headers["set-cookie"].map((value) => value.replace(/;\s*Secure/gi, ""));
    outgoing.writeHead(response.statusCode || 502, headers);
    response.pipe(outgoing);
  });
  upstream.on("error", () => {
    if (!outgoing.headersSent) outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    outgoing.end("测试代理无法连接远端 HTTPS 服务");
  });
  incoming.pipe(upstream);
}).listen(listenPort, "127.0.0.1", () => {
  console.log(`QA proxy listening on http://127.0.0.1:${listenPort}`);
});
