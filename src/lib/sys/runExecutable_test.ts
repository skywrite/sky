import { assert, test } from '#test'
import { runExecutable, runExecutableJSON } from './executable.ts'

test('runExecutable - cancellation and timeout stop a long-running child', async () => {
  const cancelled = await runExecutable('sleep', ['10'], { signal: AbortSignal.timeout(50), killSignal: 'SIGINT' })
  const timedOut = await runExecutable('sleep', ['10'], { timeout: 50, killSignal: 'SIGINT' })
  assert({
    given: 'a cancelled process and a process exceeding its deadline',
    should: 'stop both processes and report failure',
    actual: [cancelled.success, timedOut.success],
    expected: [false, false],
  })
})

test('runExecutable - captures stdout on success', async () => {
  const result = await runExecutable('echo', ['hello world'])

  assert({
    given: 'echo hello world',
    should: 'succeed',
    actual: result.success,
    expected: true,
  })

  assert({
    given: 'echo hello world',
    should: 'return stdout with trailing newline',
    actual: result.stdout,
    expected: 'hello world\n',
  })

  assert({
    given: 'echo hello world',
    should: 'return exit code 0',
    actual: result.code,
    expected: 0,
  })
})

test('runExecutable - no args defaults to empty', async () => {
  const result = await runExecutable('echo')

  assert({
    given: 'echo with no args',
    should: 'succeed',
    actual: result.success,
    expected: true,
  })
})

test('runExecutable - reports a nonzero exit', async () => {
  const result = await runExecutable('sh', ['-c', 'exit 42'])

  assert({
    given: 'a process that exits with code 42',
    should: 'not succeed',
    actual: result.success,
    expected: false,
  })
})

test('runExecutable - missing executable returns failure', async () => {
  const result = await runExecutable('zzz_nonexistent_executable_12345')

  assert({
    given: 'a missing executable',
    should: 'not succeed',
    actual: result.success,
    expected: false,
  })
})

test('runExecutable - captures stderr', async () => {
  const result = await runExecutable('sh', ['-c', 'echo oops >&2; exit 1'])

  assert({
    given: 'a process that writes to stderr',
    should: 'capture stderr',
    actual: result.stderr.includes('oops'),
    expected: true,
  })

  assert({
    given: 'a process that writes to stderr',
    should: 'not succeed',
    actual: result.success,
    expected: false,
  })
})

test('runExecutable - stdout and stderr are independent', async () => {
  const result = await runExecutable('sh', ['-c', 'echo out; echo err >&2'])

  assert({
    given: 'a process writing to both stdout and stderr',
    should: 'capture stdout',
    actual: result.stdout.includes('out'),
    expected: true,
  })

  assert({
    given: 'a process writing to both stdout and stderr',
    should: 'capture stderr',
    actual: result.stderr.includes('err'),
    expected: true,
  })
})

test('runExecutable - handles multi-line output', async () => {
  const result = await runExecutable('sh', ['-c', 'echo line1; echo line2; echo line3'])

  assert({
    given: 'a process with multi-line output',
    should: 'capture all lines',
    actual: result.stdout,
    expected: 'line1\nline2\nline3\n',
  })
})

test('runExecutable - env option reaches the child', async () => {
  const result = await runExecutable('printenv', ['SKY_RUN_EXECUTABLE_TEST_VAR'], {
    env: { SKY_RUN_EXECUTABLE_TEST_VAR: 'from-options' },
  })

  assert({
    given: 'an env entry passed via options',
    should: 'be visible to the child',
    actual: result.stdout,
    expected: 'from-options\n',
  })
})

test('runExecutable - env overrides preserve inherited variables', async () => {
  const result = await runExecutable('printenv', ['PATH'], {
    env: { SKY_RUN_EXECUTABLE_TEST_VAR: 'x' },
  })

  assert({
    given: 'an env option alongside inherited variables',
    should: 'still expose the inherited PATH',
    actual: result.success && result.stdout.trim().length > 0,
    expected: true,
  })
})

test('runExecutable - env option does not leak into the parent process', async () => {
  await runExecutable('printenv', ['SKY_RUN_EXECUTABLE_TEST_VAR'], {
    env: { SKY_RUN_EXECUTABLE_TEST_VAR: 'x' },
  })

  assert({
    given: 'a child-only env entry',
    should: 'not appear in process.env afterwards',
    actual: process.env.SKY_RUN_EXECUTABLE_TEST_VAR,
    expected: undefined,
  })
})

test('runExecutable - reports why a process could not start', async () => {
  const result = await runExecutable('definitely-missing-binary-xyz', ['--version'])

  assert({
    given: 'a binary that is not on PATH',
    should: 'fail',
    actual: result.success,
    expected: false,
  })

  assert({
    given: 'a binary that is not on PATH',
    should: 'carry the spawn failure in stderr rather than an empty string',
    actual: result.stderr.includes('definitely-missing-binary-xyz'),
    expected: true,
  })
})

test('runExecutableJSON - parses JSON outputs and returns null on invalid JSON or failed processes', async () => {
  assert({
    given: 'valid JSON values, invalid JSON, and a missing executable',
    should: 'parse valid JSON and return null for invalid output or failures',
    actual: [
      await runExecutableJSON('echo', ['{"key":"value"}']),
      await runExecutableJSON('echo', ['[1,2,3]']),
      await runExecutableJSON('echo', ['{"nested":{"a":1}}']),
      await runExecutableJSON('echo', ['not json']),
      await runExecutableJSON('zzz_nonexistent_executable_12345'),
    ],
    expected: [{ key: 'value' }, [1, 2, 3], { nested: { a: 1 } }, null, null],
  })
})
