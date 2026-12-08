---
created: 2026-12-07
updated: 2026-12-08
---

# Podcasts — two hosts, recorded from a script

A podcast is a conversation between two hosts, recorded from a written script and saved as one audio file.
The chat's own model writes the script; `ai:podcast` only records it.
The episode then shows in Sky Made with a player
(see the [Sky Made design](../../../service/handler/made/docs/README.md#podcasts-and-the-player)).

## How an episode is made

1. `script.ts` reads the script.
   Each line is one turn and starts `A:` (the host who asks) or `B:` (the host who answers).
   A `# heading` line starts a new part and names it.
   Any other line is refused, since the voices would read it aloud.
2. `episode.ts` records each part with one request to Google (`speak.ts`), three at a time,
   and joins the recordings in the script's order with half a second of quiet between them (`wav.ts`).
3. The joined sound is saved as `.m4a` through the Mac's own `afconvert`, so nothing has to be installed.
   Where that is missing or fails, the recording is kept as `.wav`.
   An existing file is never replaced.

## Why each part is its own recording

Google's speech model (`gemini-3.8-flash-tts`) records two voices together in one request.
That is what lets a host laugh at the other's line or come in quickly.
Recording line by line and joining the lines loses it, so a part is never split below a request.

One request has limits, as Google's documentation gave them on 2026-12-05:

- Two speakers at most, and only Google's built-in voices.
- At most 16,384 audio tokens out, at 25 tokens a second: about eleven minutes.
- No timings come back, so a single recording cannot say where a subject starts.

The eleven minutes were not enforced on 2026-12-07: one request for a script of 2,800 words came back whole,
fifteen minutes long, with 22,955 audio tokens and `finishReason: STOP`.
That is more than the documentation promises, so nothing here leans on it.
`script.ts` holds a part to 1,200 words, which stays inside eleven minutes at the slowest pace measured,
and `speak.ts` fails any recording whose `finishReason` is not `STOP`, since one cut short would otherwise pass as finished.

Recording by part gives what one request cannot.
Each part's start is counted in samples and is exact, so the player can jump to it;
a long script is not held to one request;
and parts record side by side: a one-minute episode in three parts took about seven seconds.

The cost is a join between parts.
Each recording starts fresh, so the hosts' energy can shift a little across a join.
On a three-part test the parts' loudness stayed within 2 dB of each other,
and a model asked to listen for the joins heard no click or cut-off word, but did hear the shift in tone.
Parts change where the subject changes, which is where a shift is least out of place.
If the joins are ever judged to cost more than the exact starts are worth,
a script that fits one request can be recorded in one go, with its parts' starts estimated from the words.

## Things worth knowing before changing it

- **The voices are the hosts.**
  `PODCAST_VOICES` in `speak.ts` (`Aoede` for Host A, `Zubenelgenubi` for Host B) are the shipped defaults,
  picked by ear from clips of several pairs side by side.
  The owner can change either host and audition female, male, and two-host samples under
  Settings › AI › Speech & audio › Podcasts (`podcast.voices.A` and `podcast.voices.B`);
  each episode resolves the configured pair once before recording its parts, and samples cache under `<state>/podcast/samples/`.
- **The pace is measured.**
  These two voices speak 135 to 140 words a minute in a quick exchange of short lines, and up to 180 when turns run long.
  `script.ts` takes 160 for the lengths the tool quotes, and the slowest pace for the limit on a part.
- **Sound marks are sounds.**
  `<laugh>`, `<sigh>` and `<short pause>` inside a line, and the other host's `|mm-hm|` under it,
  come out as sounds and are never read as words.
  A long delivery note makes a voice drift, so a note is held to a few words.
- **Spend is logged by hand.**
  The usage log's middleware sees language-model calls only.
  A speech call reports its token counts in the raw response alone, and `speak.ts` writes them to the usage log from there.
- **The price changes.**
  As read on 2026-12-05, audio out costs $9.00 per million tokens through 2026-12-31 and twice that from 2027-01-01:
  about 1.4 cents a minute of episode, then 2.7.
