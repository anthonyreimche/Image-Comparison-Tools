// Develop status-bar control that toggles the before/after split. Mounted into
// the "develop-toolbar" slot (only rendered in Develop with a photo open).

import { h, api } from "./runtime";
import { compareStore } from "./store";
import { SPLIT_ACTION } from "./keys";

export function CompareToolbar() {
  const { StatusButton } = api().ui;
  const combo = api().keybindings.getBinding(SPLIT_ACTION);
  const store = compareStore();
  const splitOn = store((s) => s.splitOn);
  const toggleSplit = store((s) => s.toggleSplit);

  return h(
    StatusButton,
    {
      pressed: splitOn,
      onClick: toggleSplit,
      title: combo ? `Before / after split (${combo})` : "Before / after split",
      "aria-label": "Toggle before/after split",
    },
    "Compare",
  );
}
