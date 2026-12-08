import type { Page } from 'playwright'
import { z } from 'zod'
import { socialProfileUrl } from './types.ts'

export type DirectSocialNetwork = 'x' | 'instagram'

export const SocialProfileEvidence = z.object({
  network: z.enum(['x', 'instagram']),
  url: z.string().max(8000),
  handle: z.string().max(200),
  displayName: z.string().max(1000),
  text: z.string().max(40_000),
  links: z.array(z.string().max(2048)).max(50),
})
export type SocialProfileEvidence = z.infer<typeof SocialProfileEvidence>

function handleFromUrl(network: DirectSocialNetwork, url: string): string {
  const canonical = socialProfileUrl(network, url)
  const parsed = new URL(canonical)
  return parsed.pathname.split('/').filter(Boolean)[0] ?? ''
}

function cleanExternalLink(raw: string, network: DirectSocialNetwork): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
    const host = parsed.hostname.toLowerCase()
    if (!host.includes('.')) return null
    // Unwrap Instagram's outbound redirect wrapper (`l.instagram.com/?u=...`) when present.
    if (host === 'l.instagram.com' && parsed.searchParams.get('u')) {
      return cleanExternalLink(parsed.searchParams.get('u')!, network)
    }
    if (network === 'x' && /(?:^|\.)(?:x\.com|twitter\.com|t\.co)$/i.test(host)) return null
    if (network === 'instagram' && /(?:^|\.)(?:instagram\.com|meta\.com|facebook\.com)$/i.test(host)) return null
    return parsed.href
  } catch {
    return null
  }
}

/** Read only the selected X or Instagram profile header and bio, excluding feeds and suggestions. */
export async function readSocialProfileEvidence(
  page: Page,
  network: DirectSocialNetwork,
  url: string,
): Promise<SocialProfileEvidence> {
  const selected = socialProfileUrl(network, url)
  const handle = handleFromUrl(network, selected)
  const atTarget = () => {
    try {
      return socialProfileUrl(network, page.url()).toLowerCase() === selected.toLowerCase()
    } catch {
      return false
    }
  }
  if (!atTarget()) throw new Error(`The selected ${network} profile is not open`)

  const main = page.locator('main, [role="main"]').first()
  if (!(await main.isVisible())) throw new Error('Profile content unavailable')

  const captured = await main.evaluate(
    (element, params) => {
      const ignored = 'aside, nav, footer, script, style, form, input, textarea, [aria-hidden="true"], [role="dialog"]'
      const links: string[] = []
      const collectLinks = (root: Element) => {
        for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
          if (anchor.closest(ignored)) continue
          const href = anchor.getAttribute('href') ?? ''
          const text = anchor.innerText.trim()
          if (href) links.push(href)
          // X displays shortened t.co links with the real domain in anchor text.
          if (text && /^[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(text)) links.push(text)
        }
      }

      let displayName = ''
      let text = ''
      if (params.network === 'x') {
        const userName = element.querySelector('[data-testid="UserName"]')
        const bio = element.querySelector('[data-testid="UserDescription"]')
        const items = element.querySelector('[data-testid="UserProfileHeader_Items"]')
        const headerRoot =
          userName?.closest('[data-testid="primaryColumn"]')?.querySelector('[data-testid="UserName"]')?.parentElement
            ?.parentElement ?? element
        if (userName) {
          const spans = Array.from(userName.querySelectorAll('span'))
            .map((node) => node.textContent?.trim() ?? '')
            .filter((part) => part && !part.startsWith('@'))
          displayName = spans[0] ?? ''
        }
        const parts: string[] = []
        for (const block of [userName, bio, items]) {
          if (block) {
            parts.push(block.textContent?.trim() ?? '')
            collectLinks(block)
          }
        }
        text = parts.filter(Boolean).join('\n')
        if (!text) {
          const clone = headerRoot.cloneNode(true) as HTMLElement
          clone.querySelectorAll(ignored).forEach((node) => node.remove())
          clone.querySelectorAll('article').forEach((node) => node.remove())
          clone.querySelectorAll('p, li, h1, h2, h3, div, section').forEach((node) => node.append('\n'))
          text = clone.textContent ?? ''
          collectLinks(headerRoot)
        }
      } else {
        const header = element.querySelector('header') ?? element
        const heading = header.querySelector('h1, h2, [role="heading"]')
        displayName = heading?.textContent?.trim() ?? ''
        // Instagram often places the full name in a span below the handle heading.
        if (displayName.toLowerCase() === params.handle.toLowerCase()) {
          const candidates = Array.from(header.querySelectorAll('section span, div > span'))
            .map((node) => node.textContent?.trim() ?? '')
            .filter(
              (line) =>
                line &&
                line.length <= 80 &&
                line.toLowerCase() !== params.handle.toLowerCase() &&
                !/^\d[\d,.kKmM]*\s+(?:posts?|followers?|following)$/i.test(line) &&
                !/^(?:Follow|Message|Following|Edit profile|Share profile|Threads)$/i.test(line),
            )
          if (candidates[0]) displayName = candidates[0]
        }
        const clone = header.cloneNode(true) as HTMLElement
        clone.querySelectorAll(ignored).forEach((node) => node.remove())
        clone.querySelectorAll('p, li, h1, h2, h3, div, section, header').forEach((node) => node.append('\n'))
        text = clone.textContent ?? ''
        collectLinks(header)
      }
      return { displayName: displayName.slice(0, 1000), text, links: links.slice(0, 50) }
    },
    { network, handle },
  )

  if (!atTarget()) throw new Error(`The selected ${network} profile changed during capture`)
  const normalizedText = captured.text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n/g, '\n')
    .trim()
    .slice(0, 40_000)
  if (!normalizedText) throw new Error('Profile content is not readable yet')

  const title = (await page.title()).trim()
  let displayName = captured.displayName.trim()
  if (!displayName) {
    const titleMatch =
      network === 'x'
        ? title.match(/^(.+?)\s*\(@[^)]+\)\s*\/\s*X/i)
        : title.match(/^(.+?)\s*\(@[^)]+\)\s*[•·|–-]\s*Instagram/i)
    if (titleMatch?.[1]) displayName = titleMatch[1].trim()
  }
  if (!displayName || /^(?:Log in|Sign in|Sign up|X|Instagram)$/i.test(displayName)) {
    displayName = handle
  }

  const dedupedLinks = [
    ...new Set(captured.links.map((link) => cleanExternalLink(link, network)).filter((v): v is string => Boolean(v))),
  ]

  return {
    network,
    url: selected,
    handle,
    displayName,
    text: normalizedText,
    links: dedupedLinks,
  }
}
