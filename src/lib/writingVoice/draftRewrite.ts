const MAX_SELECTION_EXCERPT = 120

export interface FormattedRewrite {
  modelInstruction: string
  ownerDirection: string
}

/**
 * Turn an owner's quick rewrite instruction (and optional highlighted excerpt) into both the
 * model-facing instruction for Ghostwriter and a concise owner direction stored on the version.
 */
export function formatRewriteInstruction(instruction: string, selection?: string): FormattedRewrite {
  const cleanInstruction = instruction.trim()
  const cleanSelection = selection?.trim()
  if (!cleanSelection) return { modelInstruction: cleanInstruction, ownerDirection: cleanInstruction }
  const short =
    cleanSelection.length > MAX_SELECTION_EXCERPT
      ? `${cleanSelection.slice(0, MAX_SELECTION_EXCERPT - 1).trimEnd()}…`
      : cleanSelection
  return {
    modelInstruction: `Focus on this excerpt from the draft:\n"${cleanSelection}"\n\nDirection: ${cleanInstruction}\n\nKeep the rest of the draft intact except for any small adjustment needed so it flows naturally.`,
    ownerDirection: `${cleanInstruction} (on “${short}”)`,
  }
}
