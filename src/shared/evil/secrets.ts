export type ApiSecret = {
  id: string;
  version: string;
  name: string;
  origin: string;
  header: string;
  bearer: boolean;
};

export function validPath(path: string) {
  if (path.length > 1024 || !/^\/(?!\/)[!-~]*$/.test(path) || /[#\\]/.test(path)) return false;
  try {
    const pathname = path.split('?', 1)[0];
    return (
      !/%(?:2f|3f|23|25)/i.test(pathname) &&
      !/(?:^|\/)\.{1,2}(?:\/|$)/.test(decodeURIComponent(pathname)) &&
      !/[\p{Cc}\\]/u.test(decodeURIComponent(path))
    );
  } catch {
    return false;
  }
}

export const secretMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type SecretInput = { id?: string; path?: string; method?: string; body?: unknown };

export function secretPayload(method: string, body?: string) {
  if (!secretMethods.some((item) => item === method))
    throw new Error('Unsupported API request method.');
  if (body === undefined) return;
  if (method === 'GET') throw new Error('GET requests cannot include a body.');
  if (typeof body !== 'string' || new TextEncoder().encode(body).length > 65536)
    throw new Error('Use a JSON request body up to 64 KiB.');
  JSON.parse(body);
}
