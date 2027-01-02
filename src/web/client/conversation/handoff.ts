/** Carry only the request and conversation across builders. Access stays with the original draft. */
export function handoffText(
  request: string,
  exchanges: readonly { question: string; answer: string }[],
  pending?: string,
) {
  return [request, ...exchanges.map(({ question, answer }) => question + '\n' + answer), pending]
    .filter(Boolean)
    .join('\n\n')
}
