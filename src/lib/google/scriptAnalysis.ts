import { parse, type AnyNode } from 'acorn'
import { parse as parseHtml } from 'node-html-parser'
import type { ScriptFile } from './appsScript.ts'

// Best effort, applied to the whole file before analysis or pagination so boundaries cannot split a match.
export function redactScriptSource(source: string): string {
  return source
    .replace(
      /-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----/g,
      (match) => '[redacted]' + '\n'.repeat(match.split('\n').length - 1),
    )
    .replace(
      /(\b[\w$]*(?:secret|password|passwd|token|api[_-]?key|private[_-]?key|authorization)[\w$]*["']?\s*[:=]\s*)(['"`])(?:\\.|(?!\2)[^\\\r\n])*\2/gi,
      '$1$2[redacted]$2',
    )
    .replace(/\bBearer [\w.+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:AIza[\w-]{35}|ya29\.[\w.-]+)\b/g, '[redacted]')
    .replace(/(https?:\/\/[^\s?'"`]+)\?[^\s'"`]*/gi, '$1?[redacted]')
}

function qualifiedName(node: AnyNode): string {
  if (node.type === 'Identifier') return node.name
  if (node.type === 'CallExpression') return qualifiedName(node.callee)
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    return [qualifiedName(node.object), node.property.name].filter(Boolean).join('.')
  }
  return ''
}

function literal(node?: AnyNode) {
  if (node?.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return node.value
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0]?.value.cooked
}

function host(input: unknown) {
  if (typeof input === 'string' && URL.canParse(input)) return new URL(input).hostname || undefined
}

const RANGE_CALLS = new Set([
  'openById',
  'getSheetByName',
  'getRange',
  'getRangeByName',
  'getRangeList',
  'newTrigger',
  'createTemplateFromFile',
  'createHtmlOutputFromFile',
])
const SHEET_METHOD =
  /^(?:get|set)(?:ActiveSheet|Sheets?|DataRange|LastRow|LastColumn|DisplayValues?|Values?|Formulas?|NamedRanges?)$|^(?:appendRow|clearContent|deleteRows?)$/

function callDetail(call: string, node: Extract<AnyNode, { type: 'CallExpression' }>) {
  const method = call.split('.').at(-1)!
  const args = node.arguments.map(literal)
  if (method === 'openByUrl') {
    const id = /docs\.google\.com\/spreadsheets\/d\/([\w-]+)/.exec(String(args[0]))?.[1]
    return { spreadsheetId: id ?? 'dynamic or unrecognized' }
  }
  if (RANGE_CALLS.has(method)) return { arguments: args.map((value) => value ?? '<dynamic>') }
  if (call.startsWith('UrlFetchApp.')) return { host: host(args[0]) ?? '<dynamic>' }
  if (call.startsWith('google.script.run.')) {
    if (['withSuccessHandler', 'withFailureHandler', 'withUserObject'].includes(method)) return
    return { serverFunction: method }
  }
  if (
    SHEET_METHOD.test(method) ||
    /^(?:\w+(?:App|Service)|Sheets|Drive|Gmail|Calendar)\./.test(call) ||
    node.callee.type === 'Identifier'
  )
    return {}
}

interface Reference {
  line: number
  within: string
  call: string
  host?: string
  arguments?: (string | number)[]
  serverFunction?: string
  spreadsheetId?: string
}

export function analyzeScriptFile(file: ScriptFile) {
  const functions = new Map<string, { name: string; line?: number; parameters?: string[] }>()
  for (const fn of file.functionSet?.values ?? []) functions.set(fn.name, fn)
  const references: Reference[] = []
  const warnings: string[] = []
  const visit = (node: AnyNode, within: string, lineOffset: number) => {
    const line = (node.loc?.start.line ?? 1) + lineOffset
    if (node.type === 'FunctionDeclaration' && node.id) {
      within = node.id.name
      functions.set(within, {
        name: within,
        line,
        parameters: node.params.map((param) => (param.type === 'Identifier' ? param.name : '…')),
      })
    } else if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression')
    ) {
      within = node.id.name
      functions.set(within, { name: within, line })
    } else if (node.type === 'CallExpression') {
      const call = qualifiedName(node.callee)
      const detail = callDetail(call, node)
      if (call && detail) references.push({ line, within, call, ...detail })
    }
    // Walk only syntax nodes. Static inspection must never evaluate a script or load a dependency.
    for (const child of Object.values(node)) {
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item && typeof item === 'object' && typeof item.type === 'string') visit(item, within, lineOffset)
      }
    }
  }
  const inspect = (js: string, lineOffset = 0) => {
    try {
      visit(parse(js, { ecmaVersion: 'latest', locations: true }), '<top level>', lineOffset)
    } catch {
      warnings.push(`Could not fully parse JavaScript starting on line ${lineOffset + 1}. Review the source manually.`)
    }
  }

  if (file.type === 'SERVER_JS') inspect(file.source)
  if (file.type === 'HTML') {
    const html = parseHtml(file.source)
    for (const script of html.querySelectorAll('script')) {
      const offset = file.source.slice(0, script.range[0]).split('\n').length - 1
      const src = script.getAttribute('src')
      if (src)
        references.push({
          line: offset + 1,
          within: 'HTML',
          call: 'script src',
          host: host(src) ?? '<relative or dynamic>',
        })
      else inspect(script.rawText, offset)
    }
    if (file.source.includes('<?')) warnings.push('Templated HTML may contain additional server-side code.')
  }
  return { functions: [...functions.values()], references, warnings }
}

export function scriptManifest(files: ScriptFile[]) {
  const manifest = files.find((file) => file.type === 'JSON' && file.name === 'appsscript.json')
  if (!manifest) return { warning: 'No appsscript.json in this revision.' }
  try {
    const { timeZone, runtimeVersion, oauthScopes, dependencies, webapp } = JSON.parse(manifest.source)
    return { timeZone, runtimeVersion, oauthScopes, dependencies, webapp }
  } catch {
    return { warning: 'Could not parse appsscript.json.' }
  }
}
