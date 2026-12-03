// Show original. Press and hold the key to preview the unedited photo; release
// to return to the edit. A quick tap toggles before/after (it stays on the
// original until tapped again).
//
// The action is a hold action: core calls `press` as the key goes down and
// `release` as it comes up, or as the window loses focus, so a held preview
// can't stick.

import { api } from "./runtime";
import { before, inDevelop } from "./develop";
import { compareStore } from "./store";

export const PREVIEW_ACTION = "com.safelight.image-comparison.preview";
export const SPLIT_ACTION = "com.safelight.image-comparison.split";
const TAP_MS = 220;

// previewParams is the render override; the indicator is the on-canvas badge.
// We set the badge from the key handlers (not these helpers) so teardown can
// clear the preview without flashing a label.
function showBefore(): void {
  const shown = before();
  if (!shown) return;
  const preview = api().stores.useDevelopStore.getState().setPreviewParams;
  if (shown.paramBag) preview(shown.params, shown.paramBag);
  else preview(shown.params);
}

function showAfter(): void {
  api().stores.useDevelopStore.getState().setPreviewParams(null);
}

function badge(v: "before" | "after" | null): void {
  compareStore().getState().setIndicator(v);
}

export interface PreviewKeys {
  press(): void;
  release(): void;
  dispose(): void;
}

/** The hold/toggle state behind the Before key. */
export function initPreviewKeys(): PreviewKeys {
  let pressing = false;
  let downAt = 0;
  let sticky = false;

  const press = () => {
    if (pressing || !inDevelop()) return;
    pressing = true;
    downAt = Date.now();
    showBefore();
    badge("before");
  };

  const release = () => {
    if (!pressing) return;
    pressing = false;
    if (Date.now() - downAt < TAP_MS) {
      sticky = !sticky;
      if (sticky) {
        showBefore();
        badge("before");
      } else {
        showAfter();
        badge("after");
      }
    } else {
      sticky = false;
      showAfter();
      badge("after");
    }
  };

  // A new photo clears previewParams in core; drop our latch so state matches.
  let lastPhoto = api().stores.useDevelopStore.getState().photoId;
  const unsubStore = api().stores.useDevelopStore.subscribe((s) => {
    if (s.photoId !== lastPhoto) {
      lastPhoto = s.photoId;
      sticky = false;
      pressing = false;
      badge(null);
    }
  });

  return {
    press,
    release,
    dispose() {
      unsubStore();
      showAfter();
      badge(null);
    },
  };
}
