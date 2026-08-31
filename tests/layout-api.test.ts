import { afterEach, describe, expect, it, vi } from "vitest";

import { getStructureLayout } from "../miniprogram/services/api";

describe("户型布局 API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("显式开启单房间无解的部分成功模式", async () => {
    let requestUrl = "";
    let requestMethod = "";

    vi.stubGlobal("wx", {
      getStorageSync: () => ({
        phone_bound: true,
        session_token: "test-session-token",
        user_id: "test-user",
      }),
      request: (options: {
        method: string;
        success: (response: { data: unknown; statusCode: number }) => void;
        url: string;
      }) => {
        requestUrl = options.url;
        requestMethod = options.method;
        options.success({ data: {}, statusCode: 200 });
      },
    });

    await getStructureLayout("snapshot/001");

    expect(requestMethod).toBe("GET");
    expect(requestUrl).toBe(
      "http://127.0.0.1:8001/api/v1/structure-snapshots/snapshot%2F001/layout?allow_partial=true",
    );
  });
});
