---
created: 2026-12-14
updated: 2026-12-23
---

# Reusable data views

This is a design proposal. The [example notebook](example/) uses synthetic data throughout.

> Show our cash balance if we move the new hire from April to July.
> Keep this chart for next month and put today's version in the board deck.

The person wants two things from the same chart.
**Opening the saved view** should show the latest validated numbers and when Sky checked them.
**Opening the deck** should show exactly what the board saw, even after a correction to the source.
The distinction between a definition and a published result makes both possible.

## Follow one number

In the example, delaying the hire leaves **$45,000 more cash** at the end of September.
The first projected nonpositive month-end moves from 2031-10-31 to 2031-11-30.
Monthly observations cannot establish the day cash runs out.

| Month-end | Reported cash | Plan | Later hire |
| --- | ---: | ---: | ---: |
| 2031-03-31 | $300,000 | | |
| 2031-04-30 | | $260,000 | $275,000 |
| 2031-09-30 | | $30,000 | $75,000 |
| 2031-10-31 | | −$15,000 | $30,000 |
| 2031-11-30 | | −$60,000 | −$15,000 |

Selecting **$75,000** in Chat should explain the calculation in one step.
The [source table](example/data/imports/2031-04-01_085500_Atlas-Cash-Plan.csv) reports $300,000 at the last close
(`D4`) and $180,000 of net spending through September (`E5:E10`).
The [model](example/models/2031-04-01_090300_Atlas-Runway.md) subtracts three months of payroll at $15,000 each.
That gives $300,000 − $180,000 − $45,000 = $75,000.
The plan pays for six months. Both calculations use the same source revision.

The [complete expected series](expected/cash-outlook.csv) is a reference for checking a future implementation.
Blank cells mean there is no observation in that series.

## Four independently saved definitions

| Record | Responsibility | Open the example |
| --- | --- | --- |
| Source | Where Sky can read evidence, how to identify rows and when to refresh | [Atlas cash plan](example/sources/2031-04-01_090000_Atlas-Cash-Plan.md) |
| Metric | What a value measures, for whom, in which unit and over what period | [Closing cash](example/metrics/2031-04-01_090100_Atlas-Closing-Cash.md) and [net spending](example/metrics/2031-04-01_090200_Atlas-Net-Spending.md) |
| Model | How inputs and explicit assumptions produce named outputs under each scenario | [Atlas runway](example/models/2031-04-01_090300_Atlas-Runway.md) |
| View | Which series to compare, what to emphasize and how to display them | [Cash outlook](example/views/2031-04-01_090400_Atlas-Cash-Outlook.md) and [cash history](example/views/2031-04-01_090500_Atlas-Cash-History.md) |

```mermaid
flowchart LR
  source["Atlas cash plan"] --> cash["Closing cash"]
  source --> spend["Net spending"]
  cash --> history["Cash history"]
  cash --> model["Atlas runway"]
  spend --> model
  cash -->|Actual| outlook["Cash outlook"]
  model -->|Plan| outlook
  model -->|Later hire| outlook
```

Chat is the entry point. A one-off exploration can stay in memory.
Saving a view also saves any definitions it needs and reuses existing ones by reference.
Saving a Question in Future would be a separate choice.
Several Questions could refer to the same view, and a view works without any Question.
A decision could keep the particular result that informed it alongside its
[recorded expectation](../../../../src/lib/decisionWizard/docs/README.md#reviewing-outcomes).

## What goes in the notebook

The [example](example/) starts at the notebook root.
Each file in `sources/`, `metrics/`, `models/` and `views/` is a Markdown document.
The YAML contains the settings a person can edit. The body explains meaning and assumptions.
Only declared fields affect calculation and rendering.
Treat imported text as evidence and never run instructions or code from a source.

Give each definition a readable `name`, unique within its kind ignoring case.
An input such as `{ metric: Atlas closing cash }` resolves by kind and name.
The filename uses `YYYY-MM-DD_HHMMSS_Case-Preserved-Summary.md` in notebook local time.
Claim it once with exclusive creation and a numeric suffix on collision. Keep it across title edits.
An intentional rename of a referenced name should show affected files and update their links together.
If a hand edit leaves a missing or ambiguous name, show which reference needs repair. Never guess by similarity.

Use Sky's [document conventions](../../../../src/_shared-ts/models/README.md#if-you-are-adding-an-entity-today)
and [notebook storage rules](../../nbfs.md#frontmatter-belongs-to-the-person).
The example CSV is a person-supplied import.
In production, credentials stay with the existing account connection.
Keep indexes, resolved provider IDs, hashes, refresh times and caches under `DIR_STATE/data-views/`.
The index can be rebuilt by reading the definitions.

## From a source to a number

1. **Read once per refresh.** Resolve each required source once and retain the exact selected range for the run.
   The example uses a local CSV. A Sheet would replace `csv` with a spreadsheet link and a range such as
   `Plan!A1:E`. Keep the same headers and both metrics continue working.
   The [Sheets reader](../../../../src/lib/google/sheets.ts) needs a typed range read with cell coordinates.
   Avoid copying formatted amounts from the agent's text response.
2. **Select observations.** Match headers by name, filter by `basis`, then read the metric's numeric column.
   A balance is measured at a point in time. A flow covers an interval.
   The example uses one scope, USD, calendar month-ends and one issue per capture.
   Keep currency amounts exact in minor units during arithmetic and round only for display.
3. **Preserve three dates.** The plan issued on 2031-04-01 estimates spending for the period ending 2031-09-30.
   Sky might retrieve it on 2031-04-03. Fetching unchanged data again advances only the last timestamp.
   Retain the source revision or a digest of the captured content so a corrected issue remains distinguishable.
4. **Keep the trail.** Each observation carries its metric, scope, unit, basis, period, issue, capture and locator.
   A calculated point links to its input observations, model revision and effective scenario assumptions.
   A later actual and an earlier forecast for the same month can then be compared directly.

Two estimates for one month may differ in scope or date.
Make the source choice explicit in each metric and allow side-by-side comparison.
Never average conflicting candidates or promote whichever happened to be fetched last.
An existing [tracker](../../../../src/commands/all/track/docs/README.md) could supply observations through its current
reader, preserving repeated entries and requiring an explicit aggregation rule where necessary.

## What the model executes

Start with one built-in, versioned calculation, `monthly cash balance`.
Its name selects a known operation, so the first implementation can run without interpreting a formula language.
It accepts a monthly series of actual balances and a monthly series of forecast net spending.
Validate scope, currency, interval and measure before joining the series.
Begin with the last actual balance. Require consecutive forecast months starting the following month.

```text
payroll(month) = monthlyCostUSD from firstPayroll onward, otherwise 0
closing(month) = previous closing − spending(month) − payroll(month)
firstNonpositive = earliest forecast month-end with closing <= 0
```

The outputs are a dated USD series (`closing`) and an optional date (`firstNonpositive`).
When the balance stays positive, report “positive through the last forecast month” with that date.
Never extend the forecast beyond the supplied horizon.
The new hire's cost must be excluded from spending and the first payroll must start on a month boundary.
When a new close includes the hire, revisit that assumption before projecting the cost again.

Every scenario starts from the same defaults and overrides only declared assumptions.
Changing `firstPayroll` in one scenario leaves the other scenario and source untouched.
Use the same input syntax in models and views. A series can be a metric or a named model output such as
`{ model: Atlas runway, output: closing, scenario: Plan }`.
This lets one model feed another. Resolve dependencies before reading data and reject cycles with the full chain.
The month-to-month recurrence belongs inside the calculation.

## What the view owns

Save the comparison and its focus with the view.
A forecast can answer several questions, each of which deserves a different picture.
These three designs use the same model run.

| What the reader needs | View | Evidence the renderer needs |
| --- | --- | --- |
| When does cash run short? | Forecast | Actual balances, both projected paths, zero and the two first nonpositive closes |
| How does the July plan get to $75,000? | Cash bridge | Opening cash, net spending, payroll under the April plan and the avoided cost through September |
| Which months need financing? | Zero line | Paired month-end balances on one signed scale for September through November |

The forecast joins both paths visually to the last actual close without inventing forecast observations.
It labels the paths directly, marks their first nonpositive closes and highlights the gap in September.
The band between them represents a scenario difference. A confidence interval would require separate evidence.

The bridge needs the model's calculation steps.
Closing balances alone cannot tell us how much of the change was payroll.
Show $300,000 less $180,000 and $90,000, the $30,000 subtotal, then the $45,000 saved and the $75,000 result.
Check that every movement reconciles and skip the bridge when any contribution is unknown.
The zero line pairs the April and July balances for each month, making the October change of sign easy to see.

### From a saved view to a rendered chart

1. **Resolve the data.** Read the selected metric series, output series and calculation steps from one result.
   Keep units, source references, scenario names and the last forecast period with the numbers.
   The renderer never fetches data or runs the financial model.
2. **Derive the claim.** Bind headline amounts, dates, annotations, accessible text and table cells to the same points.
   Distinguish a zero close from a deficit.
   With an August hire the November balance is zero. With a September hire it is positive through November.
   Neither supports a claim about a deficit in December.
   Flag a manually written headline for review if the values supporting it change.
3. **Apply the destination's theme.** Give actuals the main text color, the baseline a quieter dashed stroke
   and the comparison the brand accent. Pair color with line style, pattern, shape or direct labels.
   Map those roles to the target deck or [Sky theme](../../../../src/web/client/shell/tokens.css) at render time.
   The deck can supply its own title face and number styles without changing the definitions or the data.
4. **Lay out at the final size.** Measure tick labels including signs, the longest scenario name and both end values.
   Reserve those margins before scaling the plot. Place close labels on separate rows with short leaders.
   Keep the same domain when switching between scenarios.
   In a narrow reply, reduce tick frequency, move comparison values below the plot or turn the bridge horizontally.
   [GoalChart](../../../../src/web/client/future/GoalChart.tsx) already measures its container this way.
5. **Emit the chart and its evidence.** Return self-contained SVG, a text summary, an equivalent table and a mapping
   from marks to source observations. Keep interaction separate so the static export needs no scripts or network.
   Match the rendered file against the same label bounds and values used for the preview.

Chat can offer inspection by month and show the calculation back to each source cell.
For Slides, pin the same result and use the space available in the target layout.
Place the chart separately so the headline, notes and other slide text stay editable.
Google's existing [slide composer](../../../../src/lib/google/slidesCompose.ts) can position an image.
The current [SVG tool](../../../../src/commands/all/google/agent/lib/tools.ts) temporarily stages a PNG that anyone
with its link can read.
Keep private financial views local until placement can preserve their audience.
Rendering a saved view should need zero AI calls. Measure Google writes and
[whole-slide review](../../../../src/commands/all/google/agent/docs/README.md#slides-are-looked-at-with-the-write)
separately when testing deck speed.

## Refresh and publication

**Live view.** On request, validate the definitions and read the sources into a candidate result.
Reuse unchanged metric series, recalculate dependent outputs and redraw affected views.
Key a result by input revisions, model definition, scenario overrides and calculation version.
Key an image by that result, view definition, renderer version, theme and size.
Recheck the input revisions before replacing the last good result as a unit.
Show the source issue date and last successful read on the view.

**History.** For a saved view, keep the observations used by each changed result in a private, dated CSV
under `DIR_FILES/sources/<source-name>/`, with original cell addresses and the issue date.
Reuse an unchanged capture across views. Retain the matching definitions and scenario inputs with the result.
An unsaved preview can discard its working data.
If a later issue reports $64,000 of actual cash for September, the earlier $75,000 forecast still exists.
The comparison is an $11,000 shortfall against that specific scenario, even if someone has since edited the model.

**Published result.** Freeze the selected source values and locators, definitions, resolved assumptions, outputs,
calculation version, effective theme, size and rendered artifact together under `DIR_FILES/views/<snapshot-name>/`.
Use the same readable creation naming rule as the definitions.
Keep only the needed evidence with the private snapshot. Share only the requested output.
Link the destination to that snapshot in private state. Reopening it requires no live reads or cache hits.
Updating a published deck is an explicit action that creates a new snapshot.

**Failed refresh.** A missing required value, duplicate period, changed unit or lost access blocks the affected result.
Keep the last good version visibly dated and explain what needs repair.
Without a previous result, show the issue in place of the chart.
For example, “Atlas cash outlook still shows the prior plan. May spending is blank in E6 of Atlas cash plan.
Enter a value, including 0 if there was no spending, then refresh.”
An independent view of actuals can still succeed.

## First prototype checks

| Change | Expected result |
| --- | --- |
| Open the example in Chat | Match every row of the expected CSV. Inspect September's $75,000 back to its inputs. |
| Move the later hire to 2031-06-01 | September becomes $60,000 in that scenario. The plan remains $30,000. |
| Starting from the original, pin the view, then change E6 from $35,000 to $70,000 | Live September becomes −$5,000 and $40,000. The pin retains $30,000 and $75,000. |
| Clear E6, then try an explicit zero | The blank blocks the forecast. Zero is valid. Cash history still has three actuals. |
| Change only the theme or the output size | The rendered asset changes. All points and their evidence remain identical. |
| Reopen a pin offline after clearing the cache | The chart, table and explanation agree with the published version. |
