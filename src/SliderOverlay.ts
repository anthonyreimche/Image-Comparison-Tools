// Variant B — vertical before/after split. Mounted into the click-through
// "develop-canvas-overlay" slot. Left of the divider shows the unedited photo
// (an off-screen capture, aligned to the live view via api.develop); right is
// the live edited canvas showing through. Drag the divider to reveal more of
// either. Editing stays fully live — only view geometry and processing-version
// changes re-grab the before. The divider is core's line, with core's split
// knob at its middle; either drags it.
//
// Inline styles + CSS variables (no Tailwind: runtime-loaded files aren't
// scanned by the app's build).

import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import { h, R, api } from "./runtime";
import { compareStore } from "./store";
import { before } from "./develop";

const CAPTURE_DEBOUNCE_MS = 60;
/** How far either side of the divider a press takes it, in px. */
const DIVIDER_GRAB = 11;

function label(text: string, side: "left" | "right"): ReactElement {
  const tokens = api().ui.tokens;
  return h(
    "div",
    {
      style: {
        position: "absolute",
        top: "10px",
        [side]: "10px",
        padding: "2px 7px",
        borderRadius: "3px",
        background: tokens.surface0,
        color: tokens.textPrimary,
        fontSize: tokens.textXs,
        fontWeight: 600,
        lineHeight: 1.4,
        letterSpacing: tokens.headingTracking,
        textTransform: tokens.headingCase,
        pointerEvents: "none",
        userSelect: "none",
      },
    },
    text,
  );
}

export function SliderOverlay() {
  const react = R();
  const store = compareStore();
  const splitOn = store((s) => s.splitOn);
  const split = store((s) => s.split);
  const setSplit = store((s) => s.setSplit);
  const reference = store((s) => s.reference);
  // The Before key shows the Before on both sides of the divider.
  const beforeShown = store((s) => s.indicator === "before");
  const t = api().i18n.useT();

  const devStore = api().stores.useDevelopStore;
  const photoId = devStore((s) => s.photoId);
  // The Before renders at the photo's current processing version, so a change
  // (Update processing, Reset all edits) has to re-grab it.
  const processVersion = devStore((s) => s.params?.processVersion);

  const { rect, nonce } = api().develop.useDevelopOverlay();

  const canvasRef = react.useRef<HTMLCanvasElement>(null);
  const wrapRef = react.useRef<HTMLDivElement>(null);
  const draggingRef = react.useRef(false);
  const [ready, setReady] = react.useState(false);

  const visible = splitOn && !!rect && !!photoId;

  // Grab the "before" frame for the current view; re-grab on a view, photo or
  // processing-version change. Debounced so a continuous pan/zoom doesn't fire
  // a capture per frame.
  react.useEffect(() => {
    if (!visible) {
      setReady(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const shown = before();
      if (!shown) return;
      // As shown: drawn over the canvas, it must match the canvas under a
      // display profile.
      const options = { asShown: true, paramBag: shown.paramBag };
      api()
        .develop.captureFrame(shown.params, options)
        .then((bitmap) => {
          const cv = canvasRef.current;
          if (cancelled || !cv) {
            bitmap.close();
            return;
          }
          cv.width = bitmap.width;
          cv.height = bitmap.height;
          const ctx = cv.getContext("2d");
          if (ctx) ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          setReady(true);
        });
    }, CAPTURE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, nonce, photoId, processVersion, reference]);

  if (!visible || !rect) return null;

  const beforeName = reference?.label ?? t("Before");
  const at = Math.max(0, Math.min(1, split));
  const pct = `${at * 100}%`;

  const onDown = (e: ReactPointerEvent<SVGElement>) => {
    e.preventDefault();
    e.stopPropagation();
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* no-op */
    }
  };
  const onMove = (e: ReactPointerEvent<SVGElement>) => {
    if (!draggingRef.current) return;
    const w = wrapRef.current;
    if (!w || rect.w <= 0) return;
    setSplit(api().develop.framePoint(w, e.clientX, e.clientY).x / rect.w);
  };
  const onUp = (e: ReactPointerEvent<SVGElement>) => {
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* no-op */
    }
  };

  const beforeLayer = h(
    "div",
    {
      style: {
        position: "absolute",
        left: 0,
        top: 0,
        height: "100%",
        width: pct,
        overflow: "hidden",
        pointerEvents: "none",
      },
    },
    h("canvas", {
      ref: canvasRef,
      style: {
        position: "absolute",
        left: 0,
        top: 0,
        width: `${rect.w}px`,
        height: `${rect.h}px`,
        opacity: ready ? 1 : 0,
        transition: "opacity 120ms linear",
      },
    }),
    label(beforeName, "left"),
  );

  const { HandleDot, HandleLine } = api().develop;
  const x = at * rect.w;
  const drag = { cursor: "crop-resize-ew", onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp };
  const divider = h(
    "svg",
    {
      width: "100%",
      height: "100%",
      style: { position: "absolute", inset: 0, overflow: "visible", pointerEvents: "none" },
    },
    h(HandleLine, { from: { x, y: 0 }, to: { x, y: rect.h }, grab: DIVIDER_GRAB, ...drag }),
    h(HandleDot, { at: { x, y: rect.h / 2 }, glyph: "split", ...drag }),
  );

  return h(
    "div",
    {
      ref: wrapRef,
      style: {
        position: "absolute",
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.w}px`,
        height: `${rect.h}px`,
        pointerEvents: "none",
      },
    },
    beforeLayer,
    label(beforeShown ? beforeName : t("After"), "right"),
    divider,
  );
}
