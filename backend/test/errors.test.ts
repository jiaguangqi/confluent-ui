import assert from "node:assert/strict";
import test from "node:test";
import { AppError, errorPayload } from "../src/shared/errors.js";

test("应用错误返回稳定的中文业务错误结构", () => {
  assert.deepEqual(errorPayload(new AppError(409, "POLICY_PROTECTED", "默认策略不能删除。")), {
    statusCode: 409,
    body: { success: false, code: "POLICY_PROTECTED", message: "默认策略不能删除。", details: {} }
  });
});

test("未知异常不向前端泄露内部信息", () => {
  assert.deepEqual(errorPayload(new Error("database password leaked")), {
    statusCode: 500,
    body: { success: false, code: "INTERNAL_ERROR", message: "服务暂时不可用，请稍后重试。", details: {} }
  });
});
