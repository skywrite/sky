import { harnessNames, type DesktopOptions, type ReviewDefaults } from '#lib/coding/desktop.ts'

/** Keep a missing choice visible until the owner picks another one or refreshes. */
export function reviewChoices(desktop: DesktopOptions, selection: ReviewDefaults) {
  const { harness, space } = selection
  const missingHarness = !desktop.harnesses.includes(harness)
  const missingSpace = !!space && !desktop.spaces.some((item) => item.id === space)
  return {
    available: !missingHarness && !missingSpace,
    harnesses: [
      ...(missingHarness ? [{ value: harness, label: harnessNames[harness] + ' (unavailable)', disabled: true }] : []),
      ...desktop.harnesses.map((value) => ({ value, label: harnessNames[value] })),
    ],
    spaces: [
      ...(missingSpace ? [{ value: space, label: 'Space unavailable', disabled: true }] : []),
      ...desktop.spaces.map(({ id, name }) => ({ value: id, label: name })),
    ],
    harnessProblem: !desktop.harnesses.length
      ? 'Install Codex, Claude Code or Pi on this Mac, then refresh.'
      : missingHarness
        ? `Choose an installed harness or reinstall ${harnessNames[harness]} and refresh.`
        : undefined,
    spaceProblem:
      desktop.spaceProblem ??
      (!desktop.spaces.length
        ? 'Open a local Space in Herdr Desktop, then refresh.'
        : missingSpace
          ? 'Reopen the saved Space in Herdr Desktop and refresh, or choose another Space.'
          : undefined),
  }
}
