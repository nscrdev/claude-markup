# markup

A Claude Code mod for the desktop app: mark up images in a pane beside the chat and send the annotations back to Claude.

## Use

- `/markup <image or folder paths>` opens images on the canvas. `/markup paste` takes the clipboard image, `/markup shot` a region screenshot, `/markup clear` empties it. Sending an image in chat with the single word `markup` opens it too, and you can paste or drop images straight onto the canvas.
- Each chat has a canvas of its own: its images, marks and Claude's verdicts are separate from other chats', and what you send goes back to the chat whose canvas you sent it from.
- The canvas is a page in the Claude app's built-in browser pane. A mod cannot open that pane itself, so the first time Claude is asked to open it; after that it stays open and new images appear as tabs.
- Zoom and pan as in an image editor: pinch, or scroll with `Cmd` (`Ctrl` on Windows) held, zooms at the pointer; two-finger scroll, `Space`-drag or middle-drag pans; `Cmd+0` fits.
- Draw: pen `P`, highlight `H`, line `L`, arrow `A`, box `R`, ellipse `E`, text `T`, numbered pin with a note `N`, callout `C` (drag from the label to what it points at). Hold `Shift` for straight lines and squares. `1-8` pick a colour, `[ ]` the thickness.
- Edit: select `V` to move a shape, drag its handles to reshape it, restyle it, `Cmd+D` duplicate, `Delete` remove; double-click words to edit them. Erase `X`. Crop `K` limits what is sent to one region. `Cmd+Z` / `Shift+Cmd+Z` undo and redo.
- **Send to Claude** (`Cmd+Enter`) flattens each marked image to a PNG under `~/.claude/markup/out/` and sends a message listing every mark, numbered, with pixel coordinates in the original image.
- Review loop: Claude can report each numbered mark as done or skipped (`mcp__markup__resolve`), which shows as a badge on the mark and in the list, and can open a new version of an image (`mcp__markup__open` with `replaces`), which adds **Before** / **After** buttons.

## How it works

`scripts/server.py` is a small local server (Python 3, standard library only) that serves the canvas page `web/index.html` and the images opened in it. It listens on 127.0.0.1 on a port the system picks, and every request needs a random token kept in `~/.claude/markup/server.json`, readable only by you. It stops after a day without use. The mod starts it on demand, hands it image paths, and watches `~/.claude/markup/outbox/` for what you send from the page.

## Limits

macOS or Windows, with Python 3 installed.

- **macOS**: needs `python3` on the PATH; uses `sips`, `screencapture` and `osascript`.
- **Windows**: finds Python through the `py` launcher, then `python3` or `python` (the Microsoft Store placeholder is skipped), and runs the server windowless with `pythonw`. It uses `scripts/mk.ps1` with the Windows PowerShell that ships with Windows: the clipboard through .NET, `/markup shot` through the system's region snip (Win+Shift+S), and BMP/TIFF conversion through System.Drawing. HEIC needs the HEIF extension from the Microsoft Store. Shortcuts take `Ctrl` where macOS uses `Cmd`, and the hints on the page say so.

Marks are kept in the browser pane's storage per image, so they survive a reload of the page but not clearing that storage.

## Install

At the prompt of a terminal session:

```
/plugin install markup --marketplace nscrdev/claude-markup
```

From a shell:

```
claude plugin install markup --marketplace nscrdev/claude-markup
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `nscrdev/claude-markup`, then Add plugin.
