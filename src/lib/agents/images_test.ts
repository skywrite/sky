import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { assert, test } from '#test'

test('deletion releases a guest waiting on the shared browser builder', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sky-agent-cancel-'))
  try {
    await writeFile(
      join(home, 'smolvm'),
      `#!/bin/sh
set -eu
shift 2
if [ "$1 $2" = 'machine ls' ]; then echo '[{"name":"sky-agent","state":"stopped"}]'; fi
if [ "$1 $2" = 'machine cp' ]; then
  touch "$HOME/waiting"
  for i in $(seq 1 150); do
    if [ -f "$HOME/resume" ]; then echo chromium > "$4"; exit 0; fi
    sleep 0.05
  done
  exit 1
fi
`,
      { mode: 0o700 },
    )
    const script = `
      import { launch, finishBackground, taskStatus, browserFile } from ${JSON.stringify(new URL('./background.ts', import.meta.url).href)}
      import { browserArchive } from ${JSON.stringify(new URL('./images.ts', import.meta.url).href)}
      import { existsSync } from 'node:fs'
      import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
      import { setTimeout as delay } from 'node:timers/promises'
      const roots = { DIR_SKY_LOCAL: process.env.HOME + '/local/agents/atlas' }
      await mkdir(roots.DIR_SKY_LOCAL, { recursive: true })
      await writeFile(browserFile(roots), '"local"')
      await launch('browser', { roots })
      while (!existsSync('waiting')) await delay(50)
      const active = await finishBackground(roots)
      const status = await taskStatus(roots, 'browser')
      await rename(roots.DIR_SKY_LOCAL, 'trash')
      await writeFile('resume', '')
      const archive = await browserArchive(roots)
      console.log(JSON.stringify([active, status, existsSync(roots.DIR_SKY_LOCAL), (await readFile(archive, 'utf8')).trim()]))
    `
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', '-e', script], {
      cwd: home,
      env: { HOME: home, PATH: home + ':/usr/bin:/bin', NODE_ENV: 'test' },
      timeout: 10_000,
    })
    assert({
      given: 'a detached setup worker waiting on a host download during deletion',
      should: 'end the agent job before moving it, keep its path absent and let the shared builder finish',
      actual: JSON.parse(stdout),
      expected: [null, 'failed', false, 'chromium'],
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('one isolated builder per artifact across simultaneous and later agent creations', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sky-image-test-'))
  try {
    // Run the real detached workers with a private PATH. The fake CLI fails once
    // after producing a partial pack to exercise atomic publication and retry.
    await writeFile(
      join(home, 'smolvm'),
      `#!/bin/sh
set -eu
shift 2
case "$1 $2" in
  "machine create") echo "$@" >> "$HOME/creates" ;;
  "machine exec") case "$*" in *" sky-tools image") echo bootstrap >> "$HOME/bootstraps" ;; esac ;;
  "machine ls") echo '[{"name":"sky-agent","state":"stopped"}]' ;;
  "machine cp") echo chromium > "$4" ;;
  "pack create")
    if mkdir "$HOME/first" 2>/dev/null; then
      echo partial > "$6.smolmachine"
      echo interrupted >&2
      exit 1
    fi
    echo software > "$6.smolmachine" ;;
esac
`,
      { mode: 0o700 },
    )
    const module = new URL('./images.ts', import.meta.url).href
    const script = `
      import { skyImage, warmImage, browserArchive } from ${JSON.stringify(module)}
      import { readFile } from 'node:fs/promises'
      const local = process.env.HOME + '/.sky'
      const agents = ['atlas', 'studio'].map(key => ({ DIR_SKY_LOCAL: local + '/agents/' + key }))
      const failed = await skyImage(agents[0]).catch(error => error.message)
      await warmImage(local)
      const images = await Promise.all(agents.map(skyImage))
      const browsers = await Promise.all(agents.map(browserArchive))
      const again = await Promise.all([skyImage(agents[1]), browserArchive(agents[1])])
      console.log(JSON.stringify([failed, ...await Promise.all([...images, ...browsers, ...again].map(async file =>
        (await readFile(file, 'utf8')).trim()))]))
    `
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', '-e', script], {
      cwd: home,
      env: { HOME: home, PATH: home + ':/usr/bin:/bin', NODE_ENV: 'test' },
      timeout: 10_000,
    })
    const calls = (await readFile(join(home, 'creates'), 'utf8')).trim().split('\n')
    const pin = (await readFile(new URL('../../../.bun-version', import.meta.url), 'utf8')).trim()
    assert({
      given: 'an interrupted build, a warmup, two concurrent requests and later reuse',
      should: 'publish complete artifacts only, with no mounts, ports, workspace or agent data in either builder',
      actual: [
        JSON.parse(stdout),
        calls.map((args) => args.includes('--image ubuntu:24.04')),
        calls[2]?.includes('--from ') && calls[2].includes('sky.smolmachine'),
        calls[2]?.includes(`ubuntu-24.04-v3-${process.arch}-${process.getuid?.() ?? 0}-bun-${pin}/sky.smolmachine`),
        (await readFile(join(home, 'bootstraps'), 'utf8')).trim().split('\n'),
        calls.every((args) => args.includes('--block-private') && args.includes('--no-workspace')),
        calls.some((args) => /--volume|--port|--ssh-agent|atlas|studio/.test(args)),
      ],
      expected: [
        ['interrupted', 'software', 'software', 'chromium', 'chromium', 'software', 'chromium'],
        [true, true, false],
        true,
        true,
        ['bootstrap', 'bootstrap'],
        true,
        false,
      ],
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a failed builder shutdown preserves its private VM for recovery', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sky-image-test-'))
  try {
    await writeFile(
      join(home, 'smolvm'),
      `#!/bin/sh
set -eu
case "$3 $4" in
  "machine start") echo original > "$2/storage.raw" ;;
  "machine stop") echo "stop failed" >&2; exit 1 ;;
  "pack create") touch "$HOME/packed" ;;
esac
`,
      { mode: 0o700 },
    )
    const script = `
      import build from ${JSON.stringify(new URL('./images.ts', import.meta.url).href)}
      await build({ dir: process.env.HOME, part: 'sky' }).catch(error => console.log(error.message))
    `
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', '-e', script], {
      cwd: home,
      env: { HOME: home, PATH: home + ':/usr/bin:/bin', NODE_ENV: 'test' },
      timeout: 10_000,
    })
    const files = await readdir(home)
    const work = files.find((file) => file.startsWith('build-'))!
    const state = join(home, work, 'vm')
    assert({
      given: 'a builder whose stop command failed',
      should: 'report the recovery path and leave the disk in place without packing or publishing',
      actual: [
        stdout.includes('stop failed'),
        stdout.includes(state),
        await readFile(join(state, 'storage.raw'), 'utf8'),
        files.includes('packed'),
        files.includes('sky.smolmachine'),
      ],
      expected: [true, true, 'original\n', false, false],
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
