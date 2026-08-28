import { describe, expect, it } from "vitest";

import {
  ApiError,
  isLayoutSolverError,
} from "../miniprogram/services/api";

describe("isLayoutSolverError", () => {
  it.each([
    "LAYOUT_SOLVER_TIMEOUT",
    "LAYOUT_SOLVER_INFEASIBLE",
    "LAYOUT_GEOMETRY_INVALID",
    "LAYOUT_GEOMETRY_VALIDATION_FAILED",
  ])("识别求解器结构化错误 %s", (code) => {
    const error = new ApiError("家具布局生成失败", code.endsWith("TIMEOUT") ? 503 : 422, {
      code,
      message: "家具布局生成失败",
      retryable: code === "LAYOUT_SOLVER_TIMEOUT",
      room_id: "room-1",
    });

    expect(isLayoutSolverError(error)).toBe(true);
  });

  it("拒绝缺少契约必填字段的伪求解器错误", () => {
    const error = new ApiError("家具布局生成失败", 422, {
      code: "LAYOUT_SOLVER_TIMEOUT",
    });

    expect(isLayoutSolverError(error)).toBe(false);
  });

  it("不把普通布局越界校验误判为求解器失败", () => {
    const error = new ApiError("家具需摆放在房间内", 422, {
      violations: [{ kind: "out_of_bounds" }],
    });

    expect(isLayoutSolverError(error)).toBe(false);
  });
});
