import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { resolveFilePath } from '#commands/lib/chat/fileTools.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import {
  exportMarkdownPdf,
  MARKDOWN_PDF_THEMES,
  type MarkdownPdf,
  type MarkdownPdfTheme,
} from '#lib/markdownPdf/mod.ts'

const params = {
  file: Arg.string('Path to the markdown file (absolute, ~/, or relative to the current folder)'),
  output: Flag.string('Output PDF path (default: ~/Desktop/<filename>.pdf)', { short: 'o' }),
  title: Flag.string('PDF title (default: derived from filename)', { short: 't' }),
  theme: Flag.string(`Theme: ${MARKDOWN_PDF_THEMES.join(', ')} (default: github)`, {
    default: () => 'github' as string,
  }),
}

type Params = InferParams<typeof params>
type Result = MarkdownPdf

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'markdown:pdf': { params: Params; result: Result }
  }
}

// Creates a new file and never replaces one, so it runs without a go.
@AIChatTool({ needsApproval: false })
export default class MarkdownPdfTask extends Command {
  static override description: CommandDescription = {
    name: 'markdown:pdf',
    description:
      'Convert a markdown file into a styled PDF. Renders pipe tables, inline <svg> charts and diagrams, and images from URLs, absolute or ~/ paths, or paths relative to the markdown file. Saves to the Desktop (or output) without replacing an existing file; returns the PDF path and any images that could not be loaded.',
    descriptionLong: [
      'Reads a markdown file, strips YAML frontmatter and HTML comments,',
      'converts it to HTML with a theme, and prints it to PDF with a headless',
      'Chromium (Playwright’s own, else an installed Chromium-family browser).',
      'An existing PDF is never replaced: a taken name gets a -2, -3… suffix.',
      '',
      `Available themes: ${MARKDOWN_PDF_THEMES.join(', ')}`,
    ],
    usage: [
      'sky markdown:pdf path/to/file.md                          # PDF with github theme',
      'sky markdown:pdf path/to/file.md --theme night            # PDF with night theme',
      'sky markdown:pdf path/to/file.md -o /tmp/out.pdf          # Custom output path',
      'sky markdown:pdf path/to/file.md -t "My Report"           # Custom title',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output } = context
    const theme = args.theme as MarkdownPdfTheme
    if (!MARKDOWN_PDF_THEMES.includes(theme)) {
      return CommandResult.fail(`Unknown theme "${theme}". Available: ${MARKDOWN_PDF_THEMES.join(', ')}`)
    }

    const cwd = context.env.SKY_USER_CWD ?? context.config.DIR_BASE
    const file = resolveFilePath(args.file, cwd)
    output.log(`Rendering ${file} to PDF (theme: ${theme})...`)
    const result = await exportMarkdownPdf(file, {
      output: args.output ? resolveFilePath(args.output, cwd) : undefined,
      title: args.title,
      theme,
    })
    output.log(`PDF exported to ${result.pdfPath}`)
    if (result.missingImages.length > 0) {
      output.log(`Could not load ${result.missingImages.length} image(s): ${result.missingImages.join(', ')}`)
    }
    return CommandResult.success(result)
  }
}
