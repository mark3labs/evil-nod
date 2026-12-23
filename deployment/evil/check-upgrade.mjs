import assert from 'node:assert/strict';

export async function checkUpgrade({ compose, environment, originalToken, origin }) {
  const previous = process.env.NOD_UPGRADE_FROM;
  assert.match(previous, /^\d+\.\d+\.\d+$/);
  assert.match(process.env.NOD_IMAGE_TAG ?? '', /^[a-f0-9]{40}$/);
  const up = () => compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '120');
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(origin + '/api/' + path, {
      method,
      headers: {
        authorization: `Bearer ${originalToken}`,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 200, `${method} ${path} failed: HTTP ${response.status}`);
    return response.json();
  };
  environment.NOD_IMAGE_TAG = previous;
  const images = (await compose('config', '--images')).trim().split('\n');
  for (const service of ['server', 'browser', 'workspace', 'runtime'])
    assert.ok(
      images.includes(`ghcr.io/mark3labs/evil-nod-${service}:${previous}`),
      'Upgrade check requires the Evil Nod pull-only Compose file.',
    );
  await compose('pull', 'server', 'browser', 'workspace', 'runtime');
  await up();
  const account = await api('account', 'PATCH', { theme: 'dark' });
  assert.equal(account.settings.theme, 'dark');
  await compose('down');
  delete environment.NOD_IMAGE_TAG;
  await up();
  const verifyOwner = async () => {
    const session = await api('session');
    assert.equal(session.user.id, account.user.id);
    assert.equal(session.settings.theme, 'dark');
  };
  await verifyOwner();
  const path = 'evil/permissions';
  const initial = await api(path);
  assert.equal(initial.settings.policy, 'standard');
  assert.deepEqual(initial.settings.accounts, {});
  assert.deepEqual(initial.history, []);
  const saved = await api(path, 'PUT', {
    revision: initial.revision,
    settings: { ...initial.settings, policy: 'ask' },
  });
  await compose(
    'up',
    '-d',
    '--no-build',
    '--force-recreate',
    '--wait',
    '--wait-timeout',
    '120',
    'server',
  );
  await verifyOwner();
  const persisted = await api(path);
  assert.equal(persisted.settings.policy, 'ask');
  assert.equal(persisted.revision, saved.revision);
  console.log(`Upgrade from ${previous} preserved account settings and permission persistence.`);
}
