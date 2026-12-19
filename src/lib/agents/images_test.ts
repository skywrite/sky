import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { assert, test } from '#test'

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
    assert({
      given: 'an interrupted build, a warmup, two concurrent requests and later reuse',
      should: 'publish complete artifacts only, with no mounts, ports, workspace or agent data in either builder',
      actual: [
        JSON.parse(stdout),
        calls.map((args) => args.includes('--image ubuntu:24.04')),
        calls[2]?.includes('--from ') && calls[2].includes('sky.smolmachine'),
        calls.every((args) => args.includes('--block-private') && args.includes('--no-workspace')),
        calls.some((args) => /--volume|--port|--ssh-agent|atlas|studio/.test(args)),
      ],
      expected: [
        ['interrupted', 'software', 'software', 'chromium', 'chromium', 'software', 'chromium'],
        [true, true, false],
        true,
        true,
        false,
      ],
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
