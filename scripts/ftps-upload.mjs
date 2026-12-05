// Uploads dist/ over FTPS, sending only files whose content changed since the last upload.
// State lives on the server (.deploy-manifest.json: path -> sha1), so any machine can deploy.
// Entry files (*.html) go last so the referenced assets are available first.
// --login stores the password once per machine, shared by projects using this script:
//   Windows: DPAPI-encrypted, default %APPDATA%/tc-guild/ftps.cred
//   Linux/macOS: shared credential file (systemd-creds when available, mode 600)
// FTPS_CRED_FILE overrides the location.
// FTPS_PASSWORD in the environment takes precedence over the shared credential.
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { parseEnv } from 'node:util'
import { Client } from 'basic-ftp'

const args = new Set(process.argv.slice(2))
if (args.has('--help') || args.has('-h')) {
  console.log(`Usage: node scripts/ftps-upload.mjs [options]
  --login    Store the password in the per-machine credential file (Windows DPAPI or shared Linux/macOS credentials)
  --build    Build for FTPS_BASE_PATH (default /guild/) before uploading
  --dry      List planned changes without uploading or removing files
  --verify   Check remote file sizes even for entries in the manifest
  --full     Upload all local files
  --prune    Remove files listed in the manifest that are absent locally
  --verbose  Show FTPS protocol messages`)
  process.exit(0)
}

const build = args.has('--build'), dry = args.has('--dry'), verify = args.has('--verify'), full = args.has('--full'), prune = args.has('--prune'), verbose = args.has('--verbose')
const dotenvPassword = existsSync('.env') && /^[ \t]*FTPS_PASSWORD[ \t]*=/m.test(readFileSync('.env', 'utf8'))
if (existsSync('.env')) process.loadEnvFile('.env')
const env = process.env
const isWin = process.platform === 'win32'

const unixCredentialFile = () => resolve(env.FTPS_CRED_FILE ||
  join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'tik-choco', 'ftps.cred'))

// Read a hidden line from a terminal or the full stream from a pipe.
async function askHidden() {
  const { stdin, stdout } = process
  stdin.setEncoding('utf8')
  if (!stdin.isTTY) {
    let secret = ''
    for await (const chunk of stdin) secret += chunk
    return secret.replace(/\r?\n$/, '')
  }

  return new Promise(resolve => {
    const chars = []
    const done = () => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      stdout.write('\n')
    }
    const onData = chunk => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          done()
          resolve(chars.join(''))
          return
        }
        if (char === '\u0003') {
          done()
          process.exit(130)
        }
        if (char === '\u007f' || char === '\b') chars.pop()
        else chars.push(char)
      }
    }
    stdin.setRawMode(true)
    stdin.on('data', onData)
    stdout.write('FTPS password: ')
    stdin.resume()
  })
}

function systemdCredentialEnv() {
  const childEnv = { ...env }
  delete childEnv.FTPS_PASSWORD
  return childEnv
}

function encryptUnixCredential(pendingFile, secret) {
  return new Promise(resolve => {
    let inputError
    const args = ['encrypt', '--user', '--name=tc-ftps', '-', pendingFile]
    const child = execFile('systemd-creds', args, { env: systemdCredentialEnv() }, (error, _stdout, stderr) => {
      resolve({ error: error || inputError, stderr })
    })
    child.stdin.on('error', error => { inputError = error })
    child.stdin.end(secret)
  })
}

async function saveUnixCredential(credFile, secret) {
  const dir = dirname(credFile)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!env.FTPS_CRED_FILE) chmodSync(dir, 0o700)

  // Replace the old credential only after the new one is ready.
  const pendingDir = mkdtempSync(join(dir, '.ftps-'))
  try {
    const pendingFile = join(pendingDir, 'ftps.cred')
    const { error, stderr } = await encryptUnixCredential(pendingFile, secret)
    const plaintext = error?.code === 'ENOENT'
    if (plaintext) writeFileSync(pendingFile, secret + '\n', { mode: 0o600 })
    else if (error) {
      throw new Error(`could not encrypt ${credFile}: ${stderr.trim() || error.message}`)
    }
    chmodSync(pendingFile, 0o600)
    renameSync(pendingFile, credFile)
    return plaintext ? 'plaintext, mode 600' : 'systemd-creds, mode 600'
  } finally {
    rmSync(pendingDir, { recursive: true, force: true })
  }
}

async function loginUnix(credFile) {
  const dotenv = existsSync('.env') ? readFileSync('.env', 'utf8') : ''
  const dotenvSecret = parseEnv(dotenv).FTPS_PASSWORD
  const secret = dotenvSecret || await askHidden()
  if (!secret) throw new Error('empty password; nothing saved')

  const storage = await saveUnixCredential(credFile, secret)
  if (dotenvSecret !== undefined) {
    // Match complete assignments so quoted multiline values are removed in full.
    const assignments = /^[ \t]*(?:export[ \t]+)?([^ \t\r\n=#]+)[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|`[^`]*`|[^\r\n]*)[^\r\n]*(?:\r?\n|$)/gm
    writeFileSync('.env', dotenv.replace(assignments, (entry, key) => key === 'FTPS_PASSWORD' ? '' : entry))
  }
  console.log(`saved to ${credFile} (${storage})${dotenvSecret !== undefined ? ' (FTPS_PASSWORD removed from .env)' : ''}`)
}

function readUnixCredential(credFile) {
  const info = statSync(credFile, { throwIfNoEntry: false })
  if (!info) throw new Error('no FTPS password; run `just ftps-login`')
  if (!info.isFile() || (info.mode & 0o077)) {
    throw new Error(`${credFile} must be a private file (mode 600); run \`just ftps-login\` again`)
  }

  const r = spawnSync('systemd-creds', ['decrypt', '--user', '--name=tc-ftps', credFile, '-'], {
    encoding: 'utf8', env: systemdCredentialEnv(), stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (!r.error && r.status === 0 && r.stdout) return r.stdout
  if (r.error?.code === 'ENOENT') {
    const secret = readFileSync(credFile, 'utf8').replace(/\r?\n$/, '')
    if (secret) return secret
  }
  throw new Error(`could not read the password from ${credFile}; run \`just ftps-login\` again`)
}

const credFile = isWin ? env.FTPS_CRED_FILE || join(env.APPDATA || '', 'tc-guild', 'ftps.cred') : unixCredentialFile()
const ps = (script, input, interactive = false) => spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', '[Console]::InputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + script],
  { env: { ...env, TC_CRED: credFile }, input, encoding: 'utf8', stdio: interactive ? 'inherit' : ['pipe', 'pipe', 'inherit'] })
const SAVE = "$d = Split-Path $env:TC_CRED; New-Item -ItemType Directory -Force $d | Out-Null; $s | ConvertFrom-SecureString | Set-Content -Encoding ascii $env:TC_CRED"

if (args.has('--login')) {
  if (!isWin) {
    try {
      await loginUnix(credFile)
    } catch (error) {
      console.error(error.message)
      process.exit(1)
    }
    process.exit(0)
  }
  const r = dotenvPassword && env.FTPS_PASSWORD
    ? ps(`$s = ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force; ${SAVE}`, env.FTPS_PASSWORD)
    : ps(`$s = Read-Host -AsSecureString 'FTPS password'; ${SAVE}`, undefined, true)
  if (r.status !== 0) process.exit(1)
  if (dotenvPassword) writeFileSync('.env', readFileSync('.env', 'utf8').replace(/^[ \t]*FTPS_PASSWORD[ \t]*=.*(\r?\n|$)/gm, ''))
  console.log(`saved to ${credFile}${dotenvPassword ? ' (FTPS_PASSWORD removed from .env)' : ''}`)
  process.exit(0)
}

const need = k => env[k] || (console.error(`missing ${k} (set it in .env, see .env.example)`), process.exit(1))
const password = () => {
  if (env.FTPS_PASSWORD) {
    if (dotenvPassword) console.warn('FTPS_PASSWORD is plaintext in .env; run `just ftps-login` to move it out')
    return env.FTPS_PASSWORD
  }
  if (!isWin) {
    try {
      return readUnixCredential(credFile)
    } catch (error) {
      console.error(error.message)
      process.exit(1)
    }
  }
  if (!existsSync(credFile)) { console.error('no FTPS password; run `just ftps-login`'); process.exit(1) }
  const r = ps('[Net.NetworkCredential]::new("", ((Get-Content -Raw $env:TC_CRED).Trim() | ConvertTo-SecureString)).Password')
  if (r.status !== 0 || !r.stdout.trim()) { console.error(`could not decrypt ${credFile}; run \`just ftps-login\` again`); process.exit(1) }
  return r.stdout.replace(/\r?\n$/, '')
}
const conn = {
  host: need('FTPS_HOST'),
  port: Number(env.FTPS_PORT || (env.FTPS_SECURE === 'implicit' ? 990 : 21)),
  user: need('FTPS_USER'),
  password: password(),
  secure: env.FTPS_SECURE === 'implicit' ? 'implicit' : env.FTPS_SECURE === 'false' ? false : true,
  secureOptions: { rejectUnauthorized: env.FTPS_ALLOW_SELF_SIGNED !== 'true' },
}
const root = posix.join('/', need('FTPS_REMOTE_DIR'))
const base = posix.join('/', env.FTPS_BASE_PATH || '/', '/')
const localDir = env.FTPS_LOCAL_DIR || 'dist'
if (build && spawnSync('npm run build', { stdio: 'inherit', shell: true, env: { ...env, VITE_BASE_PATH: base } }).status !== 0) process.exit(1)
const concurrency = Math.max(1, Number(env.FTPS_CONCURRENCY || 1))
const MANIFEST = '.deploy-manifest.json'
const isEntry = p => /\.html$/.test(p)

const entry = join(localDir, 'index.html')
if (!existsSync(entry)) { console.error(`${entry} not found; run the build first`); process.exit(1) }
if (!readFileSync(entry, 'utf8').includes(`"${base}assets/`)) { console.error(`${entry} was not built for ${base}; set FTPS_BASE_PATH and rebuild`); process.exit(1) }

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : [])
const local = {}
for (const f of walk(localDir)) local[relative(localDir, f).split(sep).join('/')] = createHash('sha1').update(readFileSync(f)).digest('hex')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const connect = async () => {
  for (let attempt = 0; ; attempt++) {
    const c = new Client(60_000)
    c.ftp.verbose = verbose
    try { await c.access(conn); return c } catch (e) {
      c.close()
      if (attempt >= 4 || e.code === 530) throw e
      await sleep(3000 * (attempt + 1))
    }
  }
}
const remote = p => posix.join(root, p)

async function readManifest(c) {
  const chunks = []
  try {
    await c.downloadTo(new Writable({ write(b, _, cb) { chunks.push(b); cb() } }), remote(MANIFEST))
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (e) {
    if (e.code === 550 || /550|not found|no such/i.test(String(e.message))) return null
    throw e
  }
}

// First run without a manifest: treat remote files of the same size as already uploaded.
async function sizesFromListing(c, dir = '', out = {}) {
  let list
  try { list = await c.list(remote(dir)) } catch { return out }
  for (const f of list) {
    const p = dir ? `${dir}/${f.name}` : f.name
    if (f.isDirectory) await sizesFromListing(c, p, out)
    else if (f.isFile) out[p] = f.size
  }
  return out
}

const t0 = Date.now()
const main = await connect()
let old = await readManifest(main)
let toUpload
if (full) {
  toUpload = Object.keys(local)
} else if (old) {
  // --verify also re-sends files missing or resized on the server (e.g. after edits made outside this script).
  const sizes = verify ? await sizesFromListing(main) : null
  toUpload = Object.keys(local).filter(p => old.files?.[p] !== local[p] || (sizes && sizes[p] !== statSync(join(localDir, p)).size))
} else {
  console.log(`no ${MANIFEST} on server; comparing by file size (first run)`)
  const sizes = await sizesFromListing(main)
  toUpload = Object.keys(local).filter(p => isEntry(p) || sizes[p] !== statSync(join(localDir, p)).size)
  const skip = new Set(Object.keys(local).filter(p => !toUpload.includes(p)))
  old = { files: Object.fromEntries([...skip].map(p => [p, local[p]])) }
}
old ??= { files: {} }
const stale = Object.keys(old.files ?? {}).filter(p => !(p in local))
const bytes = toUpload.reduce((n, p) => n + statSync(join(localDir, p)).size, 0)
const mb = n => (n / 1048576).toFixed(1)
console.log(`${Object.keys(local).length} files, ${toUpload.length} changed (${mb(bytes)} MB), ${stale.length} stale${prune ? ' (pruning)' : ''} -> ${conn.host}${root}`)
if (dry) {
  for (const p of toUpload) console.log(`  + ${p}`)
  if (prune) for (const p of stale) console.log(`  - ${p}`)
  main.close()
  process.exit(0)
}
main.close()

const done = { ...old.files }
let n = 0
// Some shared hosts reset data sockets on rapid transfers; basic-ftp can surface that as a stray socket error.
const pause = Number(env.FTPS_PAUSE_MS ?? 300)
process.on('uncaughtException', e => { if (e.code !== 'ECONNRESET') throw e; if (verbose) console.error('  (stray socket reset)') })
const landed = (c, p, size) => c.size(remote(p)).then(s => s === size, () => false)

async function uploadAll(paths, width = concurrency) {
  const queue = [...paths], failed = []
  const worker = async (c) => {
    const made = new Set()
    for (let p; (p = queue.shift()) !== undefined;) {
      const dir = posix.dirname(remote(p))
      for (let attempt = 0; ; attempt++) {
        const ok = async () => { done[p] = local[p]; console.log(`  [${++n}/${toUpload.length}] ${p}`); await sleep(pause) }
        try {
          if (!made.has(dir)) { await c.ensureDir(dir); made.add(dir) }
          await c.uploadFrom(join(localDir, p), remote(p))
          await ok()
          break
        } catch (e) {
          // The host often resets the connection after the file has fully arrived: check its size before retrying.
          try {
            c.close()
            c = await connect()
            made.clear()
          } catch {
            // Let the next retry reconnect if this attempt failed.
          }
          if (await landed(c, p, statSync(join(localDir, p)).size)) { await ok(); break }
          if (attempt >= 4) { failed.push(p); console.error(`  ! ${p}: ${e.message}`); break }
          if (verbose) console.error(`  ~ ${p}: ${e.message}, retrying`)
          await sleep(3000 * 2 ** attempt)
        }
      }
    }
    c.close()
  }
  const clients = await Promise.all(Array.from({ length: Math.min(width, paths.length) }, connect))
  await Promise.all(clients.map(worker))
  return failed
}

async function uploadPhase(paths) {
  const failed = await uploadAll(paths)
  if (!failed.length || concurrency === 1) return failed
  console.log(`retrying ${failed.length} on one connection`)
  await sleep(5000)
  return uploadAll(failed, 1)
}

const failed = await uploadPhase(toUpload.filter(p => !isEntry(p)))
if (!failed.length) failed.push(...await uploadPhase(toUpload.filter(isEntry)))
else console.error('skipping entry files because some assets failed')

let fin = await connect()
if (prune && !failed.length) for (const p of stale) {
  try { await fin.remove(remote(p), true); delete done[p]; console.log(`  - ${p}`) } catch (e) { console.error(`  ! remove ${p}: ${e.message}`) }
}
const body = Buffer.from(JSON.stringify({ updated: new Date().toISOString(), files: done }))
for (let attempt = 0; ; attempt++) {
  try { await fin.uploadFrom(Readable.from([body]), remote(MANIFEST)); break } catch (e) {
    fin.close(); fin = await connect()
    if (await landed(fin, MANIFEST, body.length)) break
    if (attempt >= 4) { console.error(`  ! ${MANIFEST}: ${e.message}`); failed.push(MANIFEST); break }
    await sleep(3000 * 2 ** attempt)
  }
}
fin.close()
console.log(`${failed.length ? `${failed.length} failed` : 'done'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
process.exit(failed.length ? 1 : 0)
