export const PROVIDER_LABEL: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  ollama: 'Ollama',
  'lm-studio': 'LM Studio',
  cerebras: 'Cerebras',
  openrouter: 'OpenRouter',
  subq: 'SubQ',
  xai: 'xAI',
}

/** claude-opus-5-6 → Claude Opus 5.6 · gpt-5.5 → GPT 5.5 · subq-savant-1.5 → SubQ Savant 1.5 */
export function prettyModel(id: string): string {
  const joined = id
    .replace(/^deepseek\/deepseek-/i, 'DeepSeek-')
    .split(/[-/]/)
    .map((part) => {
      if (/^gpt/i.test(part)) return part.toUpperCase()
      if (/^tts$/i.test(part)) return 'TTS'
      if (/^subq$/i.test(part)) return 'SubQ'
      if (/^\d/.test(part)) return part
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(' ')
  return joined.replace(/ (\d+) (\d+)$/, ' $1.$2')
}
