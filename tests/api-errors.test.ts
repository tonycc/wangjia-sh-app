import { describe, expect, it } from "vitest";
import { ApiError, getApiErrorCode, getErrorMessage } from "../miniprogram/services/api";

describe("API 错误摘要", () => {
  it("保留结构化错误码和安全提示", () => {
    const error = new ApiError("保存失败", 409, { code: "revision_conflict" });
    expect(getApiErrorCode(error)).toBe("revision_conflict");
    expect(getErrorMessage(error)).toBe("保存失败");
  });
  it("普通错误没有业务错误码", () => {
    expect(getApiErrorCode(new Error("失败"))).toBeNull();
  });
});
