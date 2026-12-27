# pi-mobile-resize

A [Pi](https://pi.dev/) extension for terminals that change height when a software keyboard opens or closes. In regular mode, it keeps the conversation in scrollback and the hardware cursor at the text insertion point, where IMEs expect it.

## Install

```sh
pi install git:github.com/scturtle/pi-mobile-resize
```

Run `/reload` in an existing Pi session. If you previously copied `mobile-resize.js` into your extensions directory, move that copy out first.

The extension is on by default. It uses the change in terminal height, not the client name, so it also works when a phone attaches to an existing SSH or tmux session.

- `/mobile-resize` shows the current status.
- `/mobile-resize off` switches back to Pi's renderer for this session.
- `/mobile-resize on` or `/mobile-resize auto` restores the default behavior.

To uninstall, run `pi remove git:github.com/scturtle/pi-mobile-resize`.

## How it works

Some terminals discard rows below the cursor when they shrink. The extension tells Pi's normal diff renderer to repaint from the previous cursor through the footer. Pi then positions the cursor at the new input marker, even if the cursor is hidden. A taller window may leave blank rows below the footer rather than pulling history back into view.

Width changes, missing cursor markers and unreachable rows use Pi's normal full redraw. Fullscreen mode and Termux retain their existing behavior.

Tested with Pi 1.12.0. This extension temporarily wraps an internal method of `TuiMainScreen`, not a stable extension API. It removes the hook on shutdown, reload or `/mobile-resize off`.

## Test

With Node.js 22.19 or newer:

```sh
npm ci --ignore-scripts
node --test
```
