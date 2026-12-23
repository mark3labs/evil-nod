import { execFileSync } from 'node:child_process';

const upstream = 'refs/remotes/upstream/main';
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trimEnd();
const run = (...args) => execFileSync('git', args, { stdio: 'inherit' });

function fetchMain() {
  run('fetch', '--no-tags', 'upstream', `refs/heads/main:${upstream}`);
  return git('rev-parse', upstream);
}

function report(detail) {
  const base = git('merge-base', upstream, 'HEAD');
  const [behind, ahead] = git('rev-list', '--left-right', '--count', `${upstream}...HEAD`).split(
    /\s+/,
  );
  console.log(
    `HEAD vs cached upstream/main: ${behind} behind, ${ahead} ahead. Base: ${base.slice(0, 10)}`,
  );
  const paths = (tip, filter = 'AMDT') =>
    git('diff', '--no-renames', '--name-only', '-z', `--diff-filter=${filter}`, base, tip)
      .split('\0')
      .filter(Boolean);
  const incoming = new Set(paths(upstream));
  const changed = paths('HEAD');
  const groups = {
    Added: paths('HEAD', 'A'),
    Modified: paths('HEAD', 'MT'),
    Deleted: paths('HEAD', 'D'),
    Dependencies: changed.filter((path) =>
      /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(path),
    ),
    'Core review': changed.filter((path) => /^src\/(server|ports|runtime)\//.test(path)),
    'Also changed upstream': changed.filter((path) => incoming.has(path)),
  };
  for (const [label, files] of Object.entries(groups)) {
    console.log(`${label}: ${files.length}`);
    if (detail || label === 'Also changed upstream')
      for (const file of files) console.log(`  ${file}`);
  }
}

function checkRunners() {
  try {
    run(
      'grep',
      '-il',
      'blacksmith',
      '--',
      '.github/workflows',
      '.github/actions',
      '.github/scripts',
    );
  } catch (error) {
    if (error.status === 1) return;
    throw error;
  }
  throw new Error(
    'Replace Blacksmith dependencies in the listed files with GitHub-hosted runners or Docker Buildx.',
  );
}

function check() {
  checkRunners();
  const base = git('merge-base', upstream, 'HEAD');
  if (git('status', '--porcelain'))
    throw new Error('Finish or set aside pending changes before checking committed history.');
  run('diff', '--check', base, 'HEAD');
  const branch = git('branch', '--show-current');
  if (branch === 'main' && git('rev-parse', 'HEAD') !== git('rev-parse', upstream))
    throw new Error('Local main differs from upstream/main.');
  if (branch.startsWith('sync/')) {
    run('merge-base', '--is-ancestor', upstream, 'HEAD');
    run('merge-base', '--is-ancestor', 'refs/heads/evil', 'HEAD');
  }
  console.log(
    'Fork Git checks passed. Run project checks for the affected files before integration.',
  );
}

function sync() {
  if (git('branch', '--show-current') !== 'evil' || git('status', '--porcelain'))
    throw new Error('Sync requires a clean working tree on evil.');
  const tip = fetchMain();
  const main = 'refs/heads/main';
  const previous = git('branch', '--list', '--format=%(objectname)', 'main');
  if (previous !== tip) {
    if (previous && git('merge-base', previous, tip) !== previous)
      throw new Error('Local main has commits outside upstream/main. Refusing to overwrite it.');
    run('fetch', '--no-tags', '.', `${tip}:${main}`);
  }
  if (git('merge-base', tip, 'HEAD') === tip) {
    console.log('evil already includes upstream/main.');
    return;
  }
  const branch = `sync/${tip.slice(0, 12)}`;
  run('switch', '--no-track', '-c', branch);
  run('merge', '--no-ff', '-m', 'chore(evil): merge upstream/main', tip);
  check();
  console.log(`Review ${branch} with git diff evil...HEAD. Nothing was pushed.`);
}

function main([command, name, ...extra]) {
  if (extra.length || (command !== 'patch' && name)) throw new Error('Unexpected arguments.');
  switch (command) {
    case 'status':
    case 'diff':
      return report(command === 'diff');
    case 'runners':
      return checkRunners();
    case 'check':
      return check();
    case 'sync':
      return sync();
    case 'patch': {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(name ?? ''))
        throw new Error('Use pnpm evil:patch <lowercase-topic>.');
      const tip = fetchMain();
      return run('worktree', 'add', '-b', `upstream/${name}`, `../nod-${name}`, tip);
    }
    default:
      throw new Error('Expected status, diff, runners, check, sync or patch.');
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
