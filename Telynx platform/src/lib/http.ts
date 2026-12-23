import { errorMessage, logger } from "./logger.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpResult<T> {
  ok: boolean;
  /** 0 when no response arrived, so the outcome is unknown. */
  status: number;
  data: T | null;
  error?: string;
}

export async function requestJson<T>(
  fetchImpl: FetchLike,
  options: {
    service: string;
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
  }
): Promise<HttpResult<T>> {
  const method = options.method ?? "GET";
  const path = new URL(options.url).pathname;

  try {
    const response = await fetchImpl(options.url, {
      method,
      headers: {
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
    const text = await response.text();
    let data: T | null = null;
    try {
      data = text ? (JSON.parse(text) as T) : null;
    } catch {
      data = null;
    }

    if (!response.ok) {
      logger.warn(`${options.service} request failed`, {
        method,
        path,
        status: response.status,
        message: text.slice(0, 300),
      });
      return { ok: false, status: response.status, data, error: text.slice(0, 300) || `HTTP ${response.status}` };
    }
    return { ok: true, status: response.status, data };
  } catch (err) {
    const message = errorMessage(err);
    logger.warn(`${options.service} request error`, { method, path, message });
    return { ok: false, status: 0, data: null, error: message };
  }
}
