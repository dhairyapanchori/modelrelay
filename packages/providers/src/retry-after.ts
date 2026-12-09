export type HeaderBag =
  | Headers
  | { get?(name: string): string | null | undefined }
  | Record<string, string | string[] | undefined>;

function readHeaderValue(headers: HeaderBag | undefined, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }

  if (typeof (headers as { get?: unknown }).get === 'function') {
    const val = (headers as { get(n: string): string | null | undefined }).get(name);
    return typeof val === 'string' ? val : undefined;
  }

  const record = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower) {
      if (typeof value === 'string') {
        return value;
      }
      if (Array.isArray(value) && typeof value[0] === 'string') {
        return value[0];
      }
    }
  }
  return undefined;
}

/**
 * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
 * Returns undefined if missing, negative, or malformed.
 */
export function parseRetryAfterMs(
  headers: HeaderBag | undefined,
  nowMs = Date.now(),
): number | undefined {
  const raw = readHeaderValue(headers, 'retry-after');
  if (!raw) {
    return undefined;
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) {
      return undefined;
    }
    return Math.ceil(seconds * 1000);
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isNaN(parsedDateMs)) {
    return undefined;
  }
  return Math.max(0, parsedDateMs - nowMs);
}
