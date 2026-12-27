import assert from "node:assert/strict";
import test from "node:test";
import { CURSOR_MARKER as cursor, ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";
import xterm from "@xterm/headless";
import mobileResize from "../mobile-resize.js";

function session(t, mode = "tui", termux = false) {
  const previous = process.env.TERMUX_VERSION;
  if (termux) process.env.TERMUX_VERSION = "test";
  else delete process.env.TERMUX_VERSION;
  const events = {};
  let command;
  let status;
  const ctx = { mode, ui: { notify(message) { status = message; } } };
  mobileResize({
    on(name, callback) { events[name] = callback; },
    registerCommand(name, definition) {
      assert.equal(name, "mobile-resize");
      command = definition.handler;
    },
  });
  t.after(() => {
    events.session_shutdown();
    if (previous === undefined) delete process.env.TERMUX_VERSION;
    else process.env.TERMUX_VERSION = previous;
  });
  events.session_start({}, ctx);
  return {
    async run(args) { await command(args, ctx); return status; },
    reload() { events.session_shutdown(); events.session_start({}, ctx); },
    close: events.session_shutdown,
  };
}

class Terminal extends ProcessTerminal {
  constructor(height) {
    super();
    this.vt = new xterm.Terminal({ cols: 40, rows: height, allowProposedApi: true });
    this.output = "";
  }

  get columns() { return this.vt.cols; }
  get rows() { return this.vt.rows; }
  hideCursor() { this.write("\x1b[?25l"); }
  showCursor() { this.write("\x1b[?25h"); }
  write(text) { this.output += text; this.vt.write(text); }
  resize(rows, columns = this.columns) { this.vt.resize(columns, rows); }

  async frame(tui) {
    tui.renderNow();
    await new Promise(resolve => this.vt.write("", resolve));
    const buffer = this.vt.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true));
    return {
      lines,
      viewport: lines.slice(buffer.baseY),
      input: lines[buffer.baseY + buffer.cursorY],
      x: buffer.cursorX,
    };
  }
}

function setup(t, height, lines, showCursor = false) {
  session(t);
  const terminal = new Terminal(height);
  const tui = new TuiMainScreen(terminal, showCursor);
  const content = { lines, frames: 0, render() { this.frames++; return this.lines; }, invalidate() {} };
  tui.addChild(content);
  return { tui, terminal, content, render: () => terminal.frame(tui) };
}

for (const visible of [false, true]) {
  test(`keyboard toggles preserve history, footer and IME position (visible cursor: ${visible})`, async t => {
    const history = Array.from({ length: 77 }, (_, i) => "Line " + i);
    const { terminal, tui, content, render } = setup(t, 43, [...history, `> 中文${cursor}x`, "status", "footer"], visible);
    await render();
    terminal.output = "";
    for (const rows of [27, 43, 47, 29, 25, 27, 43]) {
      terminal.resize(rows);
      const frame = await render();
      assert.deepEqual(frame.lines.filter(Boolean), [...history, "> 中文x", "status", "footer"]);
      assert.equal(frame.input, "> 中文x");
      assert.equal(frame.x, 6);
    }
    assert.equal(content.frames, 8);
    assert.equal(tui.fullRedraws, 1);
    assert.doesNotMatch(terminal.output, /Line |\x1b\[[23]J|\0/);
    assert.equal(Object.hasOwn(tui, "prepareFrame"), false);
  });
}

test("a shrink and grow between frames still repair the clipped footer", async t => {
  const { tui, terminal, render } = setup(t, 8, ["a", "b", "c", `> ${cursor}x`, "status", "footer"]);
  await render();
  const rows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
  try {
    for (const height of [4, 8]) {
      terminal.resize(height);
      Object.defineProperty(process.stdout, "rows", { value: height, configurable: true });
      process.stdout.emit("resize");
    }
  } finally {
    if (rows) Object.defineProperty(process.stdout, "rows", rows);
    else delete process.stdout.rows;
  }
  const frame = await render();
  assert.deepEqual(frame.lines.filter(Boolean), ["a", "b", "c", "> x", "status", "footer"]);
  assert.equal(frame.input, "> x");
  assert.equal(tui.fullRedraws, 1);
});

test("a simultaneous multiline edit uses the new marker, not the old row", async t => {
  const { tui, terminal, render, content } = setup(t, 6, ["a", "b", `> a${cursor}`, "b", "status", "footer"]);
  await render();
  terminal.resize(4);
  content.lines = ["a", "b", "> a", `bc${cursor}`, "status", "footer"];
  const frame = await render();
  assert.deepEqual(frame.viewport, ["> a", "bc", "status", "footer"]);
  assert.equal(frame.input, "bc");
  assert.equal(frame.x, 2);
  assert.equal(tui.fullRedraws, 1);
});

test("Pi redraws if the cursor moves into history after growth", async t => {
  const { tui, terminal, render, content } = setup(t, 3, ["first", `sec${cursor}ond`, "status", "footer"]);
  await render();
  terminal.resize(5);
  await render();
  assert.equal(tui.fullRedraws, 1);
  content.lines = [`fi${cursor}rst`, "second", "status", "footer"];
  const frame = await render();
  assert.equal(frame.input, "first");
  assert.equal(frame.x, 2);
  assert.equal(tui.fullRedraws, 2);
});

test("shortening the editor cannot move the cursor into scrollback", async t => {
  const { tui, render, content } = setup(t, 4, ["a", "b", "first", "second", "third", `fourth${cursor}`, "footer"]);
  await render();
  content.lines = ["a", "b", `fi${cursor}rst`, "footer"];
  const frame = await render();
  assert.equal(frame.input, "first");
  assert.equal(frame.x, 2);
  assert.equal(tui.fullRedraws, 2);
});

test("an overlay stays anchored to the bottom when the terminal grows", async t => {
  const { tui, terminal, render } = setup(t, 3, ["a", "b", "c", `> ${cursor}x`, "status", "footer"]);
  tui.showOverlay({ render: () => ["bottom"], invalidate() {} }, {
    anchor: "bottom-left", width: 6, nonCapturing: true,
  });
  await render();
  terminal.resize(5);
  const frame = await render();
  assert.equal(frame.input, "> x");
  assert.equal(frame.viewport.at(-1).trim(), "bottom");
});

test("Pi handles width changes, missing markers and unreachable anchors", async t => {
  const { tui, terminal, render, content } = setup(t, 6, ["a", "b", `> ${cursor}first`, "second", "status", "footer"]);
  await render();
  terminal.resize(3);
  content.lines = ["a", "b", "> first", `sec${cursor}ond`, "status", "footer"];
  assert.equal((await render()).input, "second");
  assert.equal(tui.fullRedraws, 2);
  terminal.resize(4, 50);
  await render();
  assert.equal(tui.fullRedraws, 3);
  content.lines = ["no cursor"];
  terminal.resize(5);
  await render();
  assert.equal(tui.fullRedraws, 4);
});

test("commands, reload and shutdown do not stack hooks or leak listeners", async t => {
  const original = TuiMainScreen.prototype.doRender;
  const listeners = process.stdout.listenerCount("resize");
  const ext = session(t);
  assert.match(await ext.run(""), /: on/);
  ext.reload();
  await ext.run("on");
  assert.equal(process.stdout.listenerCount("resize"), listeners + 1);
  assert.match(await ext.run("off"), /: off/);
  assert.equal(TuiMainScreen.prototype.doRender, original);
  assert.match(await ext.run("auto"), /: on/);
  ext.close();
  assert.equal(TuiMainScreen.prototype.doRender, original);
  assert.equal(process.stdout.listenerCount("resize"), listeners);
});

test("Termux and noninteractive sessions leave the renderer alone", t => {
  const original = TuiMainScreen.prototype.doRender;
  for (const mode of ["rpc", "json", "print", "tui"]) {
    session(t, mode, mode === "tui");
    assert.equal(TuiMainScreen.prototype.doRender, original);
  }
});
