---
created: 2026-12-06
updated: 2026-12-06
---

# A deck is described, then built by code

Looking at slides together ([2026-12-02](2026-12-02-slides-are-looked-at-with-the-write.md)) halved a deck
mission's steps and barely moved the clock.
The timing log showed why.
A model turn is a wait and then writing: 153 seconds waiting and 123 writing before that change, 144 and 99 after.
The turns it removed were the short ones.

What remained was the deck itself, written as Slides requests.
Four or five requests for every text box, about 3,000 tokens a slide, one slide a turn, twelve turns for ten slides.
Almost none of that length carries a decision.
Where a box sits and what it says is a decision.
The units, the field masks, the colors as fractions and the order of requests are not.

## What was built

- `#lib/google/slidesCompose.ts` — the description (`DeckSpec`), a pure compiler, and `composeSlides`, which sends
  the compiler's output.
  A slide is a list of elements.
  An element is one of `text`, `box`, `round`, `oval`, `line`, `image`, placed by `at: [x, y, width, height]` in
  points and styled by a named style plus its own keys.
  Inside words, `[[style|words]]` gives a range another style's look and `**words**` makes it bold.
  A line's end is a point or the id of a shape, and it attaches to the side that faces the other end.
- `compose_slides` in the agent's toolset: `title` starts a new deck, `presentationId` works in an existing one.
  It builds, adds the notes, looks at each slide it built and returns the reviews.
  Styles and images given once are remembered for the mission's later calls on that deck.
- The slides prompt: art first in one step, the whole deck in one call, flawed slides sent again together,
  the deck check once.

## Rules

- The agent decides every position, size, color and word.
  Nothing is templated; there are no layouts in the code.
- A slide sent again under its id replaces the old one where it sits.
  A fix never restates the slides that passed.
- What is wrong with a description is said per element before anything is sent, and a slide with a problem is
  never half-built.
  The other slides of the call still land, and the result says where to send the missing one.
- One write carries the whole call.
  When Google refuses it nothing has landed, so each slide is sent alone:
  the accepted ones land and each refused one names the element Google objected to.
- A change to a deck that already exists, and anything the description cannot say (a table, a linked chart),
  still goes through `batch_update_slides` with `inspect`.

## What the Slides API needed

- A slide can be deleted and created again under the same object id in one batch.
  That lets a fix keep the slide's id and place.
- A line from one point to another is its two distances as size and its first point as translation,
  with a scale of -1 on each axis it runs backwards along.
- A rectangle's connection sites are 0 top, 1 left, 2 bottom, 3 right.
  Rectangles keep a real connection, so a line follows when a person moves the box.
  Ellipses get a plain line to the facing side.
- A new shape wears the theme's fill and outline unless both are stated, as a color or as not rendered.
- Creating a presentation returns its one blank slide, so the build needs no outline read to remove it.

## Rejected

- **Fixed layouts placed by code.**
  The decks these missions build are custom diagrams, drawn backgrounds and brand styling.
  A layout library would have made them plainer; a description leaves the design with the agent.
- **A text notation of its own.**
  It would be shorter still, but it needs a grammar the model must learn and a parser that can misread.
  The description is JSON with short keys, which the tool call already carries.
- **Writing the slides at the same time in separate model calls.**
  Ten reviews sent together already slow each other on the mission's profile.
  One turn that writes the whole deck removes the waits without running anything at the same time.

## Verified

- `slidesCompose_test.ts` — marks become ranges.
  A text box, a shape, a connector, a free line and an image compile to the requests Google needs.
  Problems are named per element.
  A deck call appends, replaces in place and honors `after`.
  One write carries a deck and then its notes.
  A refused slide is isolated and explained, and a broken style sheet sends nothing.
- `tools_slides_test.ts` — a described deck comes back with one review per slide and counts as created.
  A flawed slide sent again replaces the old one using the remembered style.
  A broken description is reported with where to send the slide again.
- Side by side on one ten-slide brief, same profile and effort, alternating within one hour:

  | | Request by request | Described |
  |---|---|---|
  | Clock | 3:28, 3:44 | 1:25, 1:56 |
  | Steps | 23, 25 | 8, 10 |
  | Tokens written | 46k, 52k | 14k, 19k |
  | Tokens re-read | 865k, 949k | 141k, 261k |
  | Slides passing the first look | 5 and 5 of 10 | 6 and 5 of 10 |

  The owner judged the two pairs of decks equivalent.
- The same request-by-request run had taken 5:52 four days earlier.
  The provider's speed moves that much between days, so only pairs run within the hour mean anything.
- Through the real command, once this was in the tree: the same brief built in 1:40 and 7 steps.
  Ten slides went in one call, six were sent again, then one.

## What is left

Drawing the backgrounds is now the largest single writing turn: about 5,000 tokens of SVG for five or six images.
