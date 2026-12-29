import assert from "node:assert/strict";
import test from "node:test";
import { CURSOR_MARKER as cursor, ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";
import xterm from "@xterm/headless";
import mobileResize from "../mobile-resize.js";

const backgrounds = {
  toolPendingBg: "\x1b[48;5;236m",
  toolSuccessBg: "\x1b[48;5;22m",
  toolErrorBg: "\x1b[48;2;81;32;32m",
};

function session(t, mode = "tui") {
  const events = {};
  const ctx = { mode, ui: { theme: { getBgAnsi: name => backgrounds[name] } } };
  mobileResize({
    on(name, callback) {
      assert.equal(events[name], undefined, `duplicate ${name} listener`);
      events[name] = callback;
      return () => { delete events[name]; };
    },
  });
  const start = () => events.session_start({}, ctx);
  t.after(events.session_shutdown);
  start();
  return {
    finishTool(isError = false) { events.tool_execution_end?.({ isError }, ctx); },
    reload() { events.session_shutdown(); start(); },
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
  const ext = session(t);
  const terminal = new Terminal(height);
  const tui = new TuiMainScreen(terminal, showCursor);
  const content = { lines, frames: 0, render() { this.frames++; return this.lines; }, invalidate() {} };
  tui.addChild(content);
  return { tui, terminal, content, ext, render: () => terminal.frame(tui) };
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

function toolLine(color, text) {
  return `${backgrounds[color]} ${text}\x1b[49m`;
}

for (const isError of [false, true]) {
  test(`a tall tool finishes without replaying history (error: ${isError})`, async t => {
    const history = Array.from({ length: 100 }, (_, i) => "history " + i);
    const code = Array.from({ length: 20 }, (_, i) => `\x1b[36mcode\x1b[39m ${i}`);
    const footer = ["", "", "", "", "", `> 中文${cursor}`, "status", "footer"];
    const resultRow = history.length + code.length;
    const lines = (color, result, ...output) => [
      ...history, ...code.map(s => toolLine(color, s)), toolLine(color, result), ...output, ...footer,
    ];
    const { tui, terminal, content, ext, render } = setup(t, 25, lines("toolPendingBg", "running"), true);
    terminal.resize(25, 57);
    await render();
    const top = tui.previousViewportTop;
    assert.equal(top, 104);
    terminal.output = "";
    ext.finishTool(isError);
    const color = isError ? "toolErrorBg" : "toolSuccessBg";
    content.lines = lines(color, "finished", "result 1", "result 2");
    const frame = await render();
    assert.equal(tui.fullRedraws, 1);
    assert.doesNotMatch(terminal.output, /history |\x1b\[[23]J|\0/);
    assert.deepEqual(frame.lines.slice(0, history.length), history);
    const buffer = terminal.vt.buffer.active;
    assert.equal(buffer.getLine(top - 1).getCell(0).getBgColor(), 236);
    assert.equal(buffer.getLine(top).getCell(0).getBgColor(), isError ? 0x512020 : 22);
    assert.equal(tui.previousLines[top - 1], content.lines[top - 1]);
    assert.equal(frame.lines[resultRow], " finished");
    assert.equal(frame.input, "> 中文");
    assert.equal(frame.x, 6);
    assert.equal(frame.viewport.at(-1), "footer");
    terminal.output = "";
    await render();
    assert.doesNotMatch(terminal.output, /code|\x1b\[[23]J/);
    assert.equal(content.frames, 3);
  });
}

test("a tool finishing during a shrink still repairs the footer", async t => {
  const lines = color => ["history", ...["a", "b", "c"].map(s => toolLine(color, s)), `> ${cursor}`, "footer"];
  const { tui, terminal, content, ext, render } = setup(t, 6, lines("toolPendingBg"));
  await render();
  terminal.resize(4);
  ext.finishTool();
  content.lines = lines("toolSuccessBg");
  const frame = await render();
  assert.equal(tui.fullRedraws, 1);
  assert.deepEqual(frame.viewport, [" b", " c", "> ", "footer"]);
  assert.equal(frame.input, "> ");
  assert.equal(frame.x, 2);
});

test("a real edit above the viewport still redraws when a tool finishes", async t => {
  const lines = (color, text) => [toolLine(color, "title"), toolLine(color, text), "result", `> ${cursor}`, "footer"];
  const { tui, content, ext, render } = setup(t, 3, lines("toolPendingBg", "old"));
  await render();
  ext.finishTool();
  content.lines = lines("toolSuccessBg", "edited");
  const frame = await render();
  assert.equal(tui.fullRedraws, 2);
  assert.equal(frame.lines[1], " edited");
});

test("a tool completion cannot mask unrelated style changes in history", async t => {
  const lines = (color, fg) => [toolLine(color, `\x1b[${fg}mtext\x1b[39m`), `> ${cursor}`, "footer"];
  const { tui, content, ext, render } = setup(t, 2, lines("toolPendingBg", 31));
  await render();
  ext.finishTool();
  content.lines = lines("toolSuccessBg", 32);
  await render();
  assert.equal(tui.fullRedraws, 2);
});

test("a finished tool entirely in history keeps its old color without replaying", async t => {
  const lines = color => [toolLine(color, "title"), `> ${cursor}`, "footer"];
  const { tui, terminal, content, ext, render } = setup(t, 2, lines("toolPendingBg"));
  await render();
  ext.reload();
  ext.finishTool();
  content.lines = lines("toolSuccessBg");
  terminal.output = "";
  await render();
  terminal.resize(4);
  await render();
  assert.equal(tui.fullRedraws, 1);
  assert.doesNotMatch(terminal.output, /title|\x1b\[[23]J/);
});

test("the completion check is limited to the next frame", async t => {
  const lines = color => [toolLine(color, "title"), `> ${cursor}`, "footer"];
  const { tui, content, ext, render } = setup(t, 2, lines("toolPendingBg"));
  await render();
  ext.finishTool();
  await render();
  content.lines = lines("toolSuccessBg");
  await render();
  assert.equal(tui.fullRedraws, 2);
});

test("reload and shutdown do not stack hooks or leak listeners", t => {
  const original = TuiMainScreen.prototype.doRender;
  const listeners = process.stdout.listenerCount("resize");
  const ext = session(t);
  assert.notEqual(TuiMainScreen.prototype.doRender, original);
  ext.reload();
  assert.notEqual(TuiMainScreen.prototype.doRender, original);
  assert.equal(process.stdout.listenerCount("resize"), listeners + 1);
  ext.close();
  assert.equal(TuiMainScreen.prototype.doRender, original);
  assert.equal(process.stdout.listenerCount("resize"), listeners);
});

test("noninteractive sessions leave the renderer alone", t => {
  const original = TuiMainScreen.prototype.doRender;
  for (const mode of ["rpc", "json", "print"]) {
    session(t, mode);
    assert.equal(TuiMainScreen.prototype.doRender, original);
  }
});
