import { spawn } from 'node:child_process'

// Assignments run here after a wake or a scheduled check, sometimes in different guest processes.
// Use a stable, root-owned inode every managed VM already has. Closing stdin (including a
// crashed worker) releases the shared lock. Only maintenance needs the exclusive lock.
export async function betweenUpdates<T>(work: () => Promise<T>): Promise<T> {
  const holder = spawn('/usr/bin/flock', [
    '--shared',
    '--timeout',
    '930',
    '/etc/sky-agent.conf',
    '/bin/sh',
    '-c',
    'echo ready; read -r done || :',
  ])
  try {
    await new Promise<void>((resolve, reject) => {
      holder.once('error', reject)
      holder.once('exit', () =>
        reject(new Error('Could not wait for VM maintenance. Check Settings → Software & Updates and retry.')),
      )
      holder.stdout.once('data', () => resolve())
    })
    return await work()
  } finally {
    holder.stdin.end()
  }
}
