/** Explicit, paid comparison on synthetic data. Requires an existing clean Sky base image. */
import process from 'node:process'
import { trial } from './assignmentTrial.ts'
import { withEvaluationVM } from './assignmentVM.ts'
import { migrationCases, migrationDecision, migrationTrial } from './migrationCases.ts'

const image = process.argv[2]
if (!image) throw new Error('Supply the path to a clean Sky base image.')
if (process.argv[3] && !migrationCases.some((s) => s === process.argv[3])) throw new Error('Unknown migration case.')
for (const scenario of migrationCases) {
  if (process.argv[3] && process.argv[3] !== scenario) continue
  try {
    const results = await migrationTrial(scenario, async (input, brief, probe) => {
      const { result, pi } = await withEvaluationVM(image, input, (run) => trial(brief, run, undefined, probe))
      console.log(JSON.stringify({ scenario, pi, missions: result.missions, accepted: result.accepted }))
      if (!result.accepted || !result.missions) throw new Error('No verified investigation. ' + result.summary)
      return migrationDecision(result.draft)
    })
    for (const result of results) {
      console.log(JSON.stringify({ scenario, ...result }))
      if (!result.correct) process.exitCode = 1
    }
  } catch (error) {
    console.error(scenario, error instanceof Error ? error.message : 'Evaluation failed.')
    process.exitCode = 1
  }
}
