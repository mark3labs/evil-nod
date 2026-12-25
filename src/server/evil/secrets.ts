import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { ApiSecret } from '../../shared/evil/secrets.ts';
import { isPublicHttpUrl } from '../../shared/public-address.ts';
import { transaction } from '../transaction.ts';
import { verifyVaultKey } from '../vault.ts';
import type { CredentialKeyStore } from '../../ports/key-store.ts';
import { openVaultValue, sealVaultValue } from '../vault-crypto.ts';
import { apiSecretBinding } from './secret-binding.ts';

const path = '/api/evil/secrets';
const target = z.strictObject({ version: z.uuid() });
const fields = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u),
  origin: z
    .string()
    .max(2048)
    .regex(/^https:\/\/[^\s\\/@?#%]+\/?$/i)
    .refine((s) => {
      const target = isPublicHttpUrl(s);
      return target.ok && !target.url.port;
    })
    .transform((s) => new URL(s).origin),
  header: z
    .string()
    .max(100)
    .regex(/^(?:Authorization|X-(?:[a-z0-9]+-)*(?:key|token))$/i),
  bearer: z.boolean(),
  value: z
    .string()
    .min(1)
    .max(8192)
    .regex(/^[!-~](?:[ -~]*[!-~])?$/),
});
const edit = fields.partial({ value: true }).extend(target.shape);

function failure(message: string, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    if (field === 'origin')
      throw failure(
        'Enter a public HTTPS origin on port 443 without credentials, path, query or fragment.',
      );
    if (field === 'header')
      throw failure('Use Authorization or an X- header ending in -Key or -Token.');
    if (field === 'value')
      throw failure('Enter a nonempty printable ASCII header value without surrounding spaces.');
    throw failure('Check the API secret name, version and settings.');
  }
  return result.data;
}

export async function createApiSecrets(
  pool: Pool,
  ownerId: string,
  key: Buffer | CredentialKeyStore,
) {
  if (Buffer.isBuffer(key)) await verifyVaultKey(pool, key);
  const getKey = () => (Buffer.isBuffer(key) ? key : key.getKey());
  await pool.query(
    `CREATE TABLE IF NOT EXISTS evil_api_secrets (
      owner_id text NOT NULL, id uuid NOT NULL, version uuid NOT NULL, name text NOT NULL,
      origin text NOT NULL, header text NOT NULL, bearer boolean NOT NULL, ciphertext text NOT NULL,
      PRIMARY KEY(owner_id,id)
    );
    CREATE TABLE IF NOT EXISTS evil_api_secret_history (
      owner_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, name text NOT NULL,
      event text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(owner_id,id)
    )`,
  );

  async function list(): Promise<ApiSecret[]> {
    return (
      await pool.query<ApiSecret>(
        'SELECT id,version,name,origin,header,bearer FROM evil_api_secrets WHERE owner_id=$1 ORDER BY name,id',
        [ownerId],
      )
    ).rows;
  }

  async function record(client: PoolClient, name: string, event: string) {
    await client.query(
      'INSERT INTO evil_api_secret_history(owner_id,name,event) VALUES($1,$2,$3)',
      [ownerId, name, event],
    );
  }

  async function current(client: PoolClient, id: string, version: string) {
    const { rows } = await client.query<ApiSecret & { ciphertext: string }>(
      'SELECT id,version,name,origin,header,bearer,ciphertext FROM evil_api_secrets WHERE owner_id=$1 AND id=$2 AND version=$3 FOR UPDATE',
      [ownerId, parse(z.uuid(), id), parse(z.uuid(), version)],
    );
    if (!rows[0])
      throw failure('The API secret changed or was removed. Reload before continuing.', 409);
    const { ciphertext, ...secret } = rows[0];
    return {
      secret,
      value: openVaultValue(await getKey(), apiSecretBinding(ownerId, secret), ciphertext),
    };
  }

  async function claim(client: PoolClient, id: string, version: string) {
    const result = await current(client, id, version);
    await record(client, result.secret.name, 'request attempted');
    return result;
  }

  async function save(data: z.infer<typeof fields> | (z.infer<typeof edit> & { id: string })) {
    const id = 'id' in data ? data.id.toLowerCase() : undefined;
    const { name, origin, header, bearer } = data;
    if (bearer && header.toLowerCase() !== 'authorization')
      throw failure('Bearer requires Authorization.');
    const secret = { id: id ?? randomUUID(), version: randomUUID(), name, origin, header, bearer };
    return transaction(async (client) => {
      let value = data.value;
      if ('id' in data) {
        const previous = await current(client, data.id, data.version);
        if (value === undefined) {
          if (previous.secret.origin !== origin || previous.secret.header !== header)
            throw failure('Enter the value again to change the destination or header.');
          value = previous.value;
        }
      }
      if (!value) throw failure('Enter an API secret value.');
      const ciphertext = sealVaultValue(await getKey(), apiSecretBinding(ownerId, secret), value);
      await client.query(
        id === undefined
          ? 'INSERT INTO evil_api_secrets(owner_id,id,version,name,origin,header,bearer,ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8)'
          : 'UPDATE evil_api_secrets SET version=$3,name=$4,origin=$5,header=$6,bearer=$7,ciphertext=$8 WHERE owner_id=$1 AND id=$2',
        [ownerId, secret.id, secret.version, name, origin, header, bearer, ciphertext],
      );
      await record(client, name, id === undefined ? 'created' : 'updated');
      return { ok: true };
    }, pool);
  }

  function registerRoutes(app: FastifyInstance) {
    app.get(path, async (_, reply) => {
      reply.header('Cache-Control', 'no-store');
      const history = await pool.query(
        'SELECT name,event,at FROM evil_api_secret_history WHERE owner_id=$1 ORDER BY id DESC LIMIT 100',
        [ownerId],
      );
      return { secrets: await list(), history: history.rows };
    });
    app.post(path, async (request) => save(parse(fields, request.body)));
    type Route = { Params: { id: string } };
    app.put<Route>(path + '/:id', async (request) =>
      save({ ...parse(edit, request.body), id: request.params.id }),
    );
    app.post<Route>(path + '/:id/reveal', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { version } = parse(target, request.body);
      return transaction(async (client) => {
        const { secret, value } = await current(client, request.params.id, version);
        await record(client, secret.name, 'revealed');
        return { value };
      }, pool);
    });
    app.delete<Route>(path + '/:id', async (request) => {
      const { version } = parse(target, request.body);
      return transaction(async (client) => {
        const { secret } = await current(client, request.params.id, version);
        await client.query('DELETE FROM evil_api_secrets WHERE owner_id=$1 AND id=$2', [
          ownerId,
          secret.id,
        ]);
        await record(client, secret.name, 'deleted');
        return { ok: true };
      }, pool);
    });
  }
  return { registerRoutes, list, claim };
}
