import { ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";

const installed = Symbol.for("scturtle.pi-mobile-resize");

// Pi 1.12 has no public resize policy. Reuse its diff, image handling and cursor
// placement instead of replacing the renderer or moving the cursor to the footer.
function install() {
  const proto = TuiMainScreen?.prototype;
  const render = proto?.doRender;
  if (typeof render !== "function" || proto.handleTerminalResize || render[installed] ||
      typeof proto.prepareFrame !== "function" || typeof proto.resetRenderState !== "function" ||
      typeof ProcessTerminal !== "function") return;

  let minRows = Infinity;
  function noteResize() {
    // Pi coalesces renders. A quick shrink and grow can drop rows even when
    // the next frame has exactly the same dimensions as the last one.
    if (process.stdout.rows > 0) minRows = Math.min(minRows, process.stdout.rows);
  }

  function renderRows() {
    if (!renderRows[installed] || this.stopped || !(this.terminal instanceof ProcessTerminal)) return render.call(this);

    const { columns, rows } = this.terminal;
    const shortest = Math.min(rows, minRows);
    minRows = Infinity;
    const { previousLines: old, previousHeight, previousViewportTop, hardwareCursorRow } = this;
    if (columns !== this.previousWidth || !(rows > 0 && previousHeight > 0) ||
        !Array.isArray(old) || !old.length || !Number.isInteger(previousViewportTop) ||
        !Number.isInteger(hardwareCursorRow) || Object.hasOwn(this, "prepareFrame")) {
      return render.call(this);
    }

    const shrank = shortest < previousHeight;
    const resized = shrank || rows !== previousHeight;
    if (!resized && previousViewportTop === 0) return render.call(this);

    // Growth can leave blank rows below the footer, and a later edit can
    // shorten the content. Never move above the rows known to be visible.
    const top = Math.max(previousViewportTop, old.length - shortest);
    const frame = this.prepareFrame(columns, rows);
    const requiredRow = this.hasOverlayEntries ? frame.lines.length - rows : frame.cursorPos?.row;
    if ((resized && (!frame.cursorPos || hardwareCursorRow < top)) ||
        (requiredRow !== undefined && requiredRow < top)) {
      this.resetRenderState(); // Let Pi redraw if the anchor or an overlay is out of reach.
    } else if (resized) {
      this.previousHeight = rows;
      this.previousViewportTop = top;
      if (shrank && hardwareCursorRow < old.length - 1) {
        // xterm can discard everything below the cursor. Dirty the endpoints
        // of that range in the *old* diff input only. Pi's CRLFs scroll the
        // footer back into view, then Pi returns to the new IME marker.
        const from = Math.min(hardwareCursorRow, frame.lines.length - 1);
        this.previousLines = old.slice();
        this.previousLines[from] += "\0";
        this.previousLines[old.length - 1] += "\0";
      }
    }

    // doRender reads the geometry before preparing a frame. Give it the same
    // frame we inspected above so components only render once.
    this.prepareFrame = () => frame;
    try {
      return render.call(this);
    } finally {
      delete this.prepareFrame;
    }
  }

  renderRows[installed] = true;
  proto.doRender = renderRows;
  process.stdout.on("resize", noteResize);
  return () => {
    renderRows[installed] = false;
    process.stdout.off("resize", noteResize);
    if (proto.doRender === renderRows) proto.doRender = render;
  };
}

export default function mobileResize(pi) {
  let dispose;
  pi.on("session_start", (_, ctx) => {
    dispose?.();
    dispose = ctx.mode === "tui" ? install() : undefined;
  });
  pi.on("session_shutdown", () => {
    dispose?.();
    dispose = undefined;
  });
}
