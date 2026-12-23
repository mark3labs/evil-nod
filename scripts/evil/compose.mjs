import { format } from 'prettier';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';

const compose = parse(await readFile('deployment/self-host/compose.yaml', 'utf8'));
const { services } = compose;
for (const name of ['server', 'browser', 'workspace', 'runtime']) {
  delete services[name].build;
  services[name].image = `ghcr.io/mark3labs/evil-nod-${name}:` + '${NOD_IMAGE_TAG:-latest}';
}
services.runtime.volumes = services.runtime.volumes.filter(
  (mount) => !mount.includes('docker-proxy.mjs'),
);
services['workspace-network'].image = services.workspace.image;
delete services['workspace-network'].pull_policy;
delete services.https;
delete compose.volumes['https-data'];
delete compose.volumes['https-config'];
const file = 'deployment/evil/compose.yaml';
const output = await format(stringify(compose), {
  parser: 'yaml',
  singleQuote: true,
  printWidth: 100,
});
if (process.argv.includes('--check')) {
  if ((await readFile(file, 'utf8')) !== output)
    throw new Error(`Regenerate ${file} with node scripts/evil/compose.mjs`);
} else await writeFile(file, output);
