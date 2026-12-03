// Image Comparison — before/after for the Develop module.
//
//   Variant A  "Show original"  — hold \ to preview the unedited photo, release
//              to return; a quick tap toggles before/after. A hold action, so
//              core delivers the key's release. Pure store work: we render the
//              original params via the develop store's preview channel
//              (keys.ts). No extra canvas, no core render changes.
//
//   Variant B  "Compare split"  — Shift+\ (or the Compare button) drops a
//              draggable vertical divider over the canvas: original on the left,
//              edit on the right (SliderOverlay.ts). The before frame is grabbed
//              off-screen via api.develop.captureFrame so it stays aligned with
//              zoom/pan and never disturbs the live view.
//
// Core only provides three generic hooks (a develop-canvas overlay slot, a
// develop-toolbar slot, and api.develop for overlay geometry + off-screen
// capture). All comparison logic lives here.

import type { SafelightAPI } from "./safelight";
import { initRuntime } from "./runtime";
import { initStore, compareStore } from "./store";
import { initPreviewKeys, PREVIEW_ACTION, SPLIT_ACTION, type PreviewKeys } from "./keys";
import { inDevelop } from "./develop";
import { CompareToolbar } from "./Toolbar";
import { SliderOverlay } from "./SliderOverlay";
import { CompareIndicator } from "./Indicator";
import { COMPARE_REFERENCE, COMPARE_REFERENCE_DESCRIPTION, referenceFor } from "./reference";

const ID = "com.safelight.image-comparison";

let previewKeys: PreviewKeys | null = null;
let stopReference: (() => void) | null = null;

/** Follow the edit other extensions hand over to compare with (Snapshots), as
 *  the open photo's reference. */
function followReference(api: SafelightAPI): () => void {
  const variables = api.variables;
  const develop = api.stores.useDevelopStore;
  let latest: unknown = null;
  const apply = () => compareStore().getState().setReference(referenceFor(latest, develop.getState().photoId));
  variables.register(COMPARE_REFERENCE, { initial: null, description: COMPARE_REFERENCE_DESCRIPTION });
  const stopVariable = variables.subscribe<unknown>(COMPARE_REFERENCE, (snapshot) => {
    latest = snapshot.value;
    apply();
  });
  const stopPhoto = develop.subscribe((s, prev) => {
    if (s.photoId !== prev.photoId) apply();
  });
  return () => {
    stopVariable();
    stopPhoto();
  };
}

export function activate(api: SafelightAPI): void {
  initRuntime(api);
  initStore();

  // ── Variant A: show original (hold or tap) ──────────────────────────────────
  const keys = initPreviewKeys();
  previewKeys = keys;
  api.registerKeybinding({
    id: PREVIEW_ACTION,
    label: "Show original (hold or toggle)",
    category: "Develop",
    defaultCombo: "\\",
    kind: "hold",
    handler: keys.press,
    onRelease: keys.release,
  });
  stopReference = followReference(api);

  // ── Variant B: before/after split ───────────────────────────────────────────
  // Combos match `e.key`, and Shift+\ produces "|" on common layouts (same
  // reason core pairs Shift+[ with a Shift+{ alias) — so the binding is Shift+|.
  api.registerKeybinding({
    id: SPLIT_ACTION,
    label: "Before / after split",
    category: "Develop",
    defaultCombo: "Shift+|",
    handler: () => {
      if (inDevelop()) compareStore().getState().toggleSplit();
    },
  });

  api.registerSlot({
    id: `${ID}.toolbar`,
    slot: "develop-toolbar",
    component: CompareToolbar,
  });
  api.registerSlot({
    id: `${ID}.overlay`,
    slot: "develop-canvas-overlay",
    component: SliderOverlay,
    order: 50,
  });
  api.registerSlot({
    id: `${ID}.indicator`,
    slot: "develop-canvas-overlay",
    component: CompareIndicator,
    order: 60,
  });
}

export function deactivate(): void {
  // Clear any lingering "before" preview; the host sweeps the registry (slots +
  // keybindings) on disable/uninstall.
  previewKeys?.dispose();
  previewKeys = null;
  stopReference?.();
  stopReference = null;
}
