# Usability check for the v2 extension

Release 2.0.0 is gated on this check (design note, testing layer 5). It is run with people, not automated: two or
three non-developers each do three tasks with no help. This page is the kit: who to invite, the setup, the script,
the tasks and what counts as done, what to write down, and how to decide.

## Who

Two or three people who test or present web apps but do not write their code: a tester, a product owner, a
designer or someone from support. Not the people who built the extension. Each session takes 30 minutes.

## Setup (before each session)

- A fresh Chrome profile with the extension installed from the release build (`nx build openapi-resource-devtools-v2`,
  Load unpacked, or the store's unlisted test item), so the welcome page opens as it will for real users.
- The participant's own screen and browser if possible; otherwise share the facilitator's.
- The site: the **Swagger Petstore** page (https://petstore3.swagger.io/) with the bundled demo pack, or a staging
  build of a real app with its pack. Use the same one for every participant.
- Recording on (screen and voice), with the participant's consent.

## Script

Read this out; do not explain the extension.

> Thanks for helping. We are testing the tool, not you: if something is hard, that is what we need to learn. Please
> think out loud while you work. I can't help during the tasks, but you can give up on a task at any time. Each task
> has about five minutes.

Then give each task on a card, one at a time.

## Tasks

| # | Card given to the participant | Done when (no help) |
| --- | --- | --- |
| 1 | "The pet list on this page can be empty. Make the page show an empty list." | GET /pet/findByStatus answers `[]` on the page ("Try it out" on Petstore, or the list in the app) |
| 2 | "You found something odd. Send a developer a report of what you see, without your password or e-mail in it." | A report file is saved (any format), and the participant can say where it is |
| 3 | "You are about to show the app in a meeting. Make the page show an error, then put everything back to normal." | An error state is shown, then All off (panel or page mark) is used and the real data is back |

Start every task from the same state: extension installed, nothing allowed yet for task 1; for tasks 2 and 3 the
site allowed and the demo pack added (reset with **Turn off on this site** and **Remove pack** between participants).

## What to write down

For each task: done or not, the time, and every place the participant hesitated, went the wrong way or said
something was unclear, in their words. Also:

- Where did they look first for the extension (toolbar, page, DevTools)?
- Did the welcome page help, or did they close it?
- Did they understand "Allow on this site" and Chrome's permission prompt?
- What do they call the things in the list? (Open decision 6: "situation" vs "state" vs "scenario".) Ask after
  task 1: "What would you call the things you switched on?"
- Did they notice the page mark, and know what it meant?

Copy this table once per participant:

| Task | Done | Time | Hesitations and quotes |
| --- | --- | --- | --- |
| 1 | | | |
| 2 | | | |
| 3 | | | |

## Deciding

- **Pass:** every participant finishes every task without help. Problems they hit are fixed or written up as
  issues, but do not block the release.
- **Fix and retest:** any task that a participant could not finish. Fix what stopped them, then run that task again
  with one new participant.
- Record the result (who, when, outcome, issues filed) at the end of this page, and tick it in
  `tools/openapi-resource-devtools-v2/store/listing.md` → Before submitting.

## Walkthrough before the sessions (2026-12-16)

A first-time walkthrough of the three tasks in Chromium with the release flow (welcome page, Petstore page, demo
pack), looking for what would stop someone new. Found and fixed before the sessions:

- There was no way to start without a pack from a developer: the panel now offers **Add the demo pack** (the
  generated Petstore pack, shipped in the extension), and a welcome page opens on install with four steps and the
  demo.
- After adding the demo pack, "Where the API is" offered to "Use https://…/api/v3", which is what the pack already
  used (a relative `/api/v3`): a choice that changes nothing. It is no longer offered when it is the same address.
- "All off" broke onto two lines in the narrow panel.
- The report's note box used a code font.

Left for the sessions to judge:

- Before a pack is added, the panel already shows Unreliable network, Report, Open a replay and Demo mode below the
  pack box. Possibly too much for a first visit.
- The pack has 67 situations in groups by API tag (`pet`, `store`, `user`); a non-developer may not know which one
  their screen uses. The search box helps if they think of it.

## Results

_Not run yet._
