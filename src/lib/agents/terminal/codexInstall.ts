import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { DIR_SKY_LOCAL } from '#config'
import { runExecutable } from '#lib/sys/executable.ts'
import type { TerminalProgress } from './mod.ts'

// Platform packages published by @openai/codex. Verify npm dist.integrity before extracting any files.
const version = '0.180.0'
const integrity = {
  linux: {
    arm64: '8biBqj5XLrjfB1PKB5/WlZjKUGhQ8koRBVi5CIRwg97ZXlcd039vizJ3gOfr/3z/0sUaI+9Rx8GVEtS+fsQ5sA==',
    x64: 'J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==',
  },
  darwin: {
    arm64: '19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==',
    x64: 'ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA==',
  },
}

export class CodexInstallError extends Error {}

type Platform = keyof typeof integrity
const tools = join(DIR_SKY_LOCAL, 'tools')
const packageName = (platform: Platform, arch: string) => 'codex-' + version + '-' + platform + '-' + arch

export function cachedCodex(platform: Platform, root = tools, arch = process.arch) {
  const binary = join(root, packageName(platform, arch), 'bin/codex')
  return existsSync(binary) ? binary : undefined
}

/** A private, versioned install. Never change the user's PATH or replace a system CLI. */
export async function codexBinary(
  signal: AbortSignal,
  progress?: TerminalProgress,
  {
    root = tools,
    arch = process.arch,
    run = runExecutable,
    platform = 'linux',
  }: {
    root?: string
    arch?: string
    run?: typeof runExecutable
    platform?: Platform
  } = {},
) {
  if (arch !== 'arm64' && arch !== 'x64') throw new CodexInstallError('Codex requires arm64 or x64.')
  signal.throwIfAborted()
  const name = packageName(platform, arch)
  const target = join(root, name)
  const binary = join(target, 'bin/codex')
  if (existsSync(binary)) return binary
  progress?.('Installing Codex ' + version + (platform === 'linux' ? ' in the VM' : ' on this Mac'))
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
    if (!download.success)
      throw new CodexInstallError('Could not download Codex. Check access to registry.npmjs.org and retry.')
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(archive, { signal })) hash.update(chunk)
    if (hash.digest('base64') !== integrity[platform][arch])
      throw new CodexInstallError('The Codex download failed verification. Retry the installation.')
    const vendor =
      'package/vendor/' +
      (arch === 'arm64' ? 'aarch64' : 'x86_64') +
      (platform === 'linux' ? '-unknown-linux-musl' : '-apple-darwin')
    const entries = platform === 'linux' ? ['bin', 'codex-path', 'codex-resources/bwrap'] : ['bin/codex']
    const unpack = await run(
      '/usr/bin/tar',
      ['-xzf', archive, '-C', stage, ...entries.map((entry) => vendor + '/' + entry)],
      { signal, timeout: 60_000 },
    )
    signal.throwIfAborted()
    if (!unpack.success || !existsSync(join(stage, vendor, 'bin/codex')))
      throw new CodexInstallError('Could not unpack Codex. Check free disk space and retry.')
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
