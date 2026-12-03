// Shared access to the app's React instance + the scoped API. Extensions must
// NOT bundle their own React — we use api.react (captured at activate) and build
// elements with createElement (no JSX), so nothing external needs resolving at
// bundle time.

import type { Attributes, ComponentType, ReactElement, ReactNode } from "react";
import type { SafelightAPI } from "./safelight";

type ReactNS = SafelightAPI["react"];

let _react: ReactNS | null = null;
let _api: SafelightAPI | null = null;

export function initRuntime(api: SafelightAPI): void {
  _react = api.react;
  _api = api;
}

/** The scoped SafelightAPI captured at activate(). */
export function api(): SafelightAPI {
  if (!_api) throw new Error("[image-comparison] api used before activate()");
  return _api;
}

/** The app's React namespace (createElement, useState, useEffect, useRef, …). */
export function R(): ReactNS {
  if (!_react) throw new Error("[image-comparison] runtime used before activate()");
  return _react;
}

export function h<P extends object>(
  type: string | ComponentType<P>,
  props?: (Attributes & P) | null,
  ...children: ReactNode[]
): ReactElement {
  return R().createElement(type, props, ...children);
}
