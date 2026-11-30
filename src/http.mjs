/**
 * 模块：GD Painter HTTP 客户端
 * 业务：统一 Bearer 鉴权、JSON/FormData 请求、超时和错误消息。
 * 核心：上游返回非 0 code 或非 2xx 时抛出带状态码的错误，CLI 层据此给 agent 退出码。
 */
export class ApiError extends Error {
  constructor(message, { status = 0, code = 0, payload } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function fetchWithTimeout(url, init, timeoutMs) {
  if (!timeoutMs) return fetch(url, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw new ApiError('请求超时，请稍后重试。', { code: 'TIMEOUT' });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function request(config, method, pathname, { json, body, headers = {}, timeoutMs = 60000 } = {}) {
  const init = {
    method,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      ...headers,
    },
  };
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else if (body !== undefined) {
    init.body = body;
  }

  let response;
  try {
    response = await fetchWithTimeout(`${config.baseUrl}${pathname}`, init, timeoutMs);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(`无法连接 GD Painter：${error instanceof Error ? error.message : String(error)}`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(`服务返回无效响应（HTTP ${response.status}）。`, { status: response.status });
  }
  if (!response.ok || payload?.code !== 0) {
    throw new ApiError(payload?.message || `请求失败（HTTP ${response.status}）。`, {
      status: response.status,
      code: payload?.code || 0,
      payload,
    });
  }
  return payload.data;
}
