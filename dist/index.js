//#region src/runtime.ts
let _react = null;
let _api = null;
function initRuntime(api) {
	_react = api.react;
	_api = api;
}
/** The scoped SafelightAPI captured at activate(). */
function api() {
	if (!_api) throw new Error("[image-comparison] api used before activate()");
	return _api;
}
/** The app's React namespace (createElement, useState, useEffect, useRef, …). */
function R() {
	if (!_react) throw new Error("[image-comparison] runtime used before activate()");
	return _react;
}
function h(type, props, ...children) {
	return R().createElement(type, props, ...children);
}
//#endregion
//#region src/store.ts
let _store = null;
function initStore() {
	_store = api().stores.create((set) => ({
		splitOn: false,
		split: .5,
		indicator: null,
		reference: null,
		splitByReference: false,
		setSplitOn: (splitOn) => set({
			splitOn,
			splitByReference: false
		}),
		toggleSplit: () => set((s) => ({
			splitOn: !s.splitOn,
			splitByReference: false
		})),
		setSplit: (split) => set({ split: Math.max(0, Math.min(1, split)) }),
		setIndicator: (indicator) => set({ indicator }),
		setReference: (reference) => set((s) => {
			if (!reference) return s.splitByReference ? {
				reference,
				splitOn: false,
				splitByReference: false
			} : { reference };
			return (!s.reference || s.reference.source !== reference.source || s.reference.id !== reference.id) && !s.splitOn ? {
				reference,
				splitOn: true,
				splitByReference: true
			} : { reference };
		})
	}));
	return _store;
}
function compareStore() {
	if (!_store) throw new Error("[image-comparison] store used before activate()");
	return _store;
}
//#endregion
//#region src/before.ts
/** The original's tone, colour and effects with `cur`'s framing and processing
*  version. The Original snapshot can predate the photo's version (Reset all
*  edits and Update processing both raise it), and a Before rendered with
*  different processing than the After isn't a fair comparison. */
function buildBeforeParams(cur, original) {
	return {
		...original,
		crop: cur.crop,
		transform: cur.transform,
		straighten: cur.straighten,
		uprightMode: cur.uprightMode,
		guidedLines: cur.guidedLines,
		processVersion: cur.processVersion
	};
}
//#endregion
//#region src/reference.ts
const COMPARE_REFERENCE = "compare.reference";
const COMPARE_REFERENCE_DESCRIPTION = "The edit Image Comparison shows as Before for the open photo, in place of the photo as opened, or null. { photoId, source, id, label, params, paramBag }: label names the Before side; the extension that set it (source) clears it.";
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** The params are the source's copy of a stored edit, handed to core as they are. */
const isParams = (v) => isObject(v);
/** `value` as a reference for the open photo, or null when it is none, belongs
*  to another photo, or lacks a field a Before needs. Another extension writes
*  it, so it is checked rather than trusted. */
function referenceFor(value, photoId) {
	if (!isObject(value) || photoId === null || value.photoId !== photoId) return null;
	const { source, id, label, params, paramBag } = value;
	if (typeof source !== "string" || typeof id !== "string" || typeof label !== "string") return null;
	if (!isParams(params) || !isObject(paramBag)) return null;
	return {
		photoId,
		source,
		id,
		label,
		params,
		paramBag
	};
}
/** The extension values a Before of the reference draws. A capture's or
*  preview's bag is merged over the live one, so each value only the live edit
*  holds is put back at the default a stage reads when an edit holds none. */
function referenceBag(bag, live, describe) {
	const out = { ...bag };
	for (const key of Object.keys(live)) {
		if (key in out) continue;
		const fallback = describe(key)?.default;
		if (fallback !== void 0) out[key] = fallback;
	}
	return out;
}
//#endregion
//#region src/develop.ts
/** The Before: a reference another extension handed over for this photo (a
*  snapshot), else the photo as opened. Either way at the current framing and
*  processing version. Null with no photo loaded. */
function before() {
	const dev = api().stores.useDevelopStore.getState();
	const cur = dev.params;
	if (!cur || !dev.photoId) return null;
	const reference = compareStore().getState().reference;
	if (reference) {
		const describe = (key) => api().params.get(key);
		return {
			params: buildBeforeParams(cur, reference.params),
			paramBag: referenceBag(reference.paramBag, dev.paramBag ?? {}, describe),
			label: reference.label
		};
	}
	return {
		params: buildBeforeParams(cur, dev.history?.[0]?.params ?? cur),
		label: "Before"
	};
}
/** True when Develop is the module this window shows, with a photo open. */
function inDevelop() {
	return api().navigation.current() === "develop" && !!api().stores.useDevelopStore.getState().photoId;
}
//#endregion
//#region src/keys.ts
const PREVIEW_ACTION = "com.safelight.image-comparison.preview";
const SPLIT_ACTION = "com.safelight.image-comparison.split";
const TAP_MS = 220;
function showBefore() {
	const shown = before();
	if (!shown) return;
	const preview = api().stores.useDevelopStore.getState().setPreviewParams;
	if (shown.paramBag) preview(shown.params, shown.paramBag);
	else preview(shown.params);
}
function showAfter() {
	api().stores.useDevelopStore.getState().setPreviewParams(null);
}
function badge(v) {
	compareStore().getState().setIndicator(v);
}
/** The hold/toggle state behind the Before key. */
function initPreviewKeys() {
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
		}
	};
}
//#endregion
//#region src/Toolbar.ts
function CompareToolbar() {
	const { StatusButton } = api().ui;
	const combo = api().keybindings.getBinding(SPLIT_ACTION);
	const store = compareStore();
	return h(StatusButton, {
		pressed: store((s) => s.splitOn),
		onClick: store((s) => s.toggleSplit),
		title: combo ? `Before / after split (${combo})` : "Before / after split",
		"aria-label": "Toggle before/after split"
	}, "Compare");
}
//#endregion
//#region src/SliderOverlay.ts
const CAPTURE_DEBOUNCE_MS = 60;
function label(text, side) {
	const tokens = api().ui.tokens;
	return h("div", { style: {
		position: "absolute",
		top: "10px",
		[side]: "10px",
		padding: "2px 7px",
		borderRadius: "3px",
		background: "rgba(0,0,0,0.55)",
		color: "#fff",
		fontSize: tokens.textXs,
		fontWeight: 600,
		lineHeight: 1.4,
		letterSpacing: tokens.headingTracking,
		textTransform: tokens.headingCase,
		pointerEvents: "none",
		userSelect: "none"
	} }, text);
}
function SliderOverlay() {
	const react = R();
	const store = compareStore();
	const splitOn = store((s) => s.splitOn);
	const split = store((s) => s.split);
	const setSplit = store((s) => s.setSplit);
	const reference = store((s) => s.reference);
	const beforeShown = store((s) => s.indicator === "before");
	const devStore = api().stores.useDevelopStore;
	const photoId = devStore((s) => s.photoId);
	const processVersion = devStore((s) => s.params?.processVersion);
	const { rect, nonce } = api().develop.useDevelopOverlay();
	const canvasRef = react.useRef(null);
	const wrapRef = react.useRef(null);
	const draggingRef = react.useRef(false);
	const [ready, setReady] = react.useState(false);
	const visible = splitOn && !!rect && !!photoId;
	react.useEffect(() => {
		if (!visible) {
			setReady(false);
			return;
		}
		let cancelled = false;
		const timer = setTimeout(() => {
			const shown = before();
			if (!shown) return;
			const options = {
				asShown: true,
				paramBag: shown.paramBag
			};
			api().develop.captureFrame(shown.params, options).then((bitmap) => {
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
	}, [
		visible,
		nonce,
		photoId,
		processVersion,
		reference
	]);
	if (!visible || !rect) return null;
	const beforeName = reference?.label ?? "Before";
	const pct = `${Math.max(0, Math.min(1, split)) * 100}%`;
	const onDown = (e) => {
		e.preventDefault();
		e.stopPropagation();
		draggingRef.current = true;
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {}
	};
	const onMove = (e) => {
		if (!draggingRef.current) return;
		const w = wrapRef.current;
		if (!w || rect.w <= 0) return;
		setSplit(api().develop.framePoint(w, e.clientX, e.clientY).x / rect.w);
	};
	const onUp = (e) => {
		draggingRef.current = false;
		try {
			e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {}
	};
	const beforeLayer = h("div", { style: {
		position: "absolute",
		left: 0,
		top: 0,
		height: "100%",
		width: pct,
		overflow: "hidden",
		pointerEvents: "none"
	} }, h("canvas", {
		ref: canvasRef,
		style: {
			position: "absolute",
			left: 0,
			top: 0,
			width: `${rect.w}px`,
			height: `${rect.h}px`,
			opacity: ready ? 1 : 0,
			transition: "opacity 120ms linear"
		}
	}), label(beforeName, "left"));
	const divider = h("div", {
		onPointerDown: onDown,
		onPointerMove: onMove,
		onPointerUp: onUp,
		style: {
			position: "absolute",
			top: 0,
			left: pct,
			transform: "translateX(-50%)",
			height: "100%",
			width: "22px",
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			cursor: api().cursors.resolve("crop-resize-ew"),
			pointerEvents: "auto",
			touchAction: "none"
		}
	}, h("div", { style: {
		position: "absolute",
		top: 0,
		left: "50%",
		transform: "translateX(-50%)",
		width: "2px",
		height: "100%",
		background: "rgba(255,255,255,0.9)",
		boxShadow: "0 0 0 1px rgba(0,0,0,0.35)"
	} }), h("div", { style: {
		position: "relative",
		width: "26px",
		height: "26px",
		borderRadius: "50%",
		background: "rgba(255,255,255,0.95)",
		boxShadow: "0 1px 4px rgba(0,0,0,0.45)",
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
		color: "#222",
		font: "600 13px/1 system-ui, sans-serif"
	} }, "⟺"));
	return h("div", {
		ref: wrapRef,
		style: {
			position: "absolute",
			left: `${rect.x}px`,
			top: `${rect.y}px`,
			width: `${rect.w}px`,
			height: `${rect.h}px`,
			pointerEvents: "none"
		}
	}, beforeLayer, label(beforeShown ? beforeName : "After", "right"), divider);
}
//#endregion
//#region src/Indicator.ts
const FADE_MS = 1e3;
function CompareIndicator() {
	const react = R();
	const store = compareStore();
	const indicator = store((s) => s.indicator);
	const setIndicator = store((s) => s.setIndicator);
	const referenceLabel = store((s) => s.reference?.label);
	const [leaving, setLeaving] = react.useState(false);
	react.useEffect(() => {
		if (indicator !== "after") {
			setLeaving(false);
			return;
		}
		setLeaving(false);
		const raf = requestAnimationFrame(() => setLeaving(true));
		const t = setTimeout(() => setIndicator(null), FADE_MS);
		return () => {
			cancelAnimationFrame(raf);
			clearTimeout(t);
		};
	}, [indicator]);
	if (!indicator) return null;
	const isAfter = indicator === "after";
	const tokens = api().ui.tokens;
	return h("div", { style: {
		position: "absolute",
		top: "14px",
		left: "50%",
		transform: "translateX(-50%)",
		padding: "4px 12px",
		borderRadius: "4px",
		background: "rgba(0,0,0,0.6)",
		color: "#fff",
		fontSize: tokens.textSm,
		fontWeight: 600,
		lineHeight: 1.4,
		letterSpacing: tokens.headingTracking,
		textTransform: tokens.headingCase,
		pointerEvents: "none",
		userSelect: "none",
		opacity: isAfter && leaving ? 0 : 1,
		transition: isAfter ? `opacity ${FADE_MS}ms ease-out` : "none"
	} }, isAfter ? "After" : referenceLabel ?? "Before");
}
//#endregion
//#region src/index.ts
const ID = "com.safelight.image-comparison";
let previewKeys = null;
let stopReference = null;
/** Follow the edit other extensions hand over to compare with (Snapshots), as
*  the open photo's reference. */
function followReference(api) {
	const variables = api.variables;
	const develop = api.stores.useDevelopStore;
	let latest = null;
	const apply = () => compareStore().getState().setReference(referenceFor(latest, develop.getState().photoId));
	variables.register(COMPARE_REFERENCE, {
		initial: null,
		description: COMPARE_REFERENCE_DESCRIPTION
	});
	const stopVariable = variables.subscribe(COMPARE_REFERENCE, (snapshot) => {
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
function activate(api) {
	initRuntime(api);
	initStore();
	const keys = initPreviewKeys();
	previewKeys = keys;
	api.registerKeybinding({
		id: PREVIEW_ACTION,
		label: "Show original (hold or toggle)",
		category: "Develop",
		defaultCombo: "\\",
		kind: "hold",
		handler: keys.press,
		onRelease: keys.release
	});
	stopReference = followReference(api);
	api.registerKeybinding({
		id: SPLIT_ACTION,
		label: "Before / after split",
		category: "Develop",
		defaultCombo: "Shift+|",
		handler: () => {
			if (inDevelop()) compareStore().getState().toggleSplit();
		}
	});
	api.registerSlot({
		id: `${ID}.toolbar`,
		slot: "develop-toolbar",
		component: CompareToolbar
	});
	api.registerSlot({
		id: `${ID}.overlay`,
		slot: "develop-canvas-overlay",
		component: SliderOverlay,
		order: 50
	});
	api.registerSlot({
		id: `${ID}.indicator`,
		slot: "develop-canvas-overlay",
		component: CompareIndicator,
		order: 60
	});
}
function deactivate() {
	previewKeys?.dispose();
	previewKeys = null;
	stopReference?.();
	stopReference = null;
}
//#endregion
export { activate, deactivate };
