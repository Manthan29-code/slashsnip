# SlashSnip — Custom Slash Commands

SlashSnip lets you save reusable prompts or text snippets and expand them with a trigger like `\gaps` anywhere you type. It is built as a Chrome Extension Manifest V3 app with a side panel for managing commands and a content script that watches editors and form fields for slash-trigger expansion.

## What We Made

We built a browser extension that:

- stores reusable commands in `chrome.storage.local`
- opens a side panel for creating, editing, deleting, searching, importing, and exporting commands
- expands triggers in rich editors such as ChatGPT, Claude, Gemini, Gmail, Notion, Slack web, and similar sites
- supports plain `<input>` and `<textarea>` fields too
- keeps the caret position with the `{cursor}` placeholder
- shows autocomplete suggestions while you are still typing a trigger
- underlines full matches in contenteditable editors and lets you accept them with a hover popup

## Why We Made It

Typing the same prompt, answer structure, or workflow text over and over is slow and error-prone. SlashSnip reduces that repetition by turning a short trigger into a full expansion without forcing you to leave the page you are working in.

It is also designed to behave like a native editor feature instead of a fragile DOM hack, so it can work on modern web apps that own their own editing model.

## Why You Should Use It

Use SlashSnip if you want:

- faster prompt writing in AI chat tools
- reusable templates for support replies, coding notes, signatures, or review comments
- one place to manage snippets instead of copying text from random documents
- reliable expansion behavior in rich web editors
- an import/export workflow so you can back up or share your snippet library

## How It Works

- **Side panel**: manage commands with CRUD, search, category grouping, import, and export.
- **Content script**: watches what you type and decides whether to show autocomplete, underline a full match, or expand a selected command.
- **Editor adapter**: performs replacements through the browser editing pipeline instead of directly mutating DOM text.
- **Trie lookup**: resolves prefix matches efficiently, including longest-match behavior like `\email` versus `\emailwork`.

## Architecture

SlashSnip is split into small pieces so each part has one job.

| File | Role |
| --- | --- |
| `manifest.json` | Registers the MV3 extension, permissions, content scripts, and side panel |
| `background.js` | Opens the side panel when the extension icon is clicked and seeds starter commands on install |
| `lib/trie.js` | Stores commands in a prefix trie for fast prefix lookup and longest-match resolution |
| `content/content.js` | Detects triggers, shows autocomplete, draws hover-underlines, and coordinates expansion |
| `content/editor-adapter.js` | Replaces text in editors and form fields using editor-safe input handling |
| `content/highlight-tracker.js` | Tracks underline ranges and hover hits for contenteditable editors |
| `content/content.css` | Styles the underline, dropdown, and hover popup |
| `sidepanel/sidepanel.js` | Handles command management, search, import, export, and validation |
| `sidepanel/sidepanel.html` | Hosts the management UI |

## Import JSON

The side panel includes an **Import JSON** feature. Import files must contain a JSON array of command objects.

Each command can use this shape:

```json
{
  "id": "c-1786501964650-gaps",
  "trigger": "gaps",
  "expansion": "Here's what I understand so far: {cursor}\n\nIdentify the gaps or misconceptions in my understanding and correct them directly.",
  "category": "Learning",
  "createdAt": 1786501964650
}
```

Example import file:

```json
[
  {
    "id": "c-1786501964650-gaps",
    "trigger": "gaps",
    "expansion": "Here's what I understand so far: {cursor}\n\nIdentify the gaps or misconceptions in my understanding and correct them directly.",
    "category": "Learning",
    "createdAt": 1786501964650
  },
  {
    "id": "c-1786501964651-debug",
    "trigger": "debug",
    "expansion": "Explain the issue step by step and include a likely root cause, how to confirm it, and the fix. {cursor}",
    "category": "Dev",
    "createdAt": 1786501964651
  }
]
```

Import behavior:

- valid entries are normalized and saved into `chrome.storage.local`
- duplicate triggers are handled during import based on whether you choose merge or replace
- invalid objects are skipped
- if a file contains no valid commands, the import is rejected

## Install in Chrome

1. Download or unzip the extension folder to a permanent location.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked**.
5. Select the `slashsnip` folder.
6. Click the extension icon to open the side panel and start adding commands.

## Install in Edge

1. Download or unzip the extension folder to a permanent location.
2. Open `edge://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked**.
5. Select the `slashsnip` folder.
6. Use the extension icon to open the side panel and manage your commands.

## Behavior Details

- Type `\` followed by letters or numbers to see autocomplete suggestions.
- Use Arrow Up, Arrow Down, Tab, Enter, or Escape to navigate or dismiss the dropdown.
- Finish a trigger in a contenteditable editor to get a wavy underline and hover accept popup.
- Use `{cursor}` anywhere in the expansion to place the caret exactly where you want after expansion.
- If `{cursor}` is not included, the caret lands at the end of the inserted text.

## Why It Does Not Break Rich Editors

Sites like ChatGPT, Claude, and Gemini use editors with their own internal document model. If an extension mutates the DOM directly, the editor can simply repaint over that change on the next render.

SlashSnip avoids that problem by selecting the target range and using the browser editing pipeline (`execCommand('insertText', ...)` with an InputEvent fallback) so the host editor stays in sync with the change.

The underline feature uses the CSS Custom Highlight API, which only paints the text range and does not modify the DOM.

## Undo

Expansion is performed as a single editing action, so in most editors it behaves like one undo step. Pressing Ctrl+Z usually restores the original trigger in one action.

## Known Limitations

- Hover-underline only works in contenteditable-based editors.
- Plain `<input>` and `<textarea>` fields use autocomplete only.
- Google Docs is out of scope because it renders text on canvas.
- Closed shadow roots are not reachable from extensions by design.
- Trigger lookup scans back about 60 characters for an unescaped `\`.
- Detection only runs when the caret is collapsed, not when text is selected.
- `chrome.storage.local` is not encrypted at rest.

## File Map

```
manifest.json                MV3 manifest
background.js                Opens side panel on icon click, seeds example commands
lib/trie.js                  Prefix trie for longest-match resolution and autocomplete
content/highlight-tracker.js Underline visuals via CSS Custom Highlight API
content/editor-adapter.js    Replacement logic for rich editors and form fields
content/content.js           Trigger detection, dropdown, hover popup wiring
content/content.css          Underline, dropdown, and popup styling
sidepanel/                   Command manager UI with CRUD, search, import/export
```
