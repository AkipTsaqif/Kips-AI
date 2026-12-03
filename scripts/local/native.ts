import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import pg from 'pg';
import { startLocalPortal } from './portal.js';

const LOOPBACK = '127.0.0.1';
const DEFAULT_PG_BIN = 'C:\\Program Files\\PostgreSQL\\16\\bin';
const OWNER_MARKER = '.kips-native-owner';
const COMMAND_TIMEOUT_MS = 45_000;
const DATABASE_TIMEOUT_MS = 30_000;
const MAX_COMMAND_OUTPUT = 256 * 1024;

type CommandResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

type NativeBinaries = {
  binDir: string;
  initdb: string;
  pgCtl: string;
};

type OwnedCluster = {
  root: string;
  data: string;
  log: string;
  marker: string;
  passwordFile: string;
  token: string;
  rootRealPath: string;
  tempRealPath: string;
};

type PortalHandle = Awaited<ReturnType<typeof startLocalPortal>>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function samePath(left: string, right: string): boolean {
  const normalizePath = (value: string) => resolve(value).replace(/[\\/]$/, '').toLowerCase();
  return normalizePath(left) === normalizePath(right);
}

function stripQuotes(value: string): string {
  return value.replace(/^['"]|['"]$/g, '');
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    const item = await lstat(path);
    return item.isFile();
  } catch {
    return false;
  }
}

async function findBinary(binDir: string, name: string): Promise<string | undefined> {
  const candidates = process.platform === 'win32'
    ? [join(binDir, `${name}.exe`), join(binDir, name)]
    : [join(binDir, name), join(binDir, `${name}.exe`)];
  for (const candidate of candidates) {
    if (await isRegularFile(candidate)) return candidate;
  }
  return undefined;
}

async function findNativeBinaries(): Promise<NativeBinaries> {
  const configured = process.env.KIPS_PG_BIN?.trim();
  const candidates = [
    ...(configured ? [stripQuotes(configured)] : []),
    DEFAULT_PG_BIN,
    ...(process.platform === 'win32' ? [] : ['/usr/lib/postgresql/16/bin']),
  ];
  const seen = new Set<string>();
  for (const binDir of candidates) {
    const key = binDir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const initdb = await findBinary(binDir, 'initdb');
    const pgCtl = await findBinary(binDir, 'pg_ctl');
    if (initdb && pgCtl) return { binDir, initdb, pgCtl };
  }
  const hint = configured ? `KIPS_PG_BIN=${configured}` : `the default ${DEFAULT_PG_BIN}`;
  throw new Error(`Native PostgreSQL 16 binaries were not found in ${hint}; install PostgreSQL 16 or set KIPS_PG_BIN to its bin directory.`);
}

function appendOutput(current: string, next: Buffer | string): string {
  if (current.length >= MAX_COMMAND_OUTPUT) return current;
  const text = typeof next === 'string' ? next : next.toString('utf8');
  return (current + text).slice(0, MAX_COMMAND_OUTPUT);
}

let activeChild: ChildProcess | undefined;

function runCommand(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; detachedOutput?: boolean } = {}): Promise<CommandResult> {
  return new Promise((resolveCommand, rejectCommand) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        windowsHide: true,
        stdio: options.detachedOutput ? 'ignore' : ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      rejectCommand(error);
      return;
    }
    activeChild = child;
    child.stdout?.on('data', chunk => { stdout = appendOutput(stdout, chunk); });
    child.stderr?.on('data', chunk => { stderr = appendOutput(stderr, chunk); });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (activeChild === child) activeChild = undefined;
      rejectCommand(error);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (activeChild === child) activeChild = undefined;
      if (timedOut) {
        rejectCommand(new Error(`Command timed out: ${command}`));
        return;
      }
      resolveCommand({ code, signal, stdout, stderr });
    });
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      // This is the retained child created by this runner, never a lookup by
      // executable, PID, image, or port.
      child.kill();
    }, options.timeoutMs ?? COMMAND_TIMEOUT_MS);
  });
}

async function chooseLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, LOOPBACK, () => resolveListen());
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string' || !Number.isInteger(address.port) || address.port < 1 || address.port > 65_535) {
      throw new Error('The operating system did not provide a loopback port.');
    }
    return address.port;
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close(error => error ? rejectClose(error) : resolveClose());
    });
  }
}

async function createOwnedCluster(): Promise<OwnedCluster> {
  const token = randomBytes(32).toString('hex');
  const root = await mkdtemp(join(tmpdir(), 'kips-pg-owned-'));
  const marker = join(root, OWNER_MARKER);
  const data = join(root, 'data');
  const log = join(root, 'postgres.log');
  const passwordFile = join(root, 'initdb.password');
  await writeFile(marker, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await mkdir(data);
  return {
    root,
    data,
    log,
    marker,
    passwordFile,
    token,
    rootRealPath: await realpath(root),
    tempRealPath: await realpath(tmpdir()),
  };
}

async function verifyOwnedRoot(cluster: OwnedCluster): Promise<void> {
  const rootStat = await lstat(cluster.root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`Refusing cleanup: cluster root is not a real directory: ${cluster.root}`);
  const actualRoot = await realpath(cluster.root);
  if (!samePath(actualRoot, cluster.rootRealPath)) throw new Error(`Refusing cleanup: cluster root changed: ${cluster.root}`);
  if (!samePath(dirname(actualRoot), cluster.tempRealPath)) throw new Error(`Refusing cleanup: cluster root moved outside the temp directory: ${cluster.root}`);
  const markerStat = await lstat(cluster.marker);
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) throw new Error(`Refusing cleanup: ownership marker is not a regular file: ${cluster.marker}`);
  const marker = await readFile(cluster.marker, 'utf8');
  if (marker !== `${cluster.token}\n`) throw new Error(`Refusing cleanup: ownership marker does not match: ${cluster.root}`);
  const dataStat = await lstat(cluster.data);
  if (!dataStat.isDirectory() || dataStat.isSymbolicLink()) throw new Error(`Refusing cleanup: PostgreSQL data directory is not a real directory: ${cluster.data}`);
  const actualData = await realpath(cluster.data);
  const dataRelative = relative(actualRoot, actualData);
  if (!dataRelative || dataRelative.startsWith('..') || dataRelative.includes('..' + '/') || resolve(actualRoot, dataRelative) !== resolve(actualData)) {
    throw new Error(`Refusing cleanup: PostgreSQL data directory escaped the owned root: ${cluster.data}`);
  }
}

async function verifyOwnedRootForPartialSetup(cluster: OwnedCluster): Promise<void> {
  const rootStat = await lstat(cluster.root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`Refusing cleanup: cluster root is not a real directory: ${cluster.root}`);
  const actualRoot = await realpath(cluster.root);
  if (!samePath(actualRoot, cluster.rootRealPath)) throw new Error(`Refusing cleanup: cluster root changed: ${cluster.root}`);
  if (!samePath(dirname(actualRoot), cluster.tempRealPath)) throw new Error(`Refusing cleanup: cluster root moved outside the temp directory: ${cluster.root}`);
  const markerStat = await lstat(cluster.marker);
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) throw new Error(`Refusing cleanup: ownership marker is not a regular file: ${cluster.marker}`);
  const marker = await readFile(cluster.marker, 'utf8');
  if (marker !== `${cluster.token}\n`) throw new Error(`Refusing cleanup: ownership marker does not match: ${cluster.root}`);
}

async function removeOwnedCluster(cluster: OwnedCluster, requireDataDirectory: boolean): Promise<void> {
  if (requireDataDirectory) await verifyOwnedRoot(cluster);
  else await verifyOwnedRootForPartialSetup(cluster);
  await rm(cluster.root, { force: false, maxRetries: 3, recursive: true, retryDelay: 200 });
}

async function tailFile(path: string): Promise<string> {
  try {
    const contents = await readFile(path, 'utf8');
    return contents.length > 8_000 ? contents.slice(-8_000) : contents;
  } catch {
    return '';
  }
}

function commandFailure(label: string, result: CommandResult, log = ''): Error {
  const details = [result.stderr.trim(), result.stdout.trim(), log.trim()].filter(Boolean).join('\n');
  return new Error(`${label} failed${details ? `:\n${details}` : '.'}`);
}

async function startPostgres(
  binaries: NativeBinaries,
  cluster: OwnedCluster,
  dbPort: number,
  databaseUser: string,
  password: string,
): Promise<{ databaseURL: string; startAttempted: boolean }> {
  await writeFile(cluster.passwordFile, `${password}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  const initdb = await runCommand(binaries.initdb, [
    '-D', cluster.data,
    '-U', databaseUser,
    '--auth=scram-sha-256',
    `--pwfile=${cluster.passwordFile}`,
    '--no-locale',
    '-E', 'UTF8',
  ], { timeoutMs: COMMAND_TIMEOUT_MS });
  if (initdb.code !== 0) throw commandFailure('initdb', initdb);
  // The password is no longer needed by initdb. Do not leave a second copy in
  // the owned directory after initialization.
  await rm(cluster.passwordFile, { force: true });

  const start = await runCommand(binaries.pgCtl, [
    '-D', cluster.data,
    '-l', cluster.log,
    '-o', `-h ${LOOPBACK} -p ${dbPort}`,
    '-w',
    '-t', '30',
    'start',
  ], { timeoutMs: COMMAND_TIMEOUT_MS, detachedOutput: true });
  const databaseURL = `postgresql://${encodeURIComponent(databaseUser)}:${encodeURIComponent(password)}@${LOOPBACK}:${dbPort}/postgres`;
  if (start.code !== 0) throw commandFailure('pg_ctl start', start, await tailFile(cluster.log));
  return { databaseURL, startAttempted: true };
}

async function stopPostgres(binaries: NativeBinaries, cluster: OwnedCluster, startAttempted: boolean): Promise<void> {
  if (!startAttempted) return;
  await verifyOwnedRoot(cluster);
  const status = await runCommand(binaries.pgCtl, ['-D', cluster.data, '-s', 'status'], { timeoutMs: 10_000 });
  if (status.code !== 0) return;
  const stop = await runCommand(binaries.pgCtl, [
    '-D', cluster.data,
    '-m', 'fast',
    '-w',
    '-t', '30',
    'stop',
  ], { timeoutMs: COMMAND_TIMEOUT_MS });
  const after = await runCommand(binaries.pgCtl, ['-D', cluster.data, '-s', 'status'], { timeoutMs: 10_000 });
  if (after.code === 0) throw new Error(`PostgreSQL did not stop through its owned cluster directory: ${cluster.data}`);
  if (stop.code !== 0 && after.code === 0) throw commandFailure('pg_ctl stop', stop, await tailFile(cluster.log));
}

async function verifyDatabase(
  databaseURL: string,
  cluster: OwnedCluster,
  dbPort: number,
  databaseUser: string,
): Promise<void> {
  const expectedData = await realpath(cluster.data);
  let lastError: unknown;
  const database = new pg.Pool({ connectionString: databaseURL, max: 1, connectionTimeoutMillis: 2_000 });
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const result = await database.query<{ data_directory: string; server_port: number; server_address: string; current_user: string; current_database: string }>(
          `SELECT current_setting('data_directory') AS data_directory,
                  inet_server_port() AS server_port,
                  host(inet_server_addr()) AS server_address,
                  current_user,
                  current_database()`,
        );
        const row = result.rows[0];
        if (!row || !samePath(await realpath(row.data_directory), expectedData)) throw new Error('connected PostgreSQL data directory does not belong to this runner');
        if (Number(row.server_port) !== dbPort || row.server_address !== LOOPBACK) throw new Error('PostgreSQL is not bound to the runner loopback address and port');
        if (row.current_user !== databaseUser || row.current_database !== 'postgres') throw new Error('connected PostgreSQL identity did not match the fresh cluster');
        return;
      } catch (error) {
        lastError = error;
        await new Promise(resolve => setTimeout(resolve, Math.min(250 * (attempt + 1), 1_000)));
      }
    }
  } finally {
    await database.end();
  }
  throw new Error(`Could not verify the fresh native PostgreSQL cluster within ${DATABASE_TIMEOUT_MS}ms: ${errorText(lastError)}`);
}

function cookiesFrom(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const values = headers.getSetCookie ? headers.getSetCookie() : [response.headers.get('set-cookie') ?? ''];
  return values.map(value => value.split(';', 1)[0]).filter(Boolean).join('; ');
}

async function smoke(origin: string, password: string): Promise<void> {
  const htmlResponse = await fetch(`${origin}/`, { headers: { accept: 'text/html' } });
  const html = await htmlResponse.text();
  if (!htmlResponse.ok || !/id=["']root["']/.test(html)) throw new Error(`Smoke HTML check failed (HTTP ${htmlResponse.status}).`);

  const login = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', origin },
    body: JSON.stringify({ email: 'customer@local.invalid', password }),
  });
  if (!login.ok) throw new Error(`Smoke customer login failed (HTTP ${login.status}).`);
  const cookies = cookiesFrom(login);
  if (!cookies) throw new Error('Smoke customer login did not return a session cookie.');

  const session = await fetch(`${origin}/api/auth/get-session`, { headers: { accept: 'application/json', cookie: cookies } });
  if (!session.ok) throw new Error(`Smoke session check failed (HTTP ${session.status}).`);
  const sessionBody = await session.json() as { user?: { email?: string } } | null;
  if (sessionBody?.user?.email !== 'customer@local.invalid') throw new Error('Smoke session check returned the wrong customer.');

  const balance = await fetch(`${origin}/api/balance`, {
    headers: { accept: 'application/json', cookie: cookies, origin },
  });
  if (!balance.ok) throw new Error(`Smoke balance check failed (HTTP ${balance.status}).`);
  const body = await balance.json() as { availableCredits?: unknown };
  if (body.availableCredits !== '0') throw new Error(`Smoke balance check returned an unexpected balance: ${String(body.availableCredits)}.`);

  console.log('Smoke check: portal HTML, customer login, session, and zero balance verified.');
}

function redact(value: string, secrets: string[]): string {
  return secrets.filter(Boolean).reduce((result, secret) => result.split(secret).join('[redacted]'), value);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const smokeMode = args.includes('--smoke');
  if (args.some(arg => arg !== '--smoke')) throw new Error('Usage: node --import tsx scripts/local/native.ts [--smoke]');

  const binaries = await findNativeBinaries();
  const cluster = await createOwnedCluster();
  const databaseUser = `kips_${randomBytes(16).toString('hex')}`;
  const password = randomBytes(24).toString('base64url');
  const authSecret = randomBytes(32).toString('base64url');
  const dbPort = await chooseLoopbackPort();
  let portal: PortalHandle | undefined;
  let databaseURL: string | undefined;
  let postgresStartAttempted = false;
  let cleanupPromise: Promise<void> | undefined;
  let stopResolve: (() => void) | undefined;
  let active = true;

  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      const failures: string[] = [];
      if (portal) {
        try {
          await portal.close();
        } catch (error) {
          failures.push(`portal close: ${errorText(error)}`);
        }
        portal = undefined;
      }
      try {
        await stopPostgres(binaries, cluster, postgresStartAttempted);
      } catch (error) {
        failures.push(`PostgreSQL stop: ${errorText(error)}`);
      }
      if (failures.every(failure => !failure.startsWith('PostgreSQL stop:'))) {
        try {
          await removeOwnedCluster(cluster, postgresStartAttempted);
        } catch (error) {
          failures.push(`cluster cleanup: ${errorText(error)}; retained at ${cluster.root}`);
        }
      } else {
        failures.push(`cluster retained at ${cluster.root} because PostgreSQL ownership could not be stopped safely`);
      }
      if (failures.length) throw new Error(failures.join('\n'));
    })();
    return cleanupPromise;
  };

  const onSignal = () => {
    if (!active) return;
    active = false;
    // Let bounded startup finish, then tear down exactly once in finally.
    stopResolve?.();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    // Mark the owned cluster as start-attempted before invoking pg_ctl. If the
    // command is interrupted after PostgreSQL has spawned, cleanup still uses
    // this exact cluster directory to verify and stop only our server.
    postgresStartAttempted = true;
    const started = await startPostgres(binaries, cluster, dbPort, databaseUser, randomBytes(32).toString('hex'));
    if (!active) return;
    databaseURL = started.databaseURL;
    postgresStartAttempted = started.startAttempted;
    await verifyDatabase(databaseURL, cluster, dbPort, databaseUser);

    const portalPort = await chooseLoopbackPort();
    const origin = `http://${LOOPBACK}:${portalPort}`;
    portal = await startLocalPortal({
      databaseURL,
      origin,
      host: LOOPBACK,
      port: portalPort,
      password,
      authSecret,
    });

    console.log(`Local portal: ${origin}`);
    console.log('Owner email: owner@local.invalid');
    console.log('Customer email: customer@local.invalid');
    if (!smokeMode) console.log(`Temporary password for both: ${password}`);
    console.log(`Native PostgreSQL binaries: ${binaries.binDir}`);
    console.log(`Owned PostgreSQL cluster: ${cluster.root}`);
    console.log(`Checks: fresh cluster verified at ${cluster.data}; loopback database port ${dbPort}; portal server retained by startLocalPortal.`);

    if (smokeMode) {
      await smoke(origin, password);
      active = false;
      await cleanup();
      return;
    }

    process.stdin.resume();
    await new Promise<void>(resolveStop => {
      stopResolve = resolveStop;
      if (!active) resolveStop();
    });
  } finally {
    active = false;
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    process.stdin.pause();
    await cleanup();
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
const modulePath = resolve(fileURLToPath(import.meta.url));
if (invokedPath && samePath(invokedPath, modulePath)) {
  try {
    await main();
  } catch (error) {
    console.error(redact(errorText(error), [process.env.LOCAL_PRICING_PASSWORD ?? '']));
    process.exitCode = 1;
  }
}
