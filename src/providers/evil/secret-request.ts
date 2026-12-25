import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { validPath, secretPayload } from '../../shared/evil/secrets.ts';
import type { SecretRequest } from '../../ports/evil/secret-request.ts';
import { isPublicHttpUrl } from '../../shared/public-address.ts';
import { isPublicAddress, publicLookup } from '../agent-browser/network.ts';

const maxBytes = 256 * 1024;

function sanitized(data: unknown, value: string, credential: string) {
  const variants = new Set([value]);
  for (const raw of new Set([value, credential])) {
    const bytes = Buffer.from(raw);
    variants.add(bytes.toString('base64').replace(/=+$/, ''));
    variants.add(bytes.toString('base64url'));
    variants.add(bytes.toString('hex'));
    variants.add(bytes.toString('hex').toUpperCase());
  }
  function echoes(text: string) {
    for (let i = 0; i < 4; i++) {
      for (const variant of variants) if (text.includes(variant)) return true;
      if (!/\+|%[\da-f]{2}/i.test(text)) return false;
      text = text
        .replaceAll('+', ' ')
        .replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    return true;
  }
  function clean(item: unknown, depth: number): unknown {
    if (depth > 48) throw new Error();
    if (Array.isArray(item)) return item.map((entry) => clean(entry, depth + 1));
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item)
          .filter(([key]) => !echoes(key))
          .map(([key, entry]) => [key, clean(entry, depth + 1)]),
      );
    }
    return echoes(String(item)) ? '[redacted]' : item;
  }
  return clean(data, 0);
}

class RequestError extends Error {}

async function readJson(response: IncomingMessage, value: string, credential: string) {
  const status = response.statusCode;
  if (!status || status < 200 || status >= 600)
    throw new RequestError('Invalid API response status.');
  const fail = (reason: string) => new RequestError('API request (HTTP ' + status + '): ' + reason);
  if (status >= 300 && status < 400) throw fail('Redirects are blocked.');
  if (status === 204 || status === 205 || response.headers['content-length'] === '0')
    return { status, data: null };
  if (
    !/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(response.headers['content-type'] ?? '') ||
    (response.headers['content-encoding'] ?? 'identity') !== 'identity'
  )
    throw fail('Expected uncompressed JSON.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxBytes) throw fail('JSON response is too large.');
    chunks.push(chunk);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    return { status, data: sanitized(JSON.parse(text), value, credential) };
  } catch {
    throw fail('Invalid or excessively nested JSON.');
  }
}

export const requestWithSecret: SecretRequest = async (
  { origin, header, bearer },
  value,
  path,
  signal,
  method = 'GET',
  body,
) => {
  secretPayload(method, body);
  const target = isPublicHttpUrl(origin);
  if (
    !target.ok ||
    target.url.protocol !== 'https:' ||
    target.url.origin !== origin ||
    target.url.port ||
    (isIP(target.host) && !isPublicAddress(target.host))
  )
    throw new Error('API request requires a public HTTPS origin.');
  if (!validPath(path)) throw new Error('Invalid API request path.');
  if (
    (!/^authorization$/i.test(header) &&
      (bearer || !/^x-(?:[a-z0-9]+-)*(?:key|token)$/i.test(header))) ||
    !value ||
    value.length > 8192 ||
    !/^[ -~]+$/.test(value) ||
    value.trim() !== value
  )
    throw new Error('Invalid API credential header.');
  const credential = bearer ? 'Bearer ' + value : value;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let response: IncomingMessage | undefined;
  try {
    deadline.throwIfAborted();
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      https
        .request(
          target.url,
          {
            path,
            method,
            agent: false,
            rejectUnauthorized: true,
            lookup: publicLookup(),
            signal: deadline,
            headers: {
              Accept: 'application/json',
              'Accept-Encoding': 'identity',
              ...(body === undefined
                ? {}
                : {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body),
                  }),
              [header]: credential,
            },
          },
          resolve,
        )
        .on('error', reject)
        .end(body);
    });
    return await readJson(response, value, credential);
  } catch (error) {
    if (deadline.aborted)
      throw new Error(signal.aborted ? 'API request cancelled.' : 'API request timed out.');
    if (error instanceof RequestError) throw error;
    if (error instanceof Error && error.message === 'Private network destinations are blocked.')
      throw new Error(error.message);
    const code = (error as NodeJS.ErrnoException)?.code;
    const reason =
      code &&
      [
        'ENOTFOUND',
        'ECONNREFUSED',
        'ECONNRESET',
        'ETIMEDOUT',
        'EAI_AGAIN',
        'CERT_HAS_EXPIRED',
        'ERR_TLS_CERT_ALTNAME_INVALID',
      ].includes(code)
        ? code
        : 'network or TLS error';
    throw new Error('API request failed: ' + reason + '.');
  } finally {
    response?.destroy();
  }
};
