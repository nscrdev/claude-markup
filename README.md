# markup

A Claude Code mod for the desktop app: mark up images in a pane beside the chat and send the annotations back to Claude.

## Use

- `/markup <image or folder paths>` opens images as tabs. `/markup paste` takes the clipboard image, `/markup shot` a region screenshot, `/markup clear` empties the pane.
- Sending an image in chat with the single word `markup` opens it in the pane; so does any image sent while the pane is open.
- Tools: pen, highlight, line, arrow, box, ellipse, text, numbered pins with notes, erase, and move (drag a shape to shift it). Click the picture, then `P H L A R E T N X V` pick a tool, `1-8` a colour, `[ ]` the size, `Cmd+Z` / `Shift+Cmd+Z` undo and redo.
- **Send to Claude** flattens each marked image to a PNG under `~/.claude/markup/out/` and sends a message listing every mark with pixel coordinates in the original image.

## First run

The pane asks for one drag from the picture's top-left corner to its bottom-right corner. That measures the pane's layout cells, and is kept across sessions; **Recalibrate** redoes it.

## Limits

macOS only (it uses `sips`, `screencapture` and `osascript`). The pane shows a downscaled preview of each image; the exported PNG is made from the original, up to 2000 px on its longer side.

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
