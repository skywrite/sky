import { z } from 'zod'

const name = z
  .string()
  .max(128)
  .regex(/^[a-z0-9][a-z0-9+.-]*[a-z0-9+]$/)
export const toolName = z
  .string()
  .min(2)
  .max(128)
  .regex(/^[a-z0-9][a-zA-Z0-9_-]*[a-zA-Z0-9]$/)
const version = z
  .string()
  .max(256)
  .regex(/^[0-9][a-zA-Z0-9.+:~_-]*$/)
export const installRequest = z
  .strictObject({
    packages: z
      .array(z.union([name, toolName]))
      .min(1)
      .max(32)
      .describe('Exact package names without flags, paths or versions.'),
    source: z
      .enum(['flox', 'ubuntu'])
      .optional()
      .describe('Default flox for tools. Use ubuntu explicitly for system dependencies.'),
  })
  .refine(
    (input) => {
      const format = packageSource(input) === 'ubuntu' ? name : toolName
      return input.packages.every((p) => format.safeParse(p).success)
    },
    { path: ['packages'] },
  )
export const settings = z.strictObject({
  install: z.enum(['automatic', 'ask', 'off']),
  maintenance: z.boolean(),
})
const registration = z.string().min(1)
export const softwareCommand = z.discriminatedUnion('action', [
  z.strictObject({ registration, action: z.literal('settings'), settings }),
  z.strictObject({ registration, action: z.literal('check') }),
  z.strictObject({ registration, action: z.literal('tools') }),
  z.strictObject({ registration, action: z.enum(['approve', 'decline']), id: z.uuid() }),
])
export type Settings = z.infer<typeof settings>
export type SoftwareCommand = z.infer<typeof softwareCommand>
export type Kind = 'install' | 'security' | 'weekly' | 'tools'
export type Source = 'ubuntu' | 'flox'
export interface PackageVersion {
  name: string
  version: string
}
export interface Change extends PackageVersion {
  previous?: string
}
export interface Entry {
  id: string
  at: number
  kind: Kind
  /** Older host records and pending approvals always refer to Ubuntu. */
  source?: Source
  lockDigest?: string
  packages: string[]
  changes: Change[]
  status: 'complete' | 'review' | 'denied' | 'failed'
  message: string
  reviewed?: string
}
export interface Inventory {
  installed: PackageVersion[]
  freeKiB: number
  kernel: string
}
export interface RuntimeVersions {
  smolvm: string
  available?: string
  kernel?: string
  issue?: string
}
export interface SoftwareReport {
  registration: string
  settings: Settings
  history: Entry[]
  inventory?: Inventory
  tools?: PackageVersion[]
  toolsChecked?: number
  versions?: RuntimeVersions
  daily?: number
  weekly?: number
  running?: string
  waitingForApp?: string
  connected: boolean
}
export interface Receipt {
  diagnostic?: import('../diagnostic.ts').Diagnostic
  success: boolean
  status: Entry['status']
  message: string
  packages: PackageVersion[]
}

function lines(value: string) {
  return value.trim() ? value.trim().split('\n') : []
}

export function parsePlan(value: string): Change[] {
  const seen = new Set<string>()
  return lines(value).map((line) => {
    const [pkg, old, next, ...extra] = line.split(' ')
    if (extra.length || seen.has(pkg)) throw new Error('Ambiguous package plan. Refresh Ubuntu and retry.')
    seen.add(pkg)
    return {
      name: name.parse(pkg),
      version: version.parse(next),
      ...(old === '-' ? {} : { previous: version.parse(old) }),
    }
  })
}

export function parseInventory(value: string): Inventory {
  const [release, free, ...list] = lines(value)
  return {
    kernel: z
      .string()
      .regex(/^[\w.+-]{1,128}$/)
      .parse(release),
    freeKiB: z.coerce.number().int().nonnegative().parse(free),
    installed: list.map((line) => {
      const [pkg, v] = line.split(' ')
      return { name: name.parse(pkg), version: version.parse(v) }
    }),
  }
}

// Check dependencies too. The maintenance path may patch already-installed system packages.
// New privilege mechanisms, remote access, boot and VM infrastructure always need review.
const protectedPackage =
  /^(?:sudo(?:-.*)?|doas|opendoas|polkitd|pkexec|policykit-1|libpam.*|login|passwd|su|openssh-server|dropbear.*|systemd.*|supervisor|socat|apt|dpkg|ubuntu-keyring|libc6|init|linux-(?:image|modules|headers|generic).*|grub.*|docker.*|containerd.*|lxd.*|snapd|ufw|iptables|nftables|apparmor.*|auditd|network-manager.*|netplan\.io|cron|at)$/

export function packageSource({ source, packages }: { source?: Source; packages: string[] }): Source {
  // Preserve the legacy Debian-only syntax. Never retry a failed Flox request as root.
  return (
    source ?? (packages.some((p) => !toolName.safeParse(p).success || protectedPackage.test(p)) ? 'ubuntu' : 'flox')
  )
}

export function reviewReason(kind: Kind, changes: Change[], access: Settings['install']) {
  if (!changes.length) return
  const protectedNames = changes
    .filter((c) => protectedPackage.test(c.name) && (kind === 'install' || !c.previous))
    .map((c) => c.name)
  if (protectedNames.length)
    return 'Review changes to system packages including ' + protectedNames.slice(0, 5).join(', ') + '.'
  if (kind === 'install' && access === 'ask') return 'This agent needs approval to install packages.'
}

const day = 24 * 60 * 60 * 1000
export function pendingReviews(history: Entry[]) {
  const reviewed = new Set(history.map((e) => e.reviewed))
  return history.filter((e) => e.status === 'review' && !reviewed.has(e.id))
}

export function toolsDue(report: Pick<SoftwareReport, 'toolsChecked' | 'settings' | 'history'>, now: number) {
  if (!report.settings.maintenance || pendingReviews(report.history).some((e) => e.kind === 'tools')) return false
  const last = report.history.find((e) => e.kind === 'tools')
  return (!last || now - last.at >= day) && (!report.toolsChecked || now - report.toolsChecked >= 7 * day)
}

export function due(report: Pick<SoftwareReport, 'daily' | 'weekly' | 'settings' | 'history'>, now: number) {
  if (!report.settings.maintenance) return
  const pending = pendingReviews(report.history)
  function ready(kind: 'weekly' | 'security') {
    if (pending.some((e) => e.kind === kind)) return false
    const last = report.history.find((e) => e.kind === kind)
    return !last || last.status === 'complete' || now - last.at >= (last.status === 'failed' ? 60 * 60 * 1000 : day)
  }
  // A pending feature upgrade must not hold back tomorrow's security patches.
  if ((!report.weekly || now - report.weekly >= 7 * day) && ready('weekly')) return 'weekly'
  if ((!report.daily || now - report.daily >= day) && ready('security')) return 'security'
}
