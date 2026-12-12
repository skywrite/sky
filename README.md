---
created: 2026-04-05
updated: 2026-12-12
---

# Sky

**An open-source operating system for your life.**

I'm building Sky to help me run my life.

It's where I dump everything that's on my mind, keep track of my to-dos, and record the things I care about.
It's also where I go to think through a decision or figure out how to respond to someone.

Sky runs on your Mac.
The web app and CLI share a notebook of plain text files you own.
The more I put into my notebook, the more useful the AI becomes.
A note I wrote on Sunday can change the advice it gives me on Tuesday.

Today, Sky is becoming my second brain.
Eventually, I want it to be my Chief of Staff.
And one day, maybe the co-CEO of my life.

[Get started](#getting-started) · [How the notebook works](docs/overview.md) · [Privacy](PRIVACY.md)

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/today-mobile.png">
  <img src="docs/screenshots/today.png" alt="Today in Sky, with two priorities and a mix of work and personal to-dos">
</picture>

*The screenshots use a fictional notebook, including the people, conversations, and tracking data.*

## How I use Sky

### Run my day

I start in **Today**.
I pick the most important things to get done, see what's on my calendar, and keep work and personal tasks together.
As the day goes on, I can jot down a thought, take meeting notes, or start a chat from a task.
Sky brings the task, its notes, and its links into the conversation.

### Get things out of my head

I want to write something down once, forget about it, and still have it come back when it matters.

Say I lead a photo walk on Saturday and have a great time.
On Sunday I write in my journal that I spent six hours sorting photos and missed my long run.
On Tuesday a friend asks if we can do it again.

That's when I want to be able to ask Sky, **“What am I forgetting?”**

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/decision-mobile.png">
  <img src="docs/screenshots/decision.png"
       alt="Sky draws on Sunday’s journal and a 10K training plan to suggest a better date for the next photo walk">
</picture>

### Make a decision and draft a reply

In this case, the part worth doing again was the walk.
What if everyone picked one photo to share and I got my Sunday back?

Once I've decided what to say, I give Sky the gist.
I can edit the draft, ask for another take, or go back to an earlier version.
Sky learns how I write from the changes I make.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/draft-mobile.png">
  <img src="docs/screenshots/draft.png"
       alt="An editable email to Jane suggesting a July walk and a simpler way to share photos">
</picture>

### Track what matters to me

I can make a tracker for hours of sleep, miles run, or time spent on focused work.
I log each entry in Today and look at the trend over time.
If something catches my eye, I can bring those entries into Chat and ask what else was going on that week.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/tracking-mobile.png">
  <img src="docs/screenshots/tracking.png" alt="A 90-day sleep chart with a daily average of 7 hours and 16 minutes">
</picture>

### Look back at the week

I use my journal to think through what happened.
Sky can ask questions based on what I've been writing about and put together daily and weekly summaries.

The weekly review puts what happened next to the goals I set.
It's easy to remember that the walk sold out and forget what I gave up to make it happen.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/week-mobile.png">
  <img src="docs/screenshots/week.png"
       alt="A weekly review pairs the sold-out walk and progress on a field guide with a missed running goal">
</picture>

## Where I want to take this

**Imagine having an AI assistant that's been with you for ten years.**

It can look up what you promised someone last Tuesday.
It can also find the note you wrote five years ago about what you wanted your life to look like.

What would it notice about the way you spend your time now?
What would it suggest you stop doing?
What could you trust it to take off your plate?

## Your life belongs to you

I want to use Sky for the rest of my life.
That's a long time to depend on any one company, app, or AI model.

Your journal, notes, and day plans are Markdown files.
Tracking entries live in CSV files.
You can open them in your own editor, search them, and keep them if you ever stop using Sky.
By default, Sky keeps the notebook in `~/Sky` and attachments and app state in `~/Sky-Data`.

You choose the AI providers and supply your own keys.
When you use a cloud model, Sky sends it your request and the relevant notebook context.
Read more about [privacy](PRIVACY.md).

## Getting started

Sky runs from a Git clone on **macOS** with [Bun](https://bun.sh).
Follow the [installation guide](docs/INSTALL.md) to create your notebook and open **Today** in your browser.

If you use a coding agent, you can give it this prompt.

```text
Install Sky for me using this guide.
https://raw.githubusercontent.com/skywrite/sky/main/docs/INSTALL.md
```

Once you've connected an AI provider, try adding one to-do you've been putting off.
Hover over it and click the sparkle icon for **Get Sky’s help**.
Add a sentence about what's holding you up and ask for a first step.
You can do that before connecting a calendar or importing any history.

## Under the hood

The web app and CLI work on the same notebook.
For example, add a task from the terminal and it shows up in Today.

```bash
sky day:todo:add "Send the field guide to the printer"
```

You can also tell Sky about yourself with `sky journal:me:update`, start a conversation with `sky ai:chat`,
or explore the full command list with `sky cli:commands`.

## Documentation

- [Install](docs/INSTALL.md) · [Dependencies](docs/dependencies.md) · [Upgrade](docs/upgrade.md)
- [Notebook overview](docs/overview.md) · [Notebook time and file layout](docs/nbfs.md) · [Commands](docs/commands.md)
- [Architecture](docs/architecture.md) · [VS Code extension](extensions/vscode/README.md) · [Contributing](CONTRIBUTING.md)

## License

[Apache 2.0](LICENSE)
