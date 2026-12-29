# ADR-0027: Pin the composer below the transcript, and keep developer settings in settings.json

- Status: Accepted
- Date: 2026-12-29
- Phase: 11a (`feat/ux-composer-layout`)
- Findings: UX-9, UX-10, and the wording half of UX-8

## Context

The UX audit found three problems with the sidebar's layout and settings.

- **UX-9: the answers sat below the fold.**
  - The order was toolbar, tips, prompt, Context, "Model and settings" and Run, then the answers, newest first.
  - On first run the tips took half of the view. At 200 % zoom the form filled it.
  - The request in progress appeared between the form and the history.
  - **Clear history** was a full button, the most prominent control after Run.
- **UX-10: three developer controls could each break a request.**
  - A free-text model field accepted a model that is not installed.
  - A tool-calling select offered `native`, which ADR-0002 and ADR-0012 record as unreliable with small models.
  - A temperature slider changed a value that the evaluation measures at 0.1 only.
  - The model could be chosen in three places.
- **UX-8: the view looks like a chat, but each request starts fresh.** On a laptop CPU every token in the prompt costs time, so no earlier turn is sent (ADR-0004). The sidebar did not say so.

The audit's Phase 11 has more than one pull request's worth of work. The maintainer delegated the split, which became three parts:

- **11a**, this one: the layout and the settings.
- **11b**: the input, meaning context chips, keys, an explicit selection, and a warning before sending while an applied file is unsaved.
- **11c**: a setup check and a visual pass with new screenshots.

The audit says the temperature "stays in settings.json", but there was no such setting. The slider was the only way to change it.

## Decision

**The transcript fills the view, oldest first, and the composer is pinned below it. The sidebar no longer changes settings: the model is a label that opens the picker of installed models, and tool calling and the temperature are settings.**

### The layout

- **The transcript** holds every request and its answer, labelled **Request** and **Answer**, oldest first. A request in progress is its last entry.
- **Where it scrolls.**
  - When the view opens, or an answer arrives, the newest request is shown from its start.
  - A request in progress is shown from its start, then followed at its end while the reader stays at the end.
  - The element shown from its start stays at the top when the view is resized, until the user scrolls. VS Code can resize a webview after its script has run, and text above the request then rewraps.
- **The composer** holds:
  - the prompt, two lines high, which grows as the user types, up to 40 % of the view
  - the Context field, with "Text selected in the editor is sent too." under it until 11b makes the selection explicit
  - the Ask | Edit toggle
  - the model's name and **Run**
- **The prompt's placeholder** says "Ask about this folder. Each request starts fresh: add the files it needs with @ in Context." That is the wording half of UX-8.
- **The empty state** replaces the tips. It offers three example requests, taken from the sample workspace. A click puts one in the prompt without sending it.
- **The view's title bar** gets **Stop**, shown while a request runs, and **Clear History**. Both are also in the Command Palette. The request's header keeps its own Stop.
- **The status line goes.** The timeline and the status bar already show a request's state. The status line's last job, the result of a card's **Check again**, is now a note on that card.

### The settings

- **The model** is a label beside Run that shows its name and opens the existing picker, which lists only installed models. The free-text field and its suggestions are gone. The status bar item opens the same picker.
- **Tool calling** stays the `localCodeAssistant.toolCalling` setting, now described as advanced.
- **The temperature** becomes the setting `localCodeAssistant.temperature`. It defaults to 0.1, goes from 0 to 1, and is described as advanced.
- **Run again** uses the values its request was sent with, as before.
- **Values the sidebar saved.** The sidebar kept its tool calling and temperature in VS Code's global state. The extension now drops them when it loads. If either one differs from its setting, the extension says so once: a notification with **Open Settings**, and a line in the output channel. It does not write the user's settings.
- **What the page can send shrinks.** A request carries only the prompt, the context entries and the mode. The page's `setModel` and `clearHistory` messages are gone, so a script injected into the sidebar can no longer change the model or clear the history (SEC-6).

## Alternatives considered

- **No temperature setting, always 0.1.** This is the simplest choice, and it matches the evaluation. The approved roadmap moves developer settings to settings.json instead, and the agent's protocol takes a temperature. Dropping it would remove a choice users had.
- **Copy the sidebar's saved values into the user's settings once**, as the audit suggests. A saved `native` is the strategy ADR-0002 records as unreliable, and copying it would keep that cause of failure. settings.json is the user's file, and an extension that writes it unasked surprises people. The notification says which value is no longer used, and keeping it takes one click.
- **Scroll to the end of the transcript**, as chat applications do. The end of the newest entry is its change card. In a small view, the request and the answer's first lines then scroll out of sight. At 200 % zoom only the card showed.
- **Keep Clear history in the page, made smaller.** VS Code's guidelines put a view's actions in its title bar.
- **Hide hints when the view is short.** Text that disappears at 200 % zoom is information lost to the users who zoom (WCAG 1.4.4 and 1.4.10).

## Consequences

- At 200 % zoom, in a view 390 pixels high, the composer takes about 57 % of the height. The newest request and the start of its answer show above it. 11b's context chips replace the Context label, its field and the selection note, which make up most of the rest.
- The saved history does not change. Only its order on screen does.
- The evaluation does not change. It calls the agent directly at temperature 0.1, and no task sends context.
- Unit tests cover:
  - the order of the page's parts and the entries
  - the scroll held through a resize
  - the examples and the model label
  - the narrowed messages and the retired values
  - the new menus and settings
- The integration tests, in VS Code 1.85.0 and stable, check two things:
  - The temperature and tool-calling settings reach the request.
  - Clear History asks before clearing, and does not ask when the history is empty.
- The README's demo, the timeline screenshots in docs/vscode.md and the UX audit's screenshots show the old layout until 11c's visual pass.
