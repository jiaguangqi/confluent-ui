import { request } from "node:http";
import { AppError } from "../shared/errors.js";

export type AgentRequest = {
  action: "service-check" | "service-control" | "service-remediate" | "service-config" | "materialize" | "iso-browser-list" | "iso-import-check" | "iso-import-start" | "iso-import-status";
  target: string;
  operation?: "start" | "stop" | "restart" | "disable-dhcp-conflicts";
};

export function createPrivilegedAgentClient(socketPath: string) {
  return {
    execute<T>(payload: AgentRequest): Promise<T> {
      const body = JSON.stringify(payload);
      return new Promise<T>((resolve, reject) => {
        const outgoing = request({
          socketPath,
          path: "/execute",
          method: "POST",
          headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
          timeout: payload.action === "materialize" || payload.action === "service-config" ? 190_000 : payload.action === "iso-import-check" ? 130_000 : 30_000
        }, (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => { if (text.length < 1024 * 1024) text += chunk; });
          response.on("end", () => {
            let value: { success?: boolean; message?: string } & Record<string, unknown>;
            try { value = JSON.parse(text || "{}"); }
            catch { reject(new AppError(502, "PRIVILEGED_AGENT_INVALID_RESPONSE", "特权代理返回了无法识别的响应。")); return; }
            if ((response.statusCode || 500) >= 400 || value.success === false) {
              reject(new AppError(502, "PRIVILEGED_AGENT_FAILED", String(value.message || "特权代理执行失败。")));
              return;
            }
            resolve(value as T);
          });
        });
        outgoing.on("timeout", () => outgoing.destroy(new Error("特权代理执行超时。")));
        outgoing.on("error", (error) => reject(new AppError(503, "PRIVILEGED_AGENT_UNAVAILABLE", error.message === "特权代理执行超时。" ? error.message : "特权代理暂时不可用。")));
        outgoing.end(body);
      });
    }
  };
}
