import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { DIR_SKY_LOCAL } from '#config'
import { runCommand } from '#lib/sys/command.ts'
import type { TerminalProgress } from './mod.ts'

// Platform packages published by @openai/codex. Verify npm dist.integrity before extracting any files.
const version = '0.180.0'
const integrity = {
  arm64: '8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA==',
  x64: 'J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==',
}

/** Install lazily as the unprivileged VM user, including in existing VMs after a Sky upgrade. */
export async function codexBinary(
  signal: AbortSignal,
  progress?: TerminalProgress,
  root = join(DIR_SKY_LOCAL, 'tools'),
  arch = process.arch,
  run = runCommand,
) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('The Codex VM requires Linux on arm64 or x64.')
  const name = 'codex-' + version + '-linux-' + arch
  const target = join(root, name)
  const binary = join(target, 'bin/codex')
  if (existsSync(binary)) return binary
  progress?.('Installing Codex ' + version + ' in the VM')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(target + '.')
  try {
    const archive = join(stage, 'codex.tgz')
    const url = 'https://registry.npmjs.org/@openai/codex/-/' + name + '.tgz'
    const download = await run(
      '/usr/bin/curl',
      ['-q', '-fsS', '--retry', '2', '--max-filesize', '314572800', '-o', archive, url],
      { signal, timeout: 240_000 },
    )
    signal.throwIfAborted()
    if (!download.success) throw new Error('Could not download Codex. Check VM access to registry.npmjs.org and retry.')
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(archive, { signal })) hash.update(chunk)
    if (hash.digest('base64') !== integrity[arch])
      throw new Error('The Codex download failed verification. Retry the installation.')
    const vendor = 'package/vendor/' + (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-unknown-linux-musl'
    const unpack = await run(
      '/usr/bin/tar',
      ['-xzf', archive, '-C', stage, vendor + '/bin', vendor + '/codex-path', vendor + '/codex-resources/bwrap'],
      { signal, timeout: 60_000 },
    )
    signal.throwIfAborted()
    if (!unpack.success || !existsSync(join(stage, vendor, 'bin/codex')))
      throw new Error('Could not unpack Codex. Check free space in the VM and retry.')
    try {
      await rename(join(stage, vendor), target)
    } catch (error) {
      if (!existsSync(binary)) throw error
    }
    return binary
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
