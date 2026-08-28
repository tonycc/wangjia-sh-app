#!/usr/bin/env node
/**
 * 设计资产 COS 直传自检（CORS + 可选端到端预签名 PUT）。
 *
 * 默认只执行只读的 COS CORS 预检，不创建对象或上传意图。
 * 显式允许写探针后：匿名 PUT 基线；有 token 时再创建 upload intent 并校验预签名。
 *
 * 用法：
 *   node scripts/check-design-asset-upload.mjs
 *   DESIGN_ASSET_UPLOAD_CHECK_ALLOW_WRITE=1 \
 *     node scripts/check-design-asset-upload.mjs
 *   DESIGN_ASSET_UPLOAD_CHECK_TOKEN='Bearer …' \
 *     DESIGN_ASSET_ID='…' DESIGN_ASSET_VERSION_ID='…' \
 *     DESIGN_ASSET_UPLOAD_CHECK_ALLOW_WRITE=1 \
 *     DESIGN_ASSET_UPLOAD_CHECK_DISPOSABLE=1 \
 *     node scripts/check-design-asset-upload.mjs
 */

const API_BASE = process.env.API_BASE_URL ?? "https://gzzyai.com";
const COS_HOST =
  process.env.COS_HOST ?? "wangjia-models-1255807932.cos.ap-guangzhou.myqcloud.com";
const ORIGIN = process.env.UPLOAD_ORIGIN ?? "https://gzzyai.com";
const TOKEN = process.env.DESIGN_ASSET_UPLOAD_CHECK_TOKEN ?? "";
const REFRESH_TOKEN = process.env.DESIGN_ASSET_UPLOAD_REFRESH_TOKEN ?? "";
const ASSET_ID = process.env.DESIGN_ASSET_ID ?? "";
const VERSION_ID = process.env.DESIGN_ASSET_VERSION_ID ?? "";
const ALLOW_WRITE_PROBE = process.env.DESIGN_ASSET_UPLOAD_CHECK_ALLOW_WRITE === "1";
const DISPOSABLE_TARGET = process.env.DESIGN_ASSET_UPLOAD_CHECK_DISPOSABLE === "1";

const results = [];

function decodeJwtExp(token) {
  const bare = token.replace(/^Bearer\s+/i, "").trim();
  const parts = bare.split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const payload = parts[1] + "=".repeat((4 - (parts[1].length % 4)) % 4);
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof data.exp === "number" ? data.exp : null;
  } catch {
    return null;
  }
}

async function resolveAccessToken() {
  if (TOKEN) {
    assertTokenFresh(TOKEN);
    return TOKEN.replace(/^Bearer\s+/i, "").trim();
  }
  if (!REFRESH_TOKEN) {
    return null;
  }
  const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: REFRESH_TOKEN }),
  });
  const body = await readBody(response);
  if (!response.ok) {
    throw new Error(`refresh_token 换票失败 (${response.status}): ${body}`);
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error(
      `refresh 响应不是合法 JSON (status=${response.status}, len=${body.length}): ${body.slice(0, 200)}`,
    );
  }
  if (!data.access_token) {
    throw new Error(`refresh 响应缺少 access_token: ${body}`);
  }
  pass("refresh_token 换票", `expires_in=${data.expires_in ?? "?"}s`);
  return data.access_token;
}

function assertTokenFresh(token) {
  const exp = decodeJwtExp(token);
  if (exp === null) {
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  if (now >= exp) {
    const expiredAt = new Date(exp * 1000).toISOString();
    throw new Error(
      `access_token 已过期（exp=${expiredAt}）。请换新的 access_token，或改传 DESIGN_ASSET_UPLOAD_REFRESH_TOKEN。`,
    );
  }
  const remaining = exp - now;
  if (remaining < 120) {
    warn("token 即将过期", `剩余 ${remaining}s，建议刷新后再测`);
  }
}

function pass(name, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`✅ ${name}${detail ? `: ${detail}` : ""}`);
}

function fail(name, detail = "") {
  results.push({ ok: false, name, detail });
  console.log(`❌ ${name}${detail ? `: ${detail}` : ""}`);
}

function warn(name, detail = "") {
  results.push({ ok: null, name, detail });
  console.log(`⚠️  ${name}${detail ? `: ${detail}` : ""}`);
}

async function readBody(response) {
  return response.text();
}

function previewBody(text, max = 240) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function parseCosCode(body) {
  const code = body.match(/<Code>([^<]+)<\/Code>/);
  const message = body.match(/<Message>([^<]+)<\/Message>/);
  return {
    code: code?.[1] ?? null,
    message: message?.[1] ?? null,
  };
}

async function optionsPreflight(requestHeaders) {
  const url = `https://${COS_HOST}/`;
  const headers = {
    Origin: ORIGIN,
    "Access-Control-Request-Method": "PUT",
  };
  if (requestHeaders) {
    headers["Access-Control-Request-Headers"] = requestHeaders;
  }
  const response = await fetch(url, { method: "OPTIONS", headers });
  const allowOrigin = response.headers.get("access-control-allow-origin");
  const allowHeaders = response.headers.get("access-control-allow-headers");
  const allowMethods = response.headers.get("access-control-allow-methods");
  const body = response.status >= 400 ? await readBody(response) : "";
  return {
    status: response.status,
    allowOrigin,
    allowHeaders,
    allowMethods,
    body,
  };
}

async function checkCors() {
  console.log("\n## 1. COS CORS 预检\n");

  const baseline = await optionsPreflight(null);
  if (baseline.status === 200 && baseline.allowOrigin === ORIGIN) {
    pass("预检（无自定义头）", `200, Allow-Origin=${baseline.allowOrigin}`);
  } else {
    fail("预检（无自定义头）", `status=${baseline.status}, body=${baseline.body}`);
  }

  const uploadHeaders = "content-type,x-amz-meta-upload-intent-id";
  const upload = await optionsPreflight(uploadHeaders);
  if (upload.status === 200 && upload.allowOrigin === ORIGIN) {
    const coversContentType = /content-type/i.test(upload.allowHeaders ?? "");
    const coversMeta = /x-amz-meta-upload-intent-id/i.test(upload.allowHeaders ?? "");
    if (coversContentType && coversMeta) {
      pass("预检（上传头）", `200, Allow-Headers=${upload.allowHeaders}`);
    } else {
      fail(
        "预检（上传头）",
        `200 但未放行必要头: Allow-Headers=${upload.allowHeaders}`,
      );
    }
  } else {
    fail(
      "预检（上传头）",
      `status=${upload.status}, Allow-Origin=${upload.allowOrigin}, body=${upload.body}`,
    );
  }

  if (!/\bPUT\b/i.test(upload.allowMethods ?? baseline.allowMethods ?? "")) {
    fail("Allow-Methods 含 PUT", upload.allowMethods ?? "(缺失)");
  } else {
    pass("Allow-Methods 含 PUT", upload.allowMethods ?? baseline.allowMethods);
  }
}

async function checkUnsignedPut() {
  console.log("\n## 2. 匿名 PUT 基线（预期 403 AccessDenied）\n");

  if (!ALLOW_WRITE_PROBE) {
    warn(
      "跳过匿名 PUT",
      "默认只读；如需写探针，请显式设置 DESIGN_ASSET_UPLOAD_CHECK_ALLOW_WRITE=1",
    );
    return;
  }

  const probeId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const path =
    `/design-assets/system_default/self-check/source-staging/probe-${probeId}.zip`;
  const url = `https://${COS_HOST}${path}`;
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      Origin: ORIGIN,
      "Content-Type": "application/zip",
      "x-amz-meta-upload-intent-id": "self-check-probe",
    },
    body: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
  });
  const body = await readBody(response);
  const { code } = parseCosCode(body);
  const corsOrigin = response.headers.get("access-control-allow-origin");

  if (response.status === 403 && code === "AccessDenied") {
    pass("匿名 PUT 返回 AccessDenied", "说明桶可达，403 需靠预签名而非 CORS");
  } else if (response.ok) {
    fail("匿名 PUT 被错误放行", `status=${response.status}, path=${path}`);
    const cleanup = await fetch(url, { method: "DELETE" });
    if (cleanup.ok || cleanup.status === 404) {
      pass("清理匿名写探针", `status=${cleanup.status}, path=${path}`);
    } else {
      fail(
        "清理匿名写探针失败",
        `status=${cleanup.status}, path=${path}，请立即人工删除`,
      );
    }
  } else {
    warn(
      "匿名 PUT 异常响应",
      `status=${response.status}, code=${code}, body=${body}`,
    );
  }

  if (corsOrigin === ORIGIN) {
    pass("PUT 响应携带 CORS 头", `Allow-Origin=${corsOrigin}`);
  } else {
    fail("PUT 响应缺少 CORS 头", `Allow-Origin=${corsOrigin ?? "(缺失)"}`);
  }
}

async function createUploadIntent(accessToken) {
  const url = `${API_BASE}/api/v1/admin/design-assets/${encodeURIComponent(ASSET_ID)}/versions/${encodeURIComponent(VERSION_ID)}/source-upload-intents`;
  const payload = {
    file_name: `self-check-probe-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.zip`,
    mime_type: "application/zip",
    byte_size: 4,
    idempotency_key: `self-check-${Date.now()}`,
  };
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await readBody(response);
  if (!response.ok) {
    throw new Error(`创建 upload intent 失败 (${response.status}): ${body}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(
      `upload intent 响应不是合法 JSON (status=${response.status}, len=${body.length}): ${body.slice(0, 240)}`,
    );
  }
  return parsed;
}

async function putWithHeaders(uploadUrl, headers, body, label) {
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { ...headers, Origin: ORIGIN },
    body,
  });
  const text = await readBody(response);
  const { code, message } = parseCosCode(text);
  return { label, status: response.status, code, message, body: text, etag: response.headers.get("etag") };
}

async function checkSignedUpload() {
  console.log("\n## 3. 预签名 PUT 端到端（需管理员 token）\n");

  if (!ALLOW_WRITE_PROBE) {
    warn(
      "跳过端到端",
      "默认只读；写入测试需显式设置 DESIGN_ASSET_UPLOAD_CHECK_ALLOW_WRITE=1",
    );
    return;
  }

  if ((!TOKEN && !REFRESH_TOKEN) || !ASSET_ID || !VERSION_ID) {
    warn(
      "跳过端到端",
      "设置 DESIGN_ASSET_UPLOAD_CHECK_TOKEN 或 DESIGN_ASSET_UPLOAD_REFRESH_TOKEN，以及 DESIGN_ASSET_ID、DESIGN_ASSET_VERSION_ID",
    );
    return;
  }
  if (!DISPOSABLE_TARGET) {
    fail(
      "拒绝写入非一次性版本",
      "请使用专用测试资产版本，并设置 DESIGN_ASSET_UPLOAD_CHECK_DISPOSABLE=1",
    );
    return;
  }

  let accessToken;
  try {
    accessToken = await resolveAccessToken();
    if (!accessToken) {
      fail("鉴权", "未提供有效 token");
      return;
    }
  } catch (error) {
    fail("鉴权", error.message);
    return;
  }

  let intent;
  try {
    intent = await createUploadIntent(accessToken);
    pass("创建 source-upload-intent", `id=${intent.id}`);
  } catch (error) {
    fail("创建 source-upload-intent", error.message);
    return;
  }

  if (!intent.upload_url) {
    fail("upload_url 为空", JSON.stringify(intent));
    return;
  }

  const requiredHeaders = intent.required_headers ?? {};
  console.log("   required_headers:", JSON.stringify(requiredHeaders));

  const probeBody = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
  const cases = [];

  cases.push(
    await putWithHeaders(intent.upload_url, requiredHeaders, probeBody, "按 required_headers"),
  );

  const wrongType = { ...requiredHeaders };
  if (wrongType["Content-Type"]) {
    wrongType["Content-Type"] = "application/octet-stream";
  } else if (wrongType["content-type"]) {
    wrongType["content-type"] = "application/octet-stream";
  }
  cases.push(
    await putWithHeaders(intent.upload_url, wrongType, probeBody, "错误 Content-Type（应对照失败）"),
  );

  for (const item of cases) {
    if (item.label.startsWith("按 required_headers")) {
      if (item.status >= 200 && item.status < 300) {
        pass(item.label, `status=${item.status}, ETag=${item.etag ?? "(无)"}`);
      } else {
        fail(
          item.label,
          `status=${item.status}, code=${item.code}, message=${item.message}`,
        );
      }
    } else if (item.status === 403) {
      pass(`${item.label} 确认为 403`, `code=${item.code ?? "AccessDenied"}`);
    } else {
      warn(item.label, `status=${item.status}, code=${item.code}`);
    }
  }

  if (cases[0].status >= 200 && cases[0].status < 300 && cases[1].status === 403) {
    pass(
      "结论",
      "COS 与预签名正常；前端 403 多半是 Content-Type 未使用 required_headers",
    );
  } else if (cases[0].status === 403) {
    const c = cases[0].code ?? "unknown";
    if (c === "SignatureDoesNotMatch") {
      fail("结论", "后端签名与 required_headers 不一致，需查平台 presign 逻辑");
    } else if (c === "AccessDenied") {
      fail("结论", "CAM/桶策略拒绝 PutObject，需查子账号权限");
    } else {
      fail("结论", `预签名 PUT 403: ${c}`);
    }
  }
}

async function main() {
  console.log("设计资产 COS 上传自检");
  console.log(`API: ${API_BASE}`);
  console.log(`COS: ${COS_HOST}`);
  console.log(`Origin: ${ORIGIN}`);
  console.log(`写探针: ${ALLOW_WRITE_PROBE ? "已显式启用" : "关闭（默认只读）"}`);

  await checkCors();
  await checkUnsignedPut();
  await checkSignedUpload();

  const failed = results.filter((item) => item.ok === false).length;
  const passed = results.filter((item) => item.ok === true).length;
  const skipped = results.filter((item) => item.ok === null).length;

  console.log("\n---");
  console.log(`通过 ${passed}，失败 ${failed}，跳过/提示 ${skipped}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
