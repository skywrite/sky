---
created: 2026-12-02
updated: 2026-12-05
---

# Slides are looked at with the write

On a deck with many slides, a separate review request after every write can run down the mission's step allowance.
Each review requires rendering, a model judgment, and an additional agent turn that replays the conversation.
The largest costs are preparing the Slides requests and reviewing their visual result.

## What was built

- `batch_update_slides` takes `inspect`, a list of slide ids.
  Once the write has landed, those slides are rendered and reviewed six at a time (`lib/slideReview.ts`),
  and each review returns in the write's result.
- The prompt builds every slide first and names all of them on the batch that completes the deck.
  Each fix names only the slides it touched.
- `inspect_deck_visually` renders its slides together instead of one after another.
- The reviews after one write share a two-minute budget, inside the three-minute tool timer.
  A slide not looked at in time, or one Google can no longer render, says so beside the other reviews.

## Rules

- A write is never followed by a turn that only asks for a look.
  The look rides on the write.
- A write that landed is never reported as failed because a look failed.
  Its result says the write applied and names the slides still to look at, so the agent does not send it again.
- The reviewer, its prompt and its fresh context per slide are unchanged.
  Only when it runs changed.
- `inspect_slide_visually` stays for looking without writing: review missions and questions with a `purpose`.

## Review concurrency

Reviews run in groups of up to six.
Parallel reviews reduce the cost of waiting for each slide in turn, and bounding concurrency limits how many requests
can be outstanding at once.
Provider latency varies even at a concurrency of one, so the overall review budget still governs the tool's response.

## Rejected

- **Building a .pptx or Keynote file instead.**
  Changing the write transport would still leave the costs of model generation and visual review.
  A converted file also loses linked charts and the object ids later edits target.
- **Fixed layouts placed by code.**
  The standard recipes could be compiled from a slide list, as fonts and sizes are for Docs.
  The decks these missions build are mostly custom diagrams, drawn backgrounds and brand styling.
  No fixed layout reproduces those.
- **A look after every slide, folded into its write.**
  Feedback would arrive early, at the cost of repeating the render and review cycle for each slide.

## Verified

- `slideReview_test.ts` — results keep input order under a limit.
  A review that never answers gives way to the budget while the others return.
  A malformed `inspect` list is named.
- `tools_slides_test.ts` — one write, then one review per named slide, in order.
  A slide Google no longer has reports why without failing the write.
  No list means no rendering, and a bad list is refused before writing.
  The whole-deck review shows slides in deck order though their pictures arrive out of order.

## What is left

Folding inspection into the write reduces agent turns and replayed context.
Wall-clock time still depends on provider latency and the amount of Slides request JSON the model must write.
Slides elements often take several requests each, which leaves room for a more compact representation that code expands.
