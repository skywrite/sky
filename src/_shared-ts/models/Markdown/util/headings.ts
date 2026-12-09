interface Heading {
  line: number
  level: number
  text: string
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/

/** Headings outside fenced code, by line. The pattern captures the marker and title. */
export function markdownHeadings(lines: string[], pattern = HEADING): Heading[] {
  const found: Heading[] = []
  let fence = ''
  lines.forEach((line, index) => {
    const marker = line.match(FENCE)?.[1]
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = ''
    } else if (marker) {
      fence = marker
    } else {
      const heading = line.match(pattern)
      if (heading) found.push({ line: index, level: heading[1].length, text: heading[2] ?? '' })
    }
  })
  return found
}
