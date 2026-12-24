import { assert, test } from '#test'
import { revealCommandFor, revealLabelFor, showInFileManager } from './reveal.ts'

test('revealLabelFor and revealCommandFor adapt to macOS, Windows, and Linux', () => {
  const mac = revealCommandFor('/Users/demo/Sky/photo.jpg', 'darwin')
  const win = revealCommandFor('C:/Users/demo/Sky/photo.jpg', 'win32')
  const linux = revealCommandFor('/home/demo/Sky/photo.jpg', 'linux')

  assert({
    given: 'darwin, win32, and linux platforms',
    should: 'return OS-specific reveal labels and native commands with Linux xdg-open fallback',
    actual: {
      labels: [revealLabelFor('darwin'), revealLabelFor('win32'), revealLabelFor('linux')],
      mac,
      win,
      linuxCmd: linux.command,
      linuxHasShowItems: linux.args.includes('org.freedesktop.FileManager1.ShowItems'),
      linuxFallback: linux.fallback,
    },
    expected: {
      labels: ['Show in Finder', 'Show in Explorer', 'Show in Files'],
      mac: { command: 'open', args: ['-R', '/Users/demo/Sky/photo.jpg'] },
      win: { command: 'explorer.exe', args: ['/select,C:\\Users\\demo\\Sky\\photo.jpg'] },
      linuxCmd: 'dbus-send',
      linuxHasShowItems: true,
      linuxFallback: { command: 'xdg-open', args: ['/home/demo/Sky'] },
    },
  })
})

test('showInFileManager handles Windows exit-code-1 success and Linux fallback to xdg-open', async () => {
  const winCalls: Array<[string, string[]]> = []
  const winResult = await showInFileManager('C:/Users/demo/photo.jpg', {
    platform: 'win32',
    exec: async (command, args) => {
      winCalls.push([command, [...(args ?? [])]])
      return { success: false, code: 1, stdout: '', stderr: '' }
    },
  })

  const linuxCalls: Array<[string, string[]]> = []
  const linuxResult = await showInFileManager('/home/demo/Sky/photo.jpg', {
    platform: 'linux',
    exec: async (command, args) => {
      linuxCalls.push([command, [...(args ?? [])]])
      if (command === 'dbus-send') return { success: false, code: 1, stdout: '', stderr: 'no session bus' }
      return { success: true, code: 0, stdout: '', stderr: '' }
    },
  })

  assert({
    given: 'Windows explorer exiting with code 1 without stderr, and Linux dbus-send failing before xdg-open succeeds',
    should: 'treat both as successful reveals using the right platform labels',
    actual: {
      winResult,
      winCalls,
      linuxResult,
      linuxCommands: linuxCalls.map(([cmd]) => cmd),
    },
    expected: {
      winResult: { ok: true, label: 'Show in Explorer' },
      winCalls: [['explorer.exe', ['/select,C:\\Users\\demo\\photo.jpg']]],
      linuxResult: { ok: true, label: 'Show in Files' },
      linuxCommands: ['dbus-send', 'xdg-open'],
    },
  })
})
