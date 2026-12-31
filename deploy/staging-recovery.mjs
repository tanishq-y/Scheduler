import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const workspace = fileURLToPath(new URL('../', import.meta.url));
const image = 'scheduler-staging:local';
const databaseArchive = 'postgres.dump';
const objectArchive = 'objects.tgz';
const manifestName = 'manifest.json';
const [operation, project, envPath, backupPath, ...extra] = process.argv.slice(2);

async function docker(...args) {
  const { stdout } = await exec('docker', args, { cwd: workspace, maxBuffer: 2 * 1024 * 1024 });
  return stdout.trim();
}

function compose(...args) {
  return docker('compose', '-p', project, '--env-file', resolve(envPath),
    '-f', 'compose.yaml', '-f', 'compose.staging.yaml', ...args);
}

async function checksum(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

async function storageVolume() {
  const id = await compose('ps', '--all', '--quiet', 'storage');
  if (!/^[0-9a-f]+$/.test(id)) throw new Error('Expected one staging storage container.');
  const mounts = JSON.parse(await docker('inspect', '--format', '{{json .Mounts}}', id));
  const volume = mounts.find(mount => mount.Type === 'volume' && mount.Destination === '/data')?.Name;
  if (!volume) throw new Error('The storage container is missing its named data volume.');
  const labels = JSON.parse(await docker('volume', 'inspect', '--format', '{{json .Labels}}', volume));
  if (labels?.['com.docker.compose.project'] !== project || labels['com.docker.compose.volume'] !== 'object-data') {
    throw new Error('The storage volume does not belong to this staging project.');
  }
  return volume;
}

function transferObjects(volume, directory, extract) {
  const mode = extract ? '' : ',readonly';
  return docker('run', '--rm', '--pull=never', '--network', 'none', '--entrypoint', 'tar',
    '--mount', 'type=volume,src=' + volume + ',dst=/data' + mode,
    '--mount', 'type=bind,src=' + directory + ',dst=/backup' + (extract ? ',readonly' : ''),
    'postgres:17', extract ? '-xzf' : '-czf', '/backup/' + objectArchive, '--numeric-owner', '-C', '/data',
    ...(extract ? [] : ['.']));
}

async function backup(directory) {
  const running = (await compose('ps', '--status', 'running', '--services')).split(/\r?\n/);
  if (!['app', 'db', 'storage', 'proxy'].every(service => running.includes(service))) {
    throw new Error('Start the HTTPS staging stack before requesting a backup.');
  }
  const app = await compose('ps', '--quiet', 'app');
  const imageId = await docker('inspect', '--format', '{{.Image}}', app);
  const volume = await storageVolume();
  await mkdir(directory);
  const dumpPath = '/tmp/scheduler-' + randomUUID() + '.dump';

  console.log('Pausing application writes for a paired database and evidence backup.');
  try {
    await compose('stop', '--timeout', '40', 'app');
    await compose('stop', 'storage');
    await compose('exec', '-T', 'db', 'sh', '-c',
      'pg_dump --format=custom --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB" --file "$1"',
      'scheduler-backup', dumpPath);
    await compose('cp', 'db:' + dumpPath, join(directory, databaseArchive));
    await transferObjects(volume, directory, false);
    const manifest = {
      format: 1, sourceProject: project, imageId, createdAt: new Date().toISOString(),
      postgresSha256: await checksum(join(directory, databaseArchive)),
      objectsSha256: await checksum(join(directory, objectArchive)),
    };
    await writeFile(join(directory, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    console.log('Recorded archive checksums in ' + join(directory, manifestName));
  } finally {
    try {
      await compose('exec', '-T', 'db', 'rm', '-f', dumpPath);
    } finally {
      await compose('up', '--no-build', '--detach', '--wait', '--wait-timeout', '150', 'storage', 'app', 'proxy');
    }
  }
}

async function restore(directory) {
  const manifest = JSON.parse(await readFile(join(directory, manifestName), 'utf8'));
  if (manifest.format !== 1 || project === manifest.sourceProject) {
    throw new Error('Restore this backup into a new staging project.');
  }
  const containers = await compose('ps', '--all', '--quiet');
  const volumes = await docker('volume', 'ls', '--quiet', '--filter', 'label=com.docker.compose.project=' + project);
  const volumeNames = (await docker('volume', 'ls', '--format', '{{.Name}}')).split(/\r?\n/);
  if (containers || volumes || volumeNames.includes(project + '_postgres-data')
      || volumeNames.includes(project + '_object-data')) {
    throw new Error('The restore project already has containers or volumes.');
  }

  const imageId = await docker('image', 'inspect', '--format', '{{.Id}}', image);
  if (imageId !== manifest.imageId) throw new Error('Load the same staging application image recorded in the manifest.');
  if (await checksum(join(directory, databaseArchive)) !== manifest.postgresSha256
      || await checksum(join(directory, objectArchive)) !== manifest.objectsSha256) {
    throw new Error('A backup archive failed checksum verification.');
  }

  await compose('up', '--no-build', '--detach', '--wait', 'db');
  await compose('create', 'storage');
  const dumpPath = '/tmp/scheduler-' + randomUUID() + '.dump';
  try {
    await compose('cp', join(directory, databaseArchive), 'db:' + dumpPath);
    await compose('exec', '-T', 'db', 'sh', '-c',
      'pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$1"',
      'scheduler-restore', dumpPath);
    await compose('exec', '-T', 'db', 'sh', '-c',
      'psql --set=ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"', 'scheduler-restore',
      'DELETE FROM spring_session; UPDATE invitations SET consumed_at = clock_timestamp() WHERE consumed_at IS NULL; '
      + 'UPDATE password_reset_tokens SET consumed_at = clock_timestamp() WHERE consumed_at IS NULL; '
      + 'DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = \'public\' '
      + 'AND table_name = \'users\' AND column_name = \'recovery_code_digest\') THEN '
      + 'UPDATE public.users SET recovery_code_digest = NULL WHERE recovery_code_digest IS NOT NULL; END IF; END $$;');
  } finally {
    await compose('exec', '-T', 'db', 'rm', '-f', dumpPath);
  }
  await transferObjects(await storageVolume(), directory, true);
  await compose('up', '--no-build', '--detach', '--wait', '--wait-timeout', '150');
  console.log('Restored the database and evidence into ' + project + '. Sign in again to verify access.');
}

try {
  if (!['backup', 'restore'].includes(operation) || !project || !/^[a-z0-9][a-z0-9_-]*$/.test(project)
      || !envPath || !backupPath || extra.length !== 0) {
    throw new Error('Usage: node deploy/staging-recovery.mjs <backup|restore> <project> <env-file> <backup-directory>');
  }
  if (operation === 'backup') await backup(resolve(backupPath));
  else await restore(resolve(backupPath));
} catch (error) {
  console.error(error.stderr?.trim() || error.message);
  process.exitCode = 1;
}
