import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import colors from 'picocolors'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { extractAudio, probeMedia, type MediaInfo } from '#lib/media/ffmpeg/mod.ts'
import { resolveExecutablePath, runExecutable } from '#lib/sys/mod.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import { exists, writeTextFile } from '#shared/fs/mod.ts'
import { transcribeAudio } from './lib/audio.ts'
import { desktopFilesByExt } from './lib/desktopFiles.ts'
import { glossaryKeywords, loadGlossary } from './lib/glossary.ts'
import { resolveTranscriptionModel } from './lib/models.ts'
import { clockLabel, runOptionsFor, TranscriptRun } from './lib/transcriptRun.ts'

// -----------------------------------------------------------------------------
// Params & Types
// -----------------------------------------------------------------------------

const AUDIO_EXTENSIONS = new Set(['.mp3', '.mp4', '.m4a', '.wav', '.webm', '.ogg', '.flac', '.aac', '.caf'])

const params = {
  file: Arg.string('Path to audio file (optional - uses newest audio file on Desktop if not provided)', {
    optional: true,
  }),
  output: Flag.string('Write to specific file path', {
    short: 'o',
    optional: true,
  }),
  save: Flag.bool('Auto-save to source directory with .md extension', {
    short: 's',
    default: false,
  }),
  delete: Flag.bool('Delete source audio file after transcription', {
    short: 'd',
    default: false,
  }),
  title: Flag.string('Title for the transcript', {
    short: 't',
    default: () => 'Transcript',
  }),
  provider: Flag.string('Override the saved transcription provider: openai, mistral, or macwhisper', {
    short: 'p',
    optional: true,
  }),
  diarize: Flag.bool('Enable speaker diarization (Mistral or supported MacWhisper models)', {
    default: false,
  }),
  // mri parses --no-glossary as {glossary: false}, so the flag must be
  // positive-named for the --no- spelling to work from the CLI.
  glossary: Flag.bool('Guide transcription with settled glossary vocabulary (openai only)', {
    default: true,
  }),
  fresh: Flag.bool('Start over: forget what an earlier run of this file already produced', {
    default: false,
  }),
  run: Flag.string('Run record key, passed down by the command that owns the run', {
    optional: true,
    hidden: true,
  }),
}

type Params = InferParams<typeof params>

type Result = {
  transcript: string
  inputFile: string
  outputPath: string | null
  durationSeconds: number | undefined
  language: string | undefined
  /** The run record's key — the sha256 of the recording — for whoever continues the run */
  run: string
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'audio:transcript:create': {
      params: Params
      result: Result
    }
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// Command
// -----------------------------------------------------------------------------

export default class AudioTranscriptCreateTask extends Command {
  static override description: CommandDescription = {
    name: 'audio:transcript:create',
    description: 'Create a transcript from an audio file using OpenAI, Mistral, or MacWhisper.',
    descriptionLong: [
      'Takes an audio file path, or if not provided, finds the newest audio file on the Desktop.',
      '',
      'Providers:',
      '  Uses the provider saved in Settings → AI → Speech & Audio → File Transcription (OpenAI initially).',
      '  - openai: Uses gpt-transcribe, guided by settled transcript-glossary',
      '    vocabulary (skip with --no-glossary)',
      '  - mistral: Uses voxtral-mini-latest model with optional speaker diarization',
      '  - macwhisper: Uses an installed local model selected in audio transcription settings',
      '',
      'By default, outputs to stdout for piping. Use --save to write a .md file next to the',
      'source audio, or --output to specify a custom path.',
    ],
    usage: [
      'sky audio:transcript:create recording.mp3           # Output to stdout (saved provider)',
      'sky audio:transcript:create recording.mp3 -p mistral # Use Mistral Voxtral',
      'sky audio:transcript:create recording.mp3 -p mistral --diarize # With speaker ID',
      'sky audio:transcript:create recording.mp3 --save    # Save as recording.md',
      'sky audio:transcript:create recording.mp3 -o out.md # Save to specific path',
      'sky audio:transcript:create recording.mp3 -sd       # Save and delete source',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output } = context
    const {
      file,
      title,
      output: outputPath,
      save,
      delete: deleteSource,
      provider,
      diarize,
      glossary: useGlossary,
      fresh,
      run: runKey,
    } = args

    let selected
    try {
      selected = resolveTranscriptionModel(loadSkyConfig().ai.models.transcription, provider)
    } catch (err) {
      return CommandResult.fail((err as Error).message)
    }

    // 1. Determine input file
    let inputFile: string
    if (file) {
      inputFile = file
    } else {
      output.log(colors.gray('No file specified, searching Desktop for audio files...'))
      const audioFiles = await desktopFilesByExt([...AUDIO_EXTENSIONS])
      if (audioFiles.length === 0) {
        return CommandResult.fail('No audio file found on Desktop. Please specify a file path.')
      }
      if (audioFiles.length > 1) {
        output.log(colors.gray(`${audioFiles.length} audio files on Desktop, using newest`))
      }
      inputFile = audioFiles[0].path
      output.log(colors.cyan(`Found: ${path.basename(inputFile)}`))
    }

    // 2. Verify file exists
    if (!(await exists(inputFile))) {
      return CommandResult.fail(`File not found: ${inputFile}`)
    }

    // The run record for this recording, keyed by its bytes: a rerun of the
    // same file — after a failure, a cancel, a restart — finds the transcript
    // an earlier run already paid for. Hashed before any conversion, so the
    // key is the file the person has.
    const runOptions = runOptionsFor(context)
    const run = await TranscriptRun.resolve(runKey, inputFile, runOptions)
    if (fresh) {
      await run.clear()
      output.log(colors.gray('Starting over.'))
    }

    output.log(colors.gray(`\nTranscribing: ${inputFile}`))
    const kept = await run.get('raw')

    // The extension can be wrong on a file dragged from Messages. Probe before
    // conversion or upload, and give the provider a filename matching the bytes.
    let media: MediaInfo | null = null
    let transcribeName = path.basename(inputFile)
    if (!kept) {
      try {
        media = await probeMedia(inputFile)
      } catch (err) {
        return CommandResult.error(err as Error, 'Could not read the audio recording')
      }
      if (!media.hasAudio) return CommandResult.fail('This file has no audio track.')
      if (!media.hasVideo) {
        const formats = media.formatName?.split(',') ?? []
        const extension = ['caf', 'mp4', 'mp3', 'wav', 'aac', 'ogg', 'flac', 'webm'].find((ext) =>
          formats.includes(ext),
        )
        if (!extension) return CommandResult.fail('This recording uses an unsupported audio container.')
        transcribeName = `${path.basename(inputFile, path.extname(inputFile))}.${extension}`
      }
    }

    // 3. Send only speech-sized audio from a video. The original recording owns the checkpoint.
    let transcribeFile = inputFile
    let tempConvertedFile: string | null = null
    if (media?.hasVideo) {
      output.stage('extract-audio', 'Extracting audio')
      await mkdir(run.dir, { recursive: true })
      tempConvertedFile = path.join(run.dir, `audio-${randomUUID()}.m4a`)
      try {
        context.signal?.throwIfAborted()
        transcribeFile = await extractAudio(inputFile, { outputPath: tempConvertedFile })
        transcribeName = `${path.parse(inputFile).name}.m4a`
        const limit = selected.maxUploadMb
        if (limit !== null && (await stat(transcribeFile)).size > limit * 1024 * 1024) {
          throw new Error(
            `The audio in ${path.basename(inputFile)} exceeds ${selected.label}'s ${limit} MB limit. Choose a shorter recording or supply its transcript.`,
          )
        }
      } catch (err) {
        await unlink(tempConvertedFile).catch(() => {})
        return CommandResult.error(err as Error)
      }
    } else if (media?.formatName?.split(',').includes('caf')) {
      const ffmpeg = await resolveExecutablePath('ffmpeg')
      if (!ffmpeg) {
        return CommandResult.fail('ffmpeg is required to convert .caf files. Install with: brew install ffmpeg')
      }

      // Conversion belongs to this run; never leave an audio copy beside the
      // source or substitute it for the original file returned to the caller.
      await mkdir(run.dir, { recursive: true })
      tempConvertedFile = path.join(run.dir, 'audio.m4a')
      output.log(colors.gray(`Converting .caf → .m4a...`))
      const result = await runExecutable(ffmpeg, ['-i', inputFile, '-y', '-c:a', 'aac', '-q:a', '2', tempConvertedFile])
      if (!result.success) {
        await unlink(tempConvertedFile).catch(() => {})
        return CommandResult.fail(`ffmpeg conversion failed: ${result.stderr}`)
      }
      transcribeFile = tempConvertedFile
      transcribeName = path.basename(tempConvertedFile)
    }

    // 4. Transcribe using selected provider — unless an earlier run of this
    // file already did, in which case its words are the transcript.
    const providerName = selected.label
    output.stage('transcribe', 'Transcribing', kept ? 'reused' : providerName)

    let transcriptText: string
    let durationSeconds: number | undefined
    let language: string | undefined
    let streamed = false

    if (kept) {
      transcriptText = kept.data.text
      durationSeconds = kept.data.durationSeconds
      language = kept.data.language
      output.log(colors.gray(`Transcript from ${clockLabel(kept.at, runOptions.now())}, reused.`))
    } else {
      let audioData: Uint8Array
      try {
        audioData = await readFile(transcribeFile)
      } catch (err) {
        if (tempConvertedFile) await unlink(tempConvertedFile).catch(() => {})
        return CommandResult.error(err as Error, `Failed to read audio file: ${transcribeFile}`)
      }

      output.log(colors.gray(`File size: ${(audioData.length / 1024 / 1024).toFixed(2)} MB`))

      try {
        // Only OpenAI currently receives glossary hints and streams progress.
        let keywords: string[] = []
        if (selected.provider === 'openai' && useGlossary) {
          const glossary = await loadGlossary()
          if (glossary) keywords = glossaryKeywords(glossary)
          if (keywords.length > 0) output.log(colors.gray(`Guiding with ${keywords.length} glossary terms`))
        }
        streamed = selected.provider === 'openai' && (context.compositionDepth > 0 || Boolean(outputPath || save))
        const result = await transcribeAudio(audioData, transcribeName, {
          model: selected.value,
          diarize,
          keywords,
          onDelta: streamed ? (text) => output.write(text) : undefined,
          signal: context.signal,
        })
        if (streamed) output.write('\n')
        transcriptText = result.text
        language = result.language
        durationSeconds = result.durationSeconds ?? media?.durationSeconds ?? undefined
      } catch (err) {
        const error = err as Error
        output.error(`Transcription error: ${error.message}`)
        return CommandResult.error(error, 'Failed to transcribe audio')
      } finally {
        if (tempConvertedFile) await unlink(tempConvertedFile).catch(() => {})
      }

      if (!transcriptText.trim()) {
        return CommandResult.fail('Transcription returned empty text')
      }

      // Kept the moment it exists: everything after this is cheap to redo, this was not.
      await run.put('raw', { text: transcriptText, durationSeconds, language })
    }

    output.log(colors.green(`\nTranscription complete!`))
    if (durationSeconds) {
      const minutes = Math.floor(durationSeconds / 60)
      const seconds = Math.floor(durationSeconds % 60)
      output.log(colors.gray(`Duration: ${minutes}m ${seconds}s`))
    }
    if (language) {
      output.log(colors.gray(`Language: ${language}`))
    }

    // 5. Build content with frontmatter
    const content = `---
title: ${title}
date: ${context.notebookNow.date}
source_file: ${path.basename(inputFile)}
duration_seconds: ${durationSeconds ?? 'unknown'}
language: ${language ?? 'unknown'}
---

${transcriptText}
`

    // 6. Determine output destination
    let finalOutputPath: string | null = null

    if (outputPath) {
      // Explicit output path provided
      finalOutputPath = outputPath
    } else if (save) {
      // Auto-save to source directory with .md extension
      const inputDir = path.dirname(inputFile)
      const inputBasename = path.basename(inputFile, path.extname(inputFile))
      finalOutputPath = path.join(inputDir, `${inputBasename}.md`)
    }

    // 7. Output
    if (finalOutputPath) {
      await writeTextFile(finalOutputPath, content)
      output.log(colors.green(`\nSaved to ${finalOutputPath}`))
    } else if (context.compositionDepth === 0) {
      // Default: stdout
      output.log('\n' + content)
    } else if (!streamed) {
      output.write(transcriptText + '\n')
    }

    // 8. Delete source file if requested
    if (deleteSource) {
      await unlink(inputFile)
      output.log(colors.yellow(`Deleted source: ${inputFile}`))
    }

    // Standalone, the transcript is the whole run; composed, the parent
    // carries the record on and forgets it when it files.
    if (context.compositionDepth === 0) await run.clear()

    return CommandResult.success({
      transcript: transcriptText,
      inputFile,
      outputPath: finalOutputPath,
      durationSeconds,
      language,
      run: run.key,
    })
  }
}
