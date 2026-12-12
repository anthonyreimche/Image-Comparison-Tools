import test, { mock } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import { rolldown } from "rolldown";

// SliderOverlay is a React component over the app's api, and the sources import
// each other without extensions, which Node can't resolve. So bundle the
// extension in memory the way scripts/build.mjs does, activate it against fake
// stores and a minimal hooks runtime, and render the overlay by hand.

const EXT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OVERLAY_ID = "com.safelight.image-comparison.overlay";
const INDICATOR_ID = "com.safelight.image-comparison.indicator";
const TOOLBAR_ID = "com.safelight.image-comparison.toolbar";
const SPLIT_ID = "com.safelight.image-comparison.split";
const PREVIEW_ID = "com.safelight.image-comparison.preview";
const CAPTURE_DEBOUNCE_MS = 60;

// Core delivers the Before key's press and release; the extension listens to
// no keys of its own, which these record.
const windowListeners: string[] = [];
Object.assign(globalThis, {
  window: {
    addEventListener: (type: string) => void windowListeners.push(type),
    removeEventListener() {},
  },
});

const StatusButton = () => null;
// Core's handles: the overlay names them in its tree, which is read as drawn.
const HandleLine = () => null;
const HandleDot = () => null;

// Core's type tokens, which follow Larger text and Lowercase headings.
const tokens = {
  textPrimary: "var(--color-text-primary)",
  surface0: "var(--color-surface-0)",
  textXs: "var(--sl-text-xs)",
  textSm: "var(--sl-text-sm)",
  headingCase: "var(--sl-heading-case)",
  headingTracking: "var(--sl-heading-tracking)",
};

interface KeyAction {
  id: string;
  label: string;
  kind?: string;
  defaultCombo: string;
  handler(): void;
  onRelease?(): void;
}

type Update<T> = Partial<T> | ((s: T) => Partial<T>);
type Init<T> = (set: (u: Update<T>) => void, get: () => T) => T;

// A zustand-shaped store: callable as a selector hook, with getState, setState
// (value or updater) and subscribe.
function createStore<T extends object>(init: Init<T>) {
  let state: T;
  const listeners = new Set<(s: T, prev: T) => void>();
  const set = (update: Update<T>) => {
    const prev = state;
    state = { ...state, ...(typeof update === "function" ? update(state) : update) };
    listeners.forEach((l) => l(state, prev));
  };
  state = init(set, () => state);
  const store = <U>(selector: (s: T) => U): U => selector(state);
  return Object.assign(store, {
    getState: () => state,
    setState: set,
    subscribe: (l: (s: T, prev: T) => void) => (listeners.add(l), () => listeners.delete(l)),
  });
}

// Just enough of React for one component: hook slots persist between renders,
// and an effect runs after a render only when its deps changed.
function createHooks() {
  const slots: unknown[] = [];
  const pending: (() => void)[] = [];
  let cursor = 0;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
      type,
      props,
      children,
    }),
    useRef: <T>(initial: T) => {
      const i = cursor++;
      return (slots[i] ??= { current: initial }) as { current: T };
    },
    useState: <T>(initial: T) => {
      const i = cursor++;
      const cell = (slots[i] ??= { value: initial }) as { value: T };
      return [cell.value, (v: T) => void (cell.value = v)] as const;
    },
    useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
      const i = cursor++;
      const prev = slots[i] as { deps: unknown[]; cleanup: void | (() => void) } | undefined;
      if (prev && deps.every((d, k) => Object.is(d, prev.deps[k]))) return;
      pending.push(() => {
        if (typeof prev?.cleanup === "function") prev.cleanup();
        slots[i] = { deps, cleanup: effect() };
      });
    },
  };
  const render = (component: () => unknown) => {
    cursor = 0;
    const out = component();
    pending.splice(0).forEach((run) => run());
    return out;
  };
  return { react, render };
}

async function loadExtension() {
  const bundle = await rolldown({ input: path.join(EXT_DIR, "src", "index.ts") });
  const { output } = await bundle.generate({ format: "esm" });
  await bundle.close();
  return import(`data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`);
}

const extension = await loadExtension();

/** Fills `{name}` placeholders the way core does; plural forms aren't needed here. */
const fill = (text: string, values?: Readonly<Record<string, string | number>>): string =>
  text.replace(/\{(\w+)\}/g, (token, name: string) => (values?.[name] === undefined ? token : String(values[name])));

// Develop with a version 1 photo open and, unless told, the split view switched
// on, as the overlay sees it, in `language` with its `messages`. `write` sets a
// shared variable as another extension would; `asked` is every key the
// extension asked api.i18n for.
function openSplit({ split = true, language = "en", messages = {} as Record<string, string> } = {}) {
  const asked = new Set<string>();
  const translate = (key: string, values?: Readonly<Record<string, string | number>>): string => {
    asked.add(key);
    return fill(messages[key] ?? key, values);
  };
  const hooks = createHooks();
  const captures: { [key: string]: unknown; processVersion?: number }[] = [];
  const captureOptions: ({ asShown?: boolean; paramBag?: Record<string, unknown> } | undefined)[] = [];
  const previews: unknown[][] = [];
  const components = new Map<string, () => unknown>();
  const shortcuts = new Map<string, KeyAction>();
  const develop = createStore(() => ({
    photoId: "P",
    params: { exposure: 1, crop: "current crop", processVersion: 1 } as Record<string, unknown>,
    paramBag: { "glow.amount": 0.9, "grain.size": 3 } as Record<string, unknown>,
    history: [{ label: "Original", params: { exposure: 0, processVersion: 1 } }],
    setPreviewParams: (...args: unknown[]) => void previews.push(args),
  }));
  const values = new Map<string, unknown>();
  const listeners = new Map<string, Set<(s: { value: unknown }) => void>>();
  const shared = {
    register(name: string, init: { initial: unknown }) {
      if (!values.has(name)) values.set(name, init.initial);
      return { name, value: values.get(name) };
    },
    subscribe(name: string, l: (s: { value: unknown }) => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(l);
      if (values.has(name)) l({ value: values.get(name) });
      return () => listeners.get(name)!.delete(l);
    },
  };
  const nav = { module: "develop" };
  const bindings: Record<string, string> = {};
  const defaults: Record<string, number> = { "glow.amount": 0, "grain.size": 1.5 };
  const framePoints: { el: unknown; clientX: number; clientY: number }[] = [];
  const pointer = { x: 0, y: 0 };
  extension.activate({
    react: hooks.react,
    stores: {
      create: createStore,
      useDevelopStore: develop,
      useKeybindings: createStore(() => ({ overrides: {} })),
    },
    navigation: { current: () => nav.module },
    keybindings: { getBinding: (id: string) => bindings[id] ?? "" },
    ui: { StatusButton, Button: () => null, tokens },
    develop: {
      HandleLine,
      HandleDot,
      useDevelopOverlay: () => ({ rect: { x: 0, y: 0, w: 100, h: 100 }, nonce: 0 }),
      captureFrame: (params: { processVersion?: number }, options?: { asShown?: boolean }) => {
        captures.push(params);
        captureOptions.push(options);
        return Promise.resolve({ width: 1, height: 1, close() {} });
      },
      framePoint: (el: unknown, clientX: number, clientY: number) => {
        framePoints.push({ el, clientX, clientY });
        return { ...pointer };
      },
    },
    cursors: { labels: {}, resolve: (token: string) => token },
    variables: shared,
    params: { get: (key: string) => (key in defaults ? { default: defaults[key] } : undefined) },
    registerSlot: (c: { id: string; component: () => unknown }) =>
      void components.set(c.id, c.component),
    registerKeybinding: (c: KeyAction) => void shortcuts.set(c.id, c),
    i18n: {
      t: translate,
      useT: () => translate,
      language: () => language,
      useLanguage: () => language,
      onChange: () => () => {},
    },
  });
  const overlay = components.get(OVERLAY_ID);
  const indicator = components.get(INDICATOR_ID);
  const toolbar = components.get(TOOLBAR_ID);
  const preview = shortcuts.get(PREVIEW_ID);
  const toggleSplit = shortcuts.get(SPLIT_ID)?.handler;
  assert.ok(
    overlay && indicator && toolbar && preview && toggleSplit,
    "the overlay, badge, toolbar and shortcuts are registered",
  );
  if (split) toggleSplit();
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  return {
    asked,
    shortcuts,
    develop,
    nav,
    bindings,
    captures,
    captureOptions,
    previews,
    framePoints,
    pointer,
    toggleSplit,
    preview,
    /** Core calls the Before key's handler as the key goes down at `ms`… */
    press(ms: number) {
      mock.timers.setTime(ms);
      preview.handler();
    },
    /** …and its onRelease as it comes up (or the window loses focus). */
    release(ms: number) {
      mock.timers.setTime(ms);
      preview.onRelease?.();
    },
    /** Render the on-canvas Before/After badge. */
    badge: () => createHooks().render(indicator) as Drawn | null,
    /** Render the Develop status-bar control. */
    toolbar: () => hooks.render(toolbar) as Drawn,
    /** Render the overlay, let its debounced capture fire, and return what it drew. */
    show() {
      const out = hooks.render(overlay);
      mock.timers.tick(CAPTURE_DEBOUNCE_MS);
      return out;
    },
    /** Write a shared variable, as another extension's set() would. */
    write(name: string, value: unknown) {
      values.set(name, value);
      listeners.get(name)?.forEach((l) => l({ value }));
    },
    close() {
      mock.timers.reset();
      extension.deactivate();
    },
  };
}

/** The parts of a Before's params these tests set. */
function look(params: unknown) {
  const { exposure, crop, processVersion } = params as Record<string, unknown>;
  return { exposure, crop, processVersion };
}

/** Every text in a rendered element tree. */
function texts(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (!node || typeof node !== "object") return [];
  return ((node as { children?: unknown[] }).children ?? []).flatMap(texts);
}

// Core has kept no tool or crop flags on the develop store since the built-in
// tools moved out of core; the split must not wait on them.
test("shows the split on core's develop store, which has no tool or crop flags", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.show();
  assert.equal(split.captures.length, 1);
});

test("re-grabs the Before when the photo's processing version changes", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.show();
  assert.equal(split.captures.length, 1);
  assert.equal(split.captures[0].processVersion, 1);

  // Update processing (or Reset all edits on an older photo): same photo, same view.
  split.develop.setState({ params: { exposure: 1, processVersion: 2 } });
  split.show();
  assert.equal(split.captures.length, 2);
  assert.equal(split.captures[1].processVersion, 2);
});

// The Before is drawn over the live canvas, so it must be converted the way the
// canvas is (Safelight's Linux display profile); a plain capture is sRGB.
test("grabs the Before as the screen shows it", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.show();
  assert.deepEqual(split.captureOptions, [{ asShown: true, paramBag: undefined }]);
});

test("keeps the Before while an edit leaves the version alone", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.show();
  split.develop.setState({ params: { exposure: 2, processVersion: 1 } });
  split.show();
  assert.equal(split.captures.length, 1);
});

// Snapshots (or any extension) can hand over an edit of the open photo through
// the "compare.reference" variable; the Before is then that edit, named after
// it, in place of the photo as opened.
const WARM = {
  photoId: "P",
  source: "snapshots",
  id: "s1",
  label: "Warm",
  params: { exposure: 3, crop: "snapshot crop", processVersion: 2 },
  paramBag: { "glow.amount": 0.4 },
};

test("shows a reference for the open photo as the Before, at the edit's framing and version, under its name", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.write("compare.reference", WARM);
  const drawn = split.show();
  assert.deepEqual(look(split.captures.at(-1)), { exposure: 3, crop: "current crop", processVersion: 1 });
  assert.deepEqual(split.captureOptions.at(-1), {
    asShown: true,
    paramBag: { "glow.amount": 0.4, "grain.size": 1.5 },
  });
  assert.deepEqual(texts(drawn).sort(), ["After", "Warm"]);
});

test("opens the split when a reference arrives, and closes it when the reference is taken back", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  assert.equal(split.show(), null);
  split.write("compare.reference", WARM);
  assert.notEqual(split.show(), null);
  split.write("compare.reference", null);
  assert.equal(split.show(), null);
});

test("leaves a split opened by hand open when the reference is taken back, and shows the original again", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.write("compare.reference", WARM);
  split.show();
  split.write("compare.reference", null);
  const drawn = split.show();
  assert.deepEqual(texts(drawn).sort(), ["After", "Before"]);
  assert.deepEqual(look(split.captures.at(-1)), { exposure: 0, crop: "current crop", processVersion: 1 });
  assert.deepEqual(split.captureOptions.at(-1), { asShown: true, paramBag: undefined });
});

test("ignores a reference for another photo", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.write("compare.reference", { ...WARM, photoId: "Q" });
  assert.equal(split.show(), null);
  split.toggleSplit();
  assert.deepEqual(texts(split.show()).sort(), ["After", "Before"]);
});

test("re-grabs the Before when the reference changes", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.write("compare.reference", WARM);
  split.show();
  const grabs = split.captures.length;
  split.write("compare.reference", { ...WARM, id: "s2", label: "Cool", params: { exposure: -1 } });
  split.show();
  assert.equal(split.captures.length, grabs + 1);
  assert.equal(split.captures.at(-1)?.exposure, -1);
});

// Holding the key needs its release, which core's shortcut dispatch delivers
// (and also when the window loses focus), so the key is read as the person
// bound it, on any layout, and never sticks.
test("takes the Before key from core as a hold action, with no key listeners of its own", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  assert.equal(split.preview.kind, "hold");
  assert.equal(split.preview.defaultCombo, "\\");
  assert.equal(typeof split.preview.onRelease, "function");
  assert.deepEqual(windowListeners, []);
});

test("previews the reference while the Before key is held", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.write("compare.reference", WARM);
  split.toggleSplit();
  split.press(0);
  const [params, bag] = split.previews.at(-1)!;
  assert.deepEqual(look(params), { exposure: 3, crop: "current crop", processVersion: 1 });
  assert.deepEqual(bag, { "glow.amount": 0.4, "grain.size": 1.5 });
  split.release(1000);
  assert.deepEqual(split.previews.at(-1), [null]);
});

test("takes the Before key and the split shortcut only in Develop", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.nav.module = "library";
  split.press(0);
  split.release(100);
  assert.equal(split.previews.length, 0);
  split.toggleSplit();
  split.press(200);
  split.release(300);
  assert.equal(split.previews.length, 0);
  split.nav.module = "develop";
  split.press(400);
  assert.equal(split.previews.length, 1);
});

test("a tap keeps the Before on until the next tap", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.press(0);
  split.release(100);
  assert.notDeepEqual(split.previews.at(-1), [null]);
  split.press(500);
  split.release(600);
  assert.deepEqual(split.previews.at(-1), [null]);
});

test("a hold returns to the edit on release, and the next press starts a new hold", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.press(0);
  split.release(1000);
  assert.deepEqual(split.previews.at(-1), [null]);
  split.press(2000);
  assert.notDeepEqual(split.previews.at(-1), [null]);
  split.release(3000);
  assert.deepEqual(split.previews.at(-1), [null]);
});

test("a new photo drops a tapped Before, so the next tap shows it again", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.press(0);
  split.release(100);
  split.develop.setState({ photoId: "Q" });
  split.press(500);
  split.release(600);
  assert.notDeepEqual(split.previews.at(-1), [null]);
});

// The split's control is a word in the Develop status bar, as core's own view
// toggles: the kit's StatusButton, lit while the split is open.
test("shows the split's control as a status-bar word, pressed while the split is open", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.bindings[SPLIT_ID] = "Shift+|";
  const off = split.toolbar();
  assert.equal(off.type, StatusButton);
  assert.deepEqual(texts(off), ["Compare"]);
  assert.equal(off.props!.pressed, false);
  assert.equal(off.props!.title, "Before / after split (Shift+|)");
  (off.props!.onClick as () => void)();
  assert.equal(split.toolbar().props!.pressed, true);
});

test("leaves the shortcut out of the control's tooltip while the split is unbound", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  assert.equal(split.toolbar().props!.title, "Before / after split");
});

type Drawn = { type?: unknown; props: Record<string, unknown> | null; children: unknown[] };

/** The first element in a rendered tree with prop `name`. */
function withProp(node: unknown, name: string): Drawn | undefined {
  if (!node || typeof node !== "object") return undefined;
  const el = node as Drawn;
  if (el.props && name in el.props) return el;
  for (const child of el.children ?? []) {
    const found = withProp(child, name);
    if (found) return found;
  }
  return undefined;
}

// Interface scale zooms the page, so the divider follows the pointer in the
// overlay's layout px, not clientX against the element's box.
test("drags the divider to the pointer in the overlay's layout px", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  const drawn = split.show() as Drawn;
  const wrapper = { getBoundingClientRect: () => ({ left: 0, width: 100 }) };
  (drawn.props!.ref as { current: unknown }).current = wrapper;
  const divider = withProp(drawn, "onPointerDown")!;
  const handlers = divider.props as Record<string, (e: unknown) => void>;
  const target = { setPointerCapture() {}, releasePointerCapture() {} };
  handlers.onPointerDown({ preventDefault() {}, stopPropagation() {}, currentTarget: target, pointerId: 1 });
  split.pointer.x = 25;
  handlers.onPointerMove({ clientX: 60, clientY: 40 });
  handlers.onPointerUp({ currentTarget: target, pointerId: 1 });

  assert.deepEqual(split.framePoints, [{ el: wrapper, clientX: 60, clientY: 40 }]);
  const before = (split.show() as Drawn).children[0] as Drawn;
  assert.equal((before.props!.style as { width: string }).width, "25%");
});

/** Every element in a rendered tree of type `type`. */
function ofType(node: unknown, type: unknown): Drawn[] {
  if (!node || typeof node !== "object") return [];
  const el = node as Drawn;
  return [...(el.type === type ? [el] : []), ...(el.children ?? []).flatMap((c) => ofType(c, type))];
}

test("draws the divider as core's line down the split, taken 11 px either side under the sideways cursor", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  const [line] = ofType(split.show(), HandleLine);
  const props = line.props!;
  assert.deepEqual([props.from, props.to], [{ x: 50, y: 0 }, { x: 50, y: 100 }]);
  assert.equal(props.grab, 11);
  assert.equal(props.cursor, "crop-resize-ew");
  assert.equal(typeof props.onPointerDown, "function");
});

test("puts core's split knob at the divider's middle, which drags it too", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  const drawn = split.show();
  const [knob] = ofType(drawn, HandleDot);
  const [line] = ofType(drawn, HandleLine);
  assert.equal(knob.props!.glyph, "split");
  assert.deepEqual(knob.props!.at, { x: 50, y: 50 });
  assert.equal(knob.props!.cursor, "crop-resize-ew");
  for (const handler of ["onPointerDown", "onPointerMove", "onPointerUp"]) assert.equal(knob.props![handler], line.props![handler]);
});

test("draws the labels in the handles' colours, the theme's text on its base surface, with no colour of its own", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  const drawn = split.show();
  const words = labels(drawn).filter((el) => el.children.includes("Before") || el.children.includes("After"));
  for (const word of words) {
    const style = word.props!.style as Record<string, unknown>;
    assert.equal(style.background, tokens.surface0);
    assert.equal(style.color, tokens.textPrimary);
  }
  const literal = /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i;
  const styles = (node: unknown): unknown[] =>
    !node || typeof node !== "object" ? [] : [(node as Drawn).props?.style, ...((node as Drawn).children ?? []).flatMap(styles)];
  assert.doesNotMatch(JSON.stringify(styles(drawn)), literal);
});

/** Every element in a rendered tree that holds a text directly. */
function labels(node: unknown): Drawn[] {
  if (!node || typeof node !== "object") return [];
  const el = node as Drawn;
  const own = (el.children ?? []).some((c) => typeof c === "string") ? [el] : [];
  return [...own, ...(el.children ?? []).flatMap(labels)];
}

// Larger text grows core's small type and drops its all-caps headings; the
// words over the photo follow it, as core's status-bar words do.
test("sets the split's labels in core's small type, cased as core's headings", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  const words = labels(split.show()).filter((el) => el.children.includes("Before") || el.children.includes("After"));
  assert.equal(words.length, 2);
  for (const word of words) {
    const style = word.props!.style as Record<string, unknown>;
    assert.equal(style.fontSize, tokens.textXs);
    assert.equal(style.textTransform, tokens.headingCase);
    assert.equal(style.letterSpacing, tokens.headingTracking);
  }
});

test("sets the Before badge in core's type, cased as core's headings", (t) => {
  const split = openSplit({ split: false });
  t.after(() => split.close());

  split.press(0);
  const badge = split.badge()!;
  assert.deepEqual(badge.children, ["Before"]);
  const style = badge.props!.style as Record<string, unknown>;
  assert.equal(style.fontSize, tokens.textSm);
  assert.equal(style.textTransform, tokens.headingCase);
  assert.equal(style.letterSpacing, tokens.headingTracking);
});

// Holding or tapping the Before key over the split shows the Before on both
// sides, so the right side can't still claim to be the edit.
test("names the right side as the Before while the Before key shows it", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.press(0);
  assert.deepEqual(texts(split.show()).sort(), ["Before", "Before"]);
  split.release(1000);
  assert.deepEqual(texts(split.show()).sort(), ["After", "Before"]);
});

test("names the right side after the reference while the Before key shows it", (t) => {
  const split = openSplit();
  t.after(() => split.close());

  split.write("compare.reference", WARM);
  split.press(0);
  assert.deepEqual(texts(split.show()).sort(), ["Warm", "Warm"]);
});

// In the interface's language (Safelight 3.2.11, #326). The text is keyed by
// the English: the status-bar control, the badge and the split's names read it
// through api.i18n, and what the extension registers (its shortcuts' labels)
// Safelight translates under the same keys. A reference's name is another
// extension's, shown as it is.

const LOCALES = path.join(EXT_DIR, "locales");
const manifest = JSON.parse(readFileSync(path.join(EXT_DIR, "safelight.json"), "utf8")) as {
  name: string;
  minAppVersion: string;
  languages: { available: string[] };
};
const locale = (code: string): Record<string, string> =>
  JSON.parse(readFileSync(path.join(LOCALES, `${code}.json`), "utf8"));
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** Every key Image Comparison shows: its name and shortcuts, the control
 *  bound and unbound, the Before badge, and the split's names (its After is
 *  the badge's). */
function shownKeys(): string[] {
  const split = openSplit({ split: false });
  try {
    const keys = new Set<string>([manifest.name]);
    for (const s of split.shortcuts.values()) keys.add(s.label);
    split.toolbar();
    split.bindings[SPLIT_ID] = "Shift+|";
    split.toolbar();
    split.press(0);
    split.badge();
    split.toggleSplit();
    split.release(1000);
    split.show();
    for (const k of split.asked) keys.add(k);
    return [...keys].sort();
  } finally {
    split.close();
  }
}

test("declares the languages it ships, and needs the Safelight that reads them", () => {
  const files = readdirSync(LOCALES).map((f) => f.replace(/\.json$/, "")).sort();
  assert.deepEqual([...manifest.languages.available].sort(), files);
  assert.equal(manifest.minAppVersion, "3.2.11");
});

test("translates every key it shows, in every language, with the same placeholders", () => {
  const keys = shownKeys();
  for (const code of manifest.languages.available) {
    const table = locale(code);
    assert.deepEqual(keys.filter((k) => !(k in table)), [], `${code} is missing`);
    assert.deepEqual(Object.keys(table).filter((k) => !keys.includes(k)), [], `${code} has unused`);
    for (const k of keys) assert.deepEqual(placeholders(table[k]), placeholders(k), `${code} ${k}`);
  }
});

test("names the control and the split's sides in the language in use, and a reference by its own name", (t) => {
  const fr = locale("fr");
  const split = openSplit({ split: false, language: "fr", messages: fr });
  t.after(() => split.close());

  split.bindings[SPLIT_ID] = "Shift+|";
  const control = split.toolbar();
  assert.deepEqual(texts(control), [fr.Compare]);
  assert.equal(control.props!.title, fr["Before / after split ({combo})"].replace("{combo}", "Shift+|"));
  split.toggleSplit();
  assert.deepEqual(texts(split.show()).sort(), [fr.After, fr.Before].sort());
  split.write("compare.reference", WARM);
  assert.deepEqual(texts(split.show()).sort(), [fr.After, "Warm"].sort());
});
