// What the coordinator runs in a page. It is injected before the page's own scripts, keeps the
// elements of the last snapshot, and answers through `window.nsh.postMessage`.
//
// The snapshot model is adapted from Playwright's injected ARIA snapshot, by way of Ait's desktop
// client. Copyright (c) Microsoft Corporation. Licensed under the Apache License, Version 2.0.
(() => {
  "use strict";
  const NAME = "__aitBrowserAutomation__";
  const TOKEN = "@TOKEN@";
  if (Object.prototype.hasOwnProperty.call(window, NAME)) return;

  // Taken before the page can replace them.
  const { stringify } = JSON;
  const { now } = Date;
  const evaluateSource = window.eval;
  const setTimer = window.setTimeout.bind(window);
  const clearTimer = window.clearTimeout.bind(window);
  const bridge = window.nsh;
  const postMessage = bridge && bridge.postMessage;

  const MAX_NODES = 1500;
  const MAX_REFS = 500;
  const MAX_TEXT_LENGTH = 80000;
  const TRUNCATION_MARKER = '- text: "Snapshot truncated."';
  const MAX_RESULT_LENGTH = 80000;
  const MAX_RESULT_PREVIEW_LENGTH = 79000;
  const MAX_LOG_ENTRIES = 200;
  const MAX_LOG_LENGTH = 4000;
  const MAX_MESSAGE_LENGTH = 2000;
  const MAX_DIALOGS = 20;
  const ACTIONABLE_LIMIT_MS = 5000;
  // Longer than any click takes to arrive, short enough that a person's next dialog is theirs.
  const DIALOG_HOLD_MS = 5000;

  const send = (message) => {
    const text = stringify({ aitAutomation: TOKEN, ...message });
    if (postMessage) postMessage.call(bridge, text);
    else window.nsh.postMessage(text);
  };
  const sleep = (ms) => new Promise((resolve) => setTimer(resolve, ms));
  const describe = (error) =>
    String(error instanceof Error ? error.message : error).slice(0, MAX_MESSAGE_LENGTH) || "Error";

  class Failure extends Error {
    constructor(code, message, retryable = false) {
      super(message);
      this.code = code;
      this.retryable = retryable;
    }
  }
  const staleRef = (ref) =>
    new Failure(
      "browser_stale_ref",
      `Browser element reference ${ref} is stale. Take a new snapshot and try again.`,
    );

  // --- Console -----------------------------------------------------------------------------------

  const consoleEntries = [];
  const record = (level, message, source, line) => {
    consoleEntries.push({
      level,
      message: message.slice(0, MAX_LOG_LENGTH),
      ...(source ? { source: String(source) } : {}),
      ...(Number.isInteger(line) ? { line } : {}),
      timestamp: now(),
    });
    if (consoleEntries.length > MAX_LOG_ENTRIES) consoleEntries.shift();
  };
  const printable = (value) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || String(value);
    try {
      return typeof value === "object" && value !== null
        ? (stringify(value) ?? String(value))
        : String(value);
    } catch {
      return Object.prototype.toString.call(value);
    }
  };
  for (const level of ["debug", "log", "info", "warn", "error"]) {
    const original = console[level];
    if (typeof original !== "function") continue;
    console[level] = function (...values) {
      try {
        record(level, values.map(printable).join(" "));
      } catch {
        // A value that cannot be printed must not break the page's own logging.
      }
      return original.apply(this, values);
    };
  }
  window.addEventListener("error", (event) => {
    if (event.message) record("error", String(event.message), event.filename, event.lineno);
  });
  window.addEventListener("unhandledrejection", (event) => {
    record("error", `Unhandled rejection: ${printable(event.reason)}`);
  });

  const networkEntries = () =>
    [...performance.getEntriesByType("resource"), ...performance.getEntriesByType("navigation")]
      .slice(-MAX_LOG_ENTRIES)
      .map((entry) => ({
        url: entry.name,
        ...(entry.initiatorType === "navigation" ? { method: "GET" } : {}),
        ...(entry.responseStatus ? { status: entry.responseStatus } : {}),
        type: entry.initiatorType,
        startTime: entry.startTime,
        duration: entry.duration,
        ...(typeof entry.transferSize === "number" ? { transferSize: entry.transferSize } : {}),
      }));

  // --- Dialogs -----------------------------------------------------------------------------------

  // A dialog would stop the page, and the agent with it. While a command runs they are answered as
  // Ait's desktop client does (alerts accepted, questions declined) and reported.
  let dialogs = [];
  let restoreDialogs = null;
  let dialogTimer = 0;
  const holdDialogs = () => {
    clearTimer(dialogTimer);
    if (restoreDialogs) return;
    const originals = { alert: window.alert, confirm: window.confirm, prompt: window.prompt };
    const shims = {
      alert: (message = "") => note("alert", message, "accepted"),
      confirm: (message = "") => {
        note("confirm", message, "dismissed");
        return false;
      },
      prompt: (message = "", defaultValue = "") => {
        note("prompt", message, "dismissed", { defaultValue: String(defaultValue ?? "") });
        return null;
      },
    };
    Object.assign(window, shims);
    restoreDialogs = () => {
      for (const kind of Object.keys(shims)) {
        if (window[kind] === shims[kind]) window[kind] = originals[kind];
      }
      restoreDialogs = null;
    };
  };
  const note = (type, message, action, more = {}) => {
    if (dialogs.length < MAX_DIALOGS) {
      dialogs.push({ type, message: String(message ?? ""), ...more, action, timestamp: now() });
    }
  };
  const takeDialogs = () => {
    const taken = dialogs;
    dialogs = [];
    return taken;
  };
  const releaseDialogs = () => {
    clearTimer(dialogTimer);
    if (restoreDialogs) restoreDialogs();
  };

  // --- Roles and names ---------------------------------------------------------------------------

  const ACTIONABLE_ROLES = new Set([
    "button",
    "checkbox",
    "combobox",
    "link",
    "menuitem",
    "option",
    "radio",
    "searchbox",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "textbox",
    "treeitem",
  ]);
  const TAG_ROLES = {
    button: "button",
    select: "combobox",
    textarea: "textbox",
    summary: "button",
    main: "main",
    nav: "navigation",
    header: "banner",
    footer: "contentinfo",
    ul: "list",
    ol: "list",
    li: "listitem",
    table: "table",
    tr: "row",
    th: "columnheader",
    td: "cell",
    iframe: "iframe",
  };
  const INPUT_ROLES = {
    checkbox: "checkbox",
    radio: "radio",
    button: "button",
    submit: "button",
    reset: "button",
    range: "slider",
    number: "spinbutton",
    search: "searchbox",
    hidden: null,
  };
  const UNTYPED_INPUTS = new Set([
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ]);

  const tagOf = (element) => element.tagName.toLowerCase();
  const inputType = (element) => (element.getAttribute("type") || "text").toLowerCase();
  const normalizeText = (value) =>
    String(value || "")
      .replace(/[\u200b\u00ad]/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit && explicit !== "presentation" && explicit !== "none") {
      return explicit.trim().split(/\s+/)[0].toLowerCase();
    }
    const tag = tagOf(element);
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "a") return element.hasAttribute("href") ? "link" : null;
    if (tag === "section") return element.getAttribute("aria-label") ? "region" : null;
    if (tag === "input") {
      const role = INPUT_ROLES[inputType(element)];
      return role === undefined ? "textbox" : role;
    }
    if (Object.hasOwn(TAG_ROLES, tag)) return TAG_ROLES[tag];
    return element.isContentEditable ? "textbox" : null;
  };

  const labelOf = (element) => {
    const label = (element.labels && element.labels[0]) || element.closest("label");
    return label ? normalizeText(label.textContent) : "";
  };

  const nameOf = (element, role) => {
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const name = normalizeText(
        labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || "")
          .join(" "),
      );
      if (name) return name;
    }
    const isField = tagOf(element) === "input" || tagOf(element) === "textarea";
    const candidates = [
      () => element.getAttribute("aria-label"),
      () => labelOf(element),
      () => element.getAttribute("alt"),
      () => element.getAttribute("title"),
      () => isField && element.getAttribute("placeholder"),
      // What a password field holds is the user's secret, not its name.
      () => isField && inputType(element) !== "password" && element.value,
      () => (role === "heading" || ACTIONABLE_ROLES.has(role)) && element.textContent,
    ];
    for (const candidate of candidates) {
      const name = normalizeText(candidate());
      if (name) return name;
    }
    return "";
  };

  /** What must still be true of an element for its reference to mean the same thing. */
  const fingerprintOf = (element, role, name) => {
    const isValue =
      (tagOf(element) === "input" || tagOf(element) === "textarea") &&
      name === normalizeText(element.value);
    return stringify([
      role,
      isValue ? "" : name,
      tagOf(element),
      element.getAttribute("type") || "",
      element.getAttribute("aria-label") || "",
    ]);
  };

  const isDisabled = (element) =>
    Boolean(
      element.disabled ||
        element.closest('fieldset[disabled], [aria-disabled="true"]'),
    );

  const visibilityOf = (element) => {
    const style = getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity || "1") === 0
    ) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? "box" : "boxless";
  };

  // --- Snapshot ----------------------------------------------------------------------------------

  let refs = new Map();

  const attributesOf = (element, role) => {
    const attributes = [];
    if (role === "heading") {
      const tag = tagOf(element);
      const level = /^h[1-6]$/.test(tag)
        ? Number(tag.slice(1))
        : Number(element.getAttribute("aria-level") || 0);
      if (level) attributes.push(`level=${level}`);
    }
    if (element.matches('input[type="checkbox" i], input[type="radio" i]')) {
      attributes.push(`checked=${element.checked}`);
    }
    for (const state of ["checked", "expanded", "pressed", "selected"]) {
      const value = element.getAttribute(`aria-${state}`);
      if (value) attributes.push(`${state}=${value}`);
    }
    return attributes;
  };

  const snapshot = () => {
    refs = new Map();
    const stats = { nodeCount: 0, refCount: 0, textLength: 0, iframeCount: 0, maxDepth: 0 };
    let truncated = false;
    let textBudget = MAX_TEXT_LENGTH;

    // Returns the lines of a node and of what is in it.
    const visit = (node, depth, indent) => {
      if (stats.nodeCount >= MAX_NODES) {
        truncated = true;
        return [];
      }
      stats.nodeCount += 1;
      stats.maxDepth = Math.max(stats.maxDepth, depth);
      if (node.nodeType === Node.TEXT_NODE) {
        const text = normalizeText(node.textContent).slice(0, textBudget);
        if (normalizeText(node.textContent).length > textBudget) truncated = true;
        textBudget -= text.length;
        return text ? [`${"  ".repeat(indent)}- text: ${stringify(text)}`] : [];
      }
      if (!(node instanceof Element) || node.getAttribute("aria-hidden") === "true") return [];
      const visibility = visibilityOf(node);
      if (!visibility) return [];
      if (tagOf(node) === "iframe") stats.iframeCount += 1;
      const role = visibility === "box" ? roleOf(node) : null;
      // References are numbered in the order of the page, a parent before its children.
      const own = role ? describeElement(node, role, indent) : null;
      const lines = own ? [own] : [];
      for (const child of childrenOf(node)) {
        if (truncated) break;
        lines.push(...visit(child, depth + 1, own ? indent + 1 : indent));
      }
      return lines;
    };
    const childrenOf = (node) => (node.shadowRoot || node).childNodes;
    const describeElement = (element, role, indent) => {
      const name = nameOf(element, role);
      const attributes = attributesOf(element, role);
      if (ACTIONABLE_ROLES.has(role) && !isDisabled(element)) {
        if (stats.refCount < MAX_REFS) {
          stats.refCount += 1;
          const ref = `@e${stats.refCount}`;
          refs.set(ref, { element, fingerprint: fingerprintOf(element, role, name) });
          attributes.push(`ref=${ref}`);
        } else {
          truncated = true;
        }
      }
      return (
        `${"  ".repeat(indent)}- ${role}` +
        (name ? ` ${stringify(name)}` : "") +
        (attributes.length > 0 ? ` [${attributes.join(" ")}]` : "")
      );
    };

    const title = normalizeText(document.title);
    const lines = [`- document${title ? ` ${stringify(title)}` : ""}`];
    for (const child of (document.body || document.documentElement).childNodes) {
      if (truncated) break;
      lines.push(...visit(child, 1, 1));
    }
    let text = lines.join("\n");
    if (truncated || text.length > MAX_TEXT_LENGTH) {
      truncated = true;
      const room = MAX_TEXT_LENGTH - TRUNCATION_MARKER.length - 1;
      if (text.length > room) text = text.slice(0, room).replace(/\n[^\n]*$/, "");
      text += `\n${TRUNCATION_MARKER}`;
    }
    stats.textLength = text.length;
    return { url: location.href, title: document.title, snapshot: text, truncated, stats };
  };

  const resolve = (ref) => {
    const known = refs.get(ref);
    if (known && known.element.isConnected) {
      const role = roleOf(known.element) || "generic";
      const current = fingerprintOf(known.element, role, nameOf(known.element, role));
      if (current === known.fingerprint) return known.element;
    }
    throw staleRef(ref);
  };

  // --- Elements that can be used -----------------------------------------------------------------

  const isEditable = (element) => {
    if (element.isContentEditable) return true;
    const tag = tagOf(element);
    if (tag !== "textarea" && tag !== "select") {
      if (tag !== "input" || UNTYPED_INPUTS.has(inputType(element))) return false;
    }
    return !element.readOnly && !isDisabled(element);
  };
  const centerOf = (rect) => ({
    x: Math.min(Math.max(rect.left + rect.width / 2, 0), Math.max(innerWidth - 1, 0)),
    y: Math.min(Math.max(rect.top + rect.height / 2, 0), Math.max(innerHeight - 1, 0)),
  });
  const sameRect = (a, b) =>
    ["x", "y", "width", "height"].every((side) => Math.abs(a[side] - b[side]) < 0.25);
  const elementAt = (point) => {
    let hit = document.elementFromPoint(point.x, point.y);
    while (hit && hit.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const holds = (element, hit) => {
    for (let node = hit; node; node = node.parentNode || node.host) {
      if (node === element) return true;
    }
    return false;
  };

  /** Waits until the element is visible, enabled, still and not covered; its center. */
  const actionable = async (ref, needsEditable = false) => {
    const deadline = performance.now() + ACTIONABLE_LIMIT_MS;
    let obstacle;
    do {
      const element = resolve(ref);
      if (visibilityOf(element) !== "box") obstacle = "it is not visible";
      else if (isDisabled(element)) obstacle = "it is disabled";
      else if (needsEditable && !isEditable(element)) obstacle = "it cannot be edited";
      else {
        element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        // Animation frames stop in a tab that is not shown; timers go on.
        await sleep(16);
        const first = element.getBoundingClientRect();
        await sleep(16);
        const second = element.getBoundingClientRect();
        const point = centerOf(second);
        if (!sameRect(first, second)) obstacle = "it is moving";
        else if (!holds(element, elementAt(point))) obstacle = "something covers it";
        else return { element, point };
      }
      await sleep(25);
    } while (performance.now() <= deadline);
    throw new Failure(
      "browser_timeout",
      `Timed out waiting for browser element ${ref} to become actionable: ${obstacle}.`,
      true,
    );
  };

  // --- Input by script ---------------------------------------------------------------------------

  const pointer = (type, element, point, more = {}) => {
    const Constructor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    const { enters, ...init } = more;
    return element.dispatchEvent(
      new Constructor(type, {
        bubbles: !enters,
        cancelable: !enters,
        composed: true,
        view: window,
        clientX: point.x,
        clientY: point.y,
        ...(Constructor === PointerEvent
          ? { pointerId: 1, pointerType: "mouse", isPrimary: true }
          : {}),
        ...init,
      }),
    );
  };
  const moveOver = (element, point, init = {}) => {
    pointer("pointerover", element, point, init);
    pointer("pointerenter", element, point, { ...init, enters: true });
    pointer("mouseover", element, point, init);
    pointer("mouseenter", element, point, { ...init, enters: true });
    pointer("pointermove", element, point, init);
    pointer("mousemove", element, point, init);
  };
  const focusable = (element) =>
    element.closest(
      'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=""], ' +
        '[contenteditable="true"]',
    );

  const press = (element, point, init, detail) => {
    const held = { ...init, buttons: [1, 4, 2][init.button], detail };
    pointer("pointerdown", element, point, held);
    if (pointer("mousedown", element, point, held)) {
      const target = focusable(element);
      if (target) target.focus({ preventScroll: true });
      else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
    pointer("pointerup", element, point, { ...init, detail });
    pointer("mouseup", element, point, { ...init, detail });
    if (init.button === 0) pointer("click", element, point, { ...init, detail });
    else pointer("auxclick", element, point, { ...init, detail });
    if (init.button === 2) pointer("contextmenu", element, point, init);
  };

  const click = async ({ ref, button, doubleClick, modifiers }) => {
    const { element, point } = await actionable(ref);
    const target = elementAt(point) || element;
    const init = {
      button: { left: 0, middle: 1, right: 2 }[button],
      altKey: modifiers.includes("Alt"),
      ctrlKey: modifiers.includes("Control"),
      metaKey: modifiers.includes("Meta"),
      shiftKey: modifiers.includes("Shift"),
    };
    moveOver(target, point, init);
    press(target, point, init, 1);
    if (doubleClick) {
      press(target, point, init, 2);
      if (init.button === 0) pointer("dblclick", target, point, { ...init, detail: 2 });
    }
    return point;
  };

  const hover = async ({ ref }) => {
    const { element, point } = await actionable(ref);
    moveOver(elementAt(point) || element, point);
    return point;
  };

  const drag = async ({ sourceRef, targetRef }) => {
    // The end first: showing it may scroll the start, whose place counts when the drag begins.
    await actionable(targetRef);
    const source = await actionable(sourceRef);
    const target = resolve(targetRef);
    const end = centerOf(target.getBoundingClientRect());
    const start = source.point;
    const held = { button: 0, buttons: 1 };
    const from = elementAt(start) || source.element;
    moveOver(from, start);
    pointer("pointerdown", from, start, held);
    pointer("mousedown", from, start, held);
    const dragged = from.closest('[draggable="true"]');
    const transfer = dragged ? new DataTransfer() : null;
    const dragEvent = (type, element, point) =>
      element.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: type !== "dragleave" && type !== "dragend",
          composed: true,
          view: window,
          clientX: point.x,
          clientY: point.y,
          dataTransfer: transfer,
        }),
      );
    const native = Boolean(dragged) && dragEvent("dragstart", dragged, start);
    let over = null;
    const STEPS = 8;
    for (let step = 1; step <= STEPS; step += 1) {
      const point = {
        x: start.x + ((end.x - start.x) * step) / STEPS,
        y: start.y + ((end.y - start.y) * step) / STEPS,
      };
      const hit = elementAt(point) || (step === STEPS ? target : document.body);
      if (native) {
        if (hit !== over) {
          dragEvent("dragenter", hit, point);
          if (over) dragEvent("dragleave", over, point);
        }
        // A target takes the drop by cancelling this event.
        const taken = !dragEvent("dragover", hit, point);
        if (step === STEPS && taken) dragEvent("drop", hit, point);
      } else {
        pointer("pointermove", hit, point, held);
        pointer("mousemove", hit, point, held);
      }
      over = hit;
      await sleep(16);
    }
    if (native) {
      dragEvent("dragend", dragged, end);
    } else {
      pointer("pointerup", over, end, { button: 0 });
      pointer("mouseup", over, end, { button: 0 });
    }
    return { source: start, target: end };
  };

  const canScroll = (element, deltaX, deltaY) => {
    const style = getComputedStyle(element);
    const root = element === document.scrollingElement;
    const along = (overflow, position, size, client, delta) =>
      delta !== 0 &&
      (root ? overflow !== "hidden" : /auto|scroll|overlay/.test(overflow)) &&
      (delta < 0 ? position > 0 : position + client < size - 1);
    return (
      along(style.overflowX, element.scrollLeft, element.scrollWidth, element.clientWidth, deltaX) ||
      along(style.overflowY, element.scrollTop, element.scrollHeight, element.clientHeight, deltaY)
    );
  };
  const scroll = async ({ ref, deltaX, deltaY }) => {
    const point = ref ? (await actionable(ref)).point : { x: innerWidth / 2, y: innerHeight / 2 };
    const hit = elementAt(point) || document.documentElement;
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: point.x,
      clientY: point.y,
      deltaX,
      deltaY,
    });
    // Maps and editors scroll by themselves and say so by cancelling the event.
    if (hit.dispatchEvent(wheel)) {
      let element = hit;
      while (element && !(element instanceof Element && canScroll(element, deltaX, deltaY))) {
        element = element.parentNode || element.host;
      }
      (element || document.scrollingElement || document.documentElement).scrollBy({
        left: deltaX,
        top: deltaY,
        behavior: "instant",
      });
    }
    return point;
  };

  // Frameworks watch the element's own `value`; the prototype's setter is the one a person's
  // typing goes through.
  const setValue = (element, value) => {
    const prototype = Object.getPrototypeOf(element);
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
  };
  const changed = (element) => {
    element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const reveal = (element) => {
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    if (typeof element.focus === "function") element.focus({ preventScroll: true });
  };

  const fill = ({ ref, value }) => {
    const element = resolve(ref);
    if (!isEditable(element)) {
      throw new Failure("browser_unknown_error", `Browser element ${ref} cannot be edited.`);
    }
    reveal(element);
    if ("value" in element) {
      setValue(element, value);
      changed(element);
    } else {
      element.textContent = value;
      element.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }),
      );
    }
    return null;
  };

  const select = ({ ref, value }) => {
    const element = resolve(ref);
    if (!(element instanceof HTMLSelectElement)) {
      throw new Failure("browser_unknown_error", `Browser element ${ref} is not a select element.`);
    }
    const options = [...element.options];
    const option =
      options.find((each) => each.value === value) ||
      options.find((each) => normalizeText(each.label) === value);
    if (!option || option.disabled) {
      throw new Failure("browser_unknown_error", `Browser element ${ref} has no such option.`);
    }
    reveal(element);
    setValue(element, option.value);
    changed(element);
    return null;
  };

  const insertText = (element, text) => {
    // It goes through the editor of the browser: selection, undo and `beforeinput` included.
    if (document.execCommand("insertText", false, text)) return;
    if ("value" in element && typeof element.setRangeText === "function") {
      const at = element.selectionStart ?? element.value.length;
      const next = element.value.slice(0, at) + text + element.value.slice(element.selectionEnd ?? at);
      setValue(element, next);
      changed(element);
      return;
    }
    throw new Failure("browser_unknown_error", "The focused element does not take text.");
  };
  const focused = () => {
    let element = document.activeElement;
    while (element && element.shadowRoot && element.shadowRoot.activeElement) {
      element = element.shadowRoot.activeElement;
    }
    return element;
  };
  const type = async ({ ref, text }) => {
    let point = null;
    if (ref) {
      const target = await actionable(ref, true);
      ({ point } = target);
      target.element.focus({ preventScroll: true });
    }
    const element = focused();
    if (!element || !isEditable(element)) {
      throw new Failure("browser_unknown_error", "No text field has the focus.");
    }
    insertText(element, text);
    return point;
  };

  /** Focuses an element for a key, and tells whether it needs a click to be typed into. */
  const focus = async ({ ref }) => {
    const { element, point } = await actionable(ref);
    const editable = isEditable(element);
    if (!editable) element.focus({ preventScroll: true });
    return { ...point, editable };
  };

  const KEY_CODES = {
    Enter: 13,
    Tab: 9,
    Escape: 27,
    Backspace: 8,
    Delete: 46,
    " ": 32,
    PageUp: 33,
    PageDown: 34,
    End: 35,
    Home: 36,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
  };
  const moveFocus = (from, step) => {
    const stops = [
      ...document.querySelectorAll(
        "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]",
      ),
    ].filter((each) => each.tabIndex >= 0 && !isDisabled(each) && visibilityOf(each) === "box");
    if (stops.length === 0) return;
    const at = stops.indexOf(from);
    const next = at < 0 ? (step > 0 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length;
    stops[next].focus();
  };
  // What a browser does for a key that no script cancelled.
  const performKey = (element, key, shift) => {
    const tag = tagOf(element);
    const isButton =
      tag === "button" ||
      tag === "summary" ||
      (tag === "input" && ["button", "submit", "reset"].includes(inputType(element)));
    if (key === "Tab") moveFocus(element, shift ? -1 : 1);
    else if (key === "Enter" && tag === "textarea") insertText(element, "\n");
    else if (key === "Enter" && element.isContentEditable) document.execCommand("insertParagraph");
    else if (key === "Enter" && (isButton || tag === "a")) element.click();
    else if (key === "Enter" && tag === "input" && element.form) element.form.requestSubmit();
    else if (key === " " && (isButton || ["checkbox", "radio"].includes(element.type))) element.click();
    else if (key === "Backspace" && isEditable(element)) document.execCommand("delete");
    else if (key === "Delete" && isEditable(element)) document.execCommand("forwardDelete");
    else if (key.length === 1 && isEditable(element)) insertText(element, key);
  };
  const keypress = async ({ ref, key: name }) => {
    let point = null;
    if (ref) {
      const target = await actionable(ref);
      ({ point } = target);
      target.element.focus({ preventScroll: true });
    }
    const element = focused() || document.body;
    // `Control+Shift+a`; a plus sign alone is a key.
    const parts = name.length > 1 ? name.split("+") : [name];
    let key = parts.pop() || "+";
    if (key === "Space") key = " ";
    const held = new Set(parts);
    const init = {
      key,
      code: key === " " ? "Space" : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
      keyCode: KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0),
      altKey: held.has("Alt"),
      ctrlKey: held.has("Control"),
      metaKey: held.has("Meta"),
      shiftKey: held.has("Shift"),
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
    };
    const plain = !init.altKey && !init.ctrlKey && !init.metaKey;
    let proceed = element.dispatchEvent(new KeyboardEvent("keydown", init));
    if (proceed && plain && (key.length === 1 || key === "Enter")) {
      proceed = element.dispatchEvent(new KeyboardEvent("keypress", init));
    }
    if (proceed && plain) performKey(element, key, init.shiftKey);
    (focused() || element).dispatchEvent(new KeyboardEvent("keyup", init));
    return point;
  };

  // --- Scripts of the agent ----------------------------------------------------------------------

  const evaluate = async ({ ref, source }, inline) => {
    let callee;
    if (inline) {
      callee = inline();
    } else {
      try {
        callee = evaluateSource(`(${source})`);
      } catch (error) {
        // The page's security policy forbids `eval`; a script the app injects is not bound by it.
        if (error instanceof EvalError) return { needsInline: true };
        throw error;
      }
    }
    if (typeof callee !== "function") {
      throw new Error("browser_evaluate input must evaluate to a function.");
    }
    const value = await (ref ? callee(resolve(ref)) : callee());
    const resultJson = stringify(value) ?? "null";
    return resultJson.length <= MAX_RESULT_LENGTH
      ? { resultJson, truncated: false }
      : { resultJson: stringify(resultJson.slice(0, MAX_RESULT_PREVIEW_LENGTH)), truncated: true };
  };

  // --- Commands ----------------------------------------------------------------------------------

  const commands = {
    snapshot,
    click,
    hover,
    drag,
    scroll,
    fill,
    select,
    type,
    focus,
    keypress,
    evaluate,
    locate: async ({ ref, editable }) => (await actionable(ref, editable)).point,
    logs: ({ maxEntries }) => ({
      console: consoleEntries.slice(-maxEntries),
      network: networkEntries().slice(-maxEntries),
    }),
    // Trusted input arrives after the call that sent it returns.
    settle: () => sleep(48),
    look: ({ text }) => ({
      url: location.href,
      found: Boolean(text) && Boolean(document.body) && document.body.innerText.includes(text),
    }),
  };
  // The dialogs of a click that the platform sends come after the command that located it.
  const HOLDS_DIALOGS = new Set(["locate", "focus"]);

  const started = new Set();
  const run = async (token, id, name, args, inline) => {
    if (token !== TOKEN) return;
    started.add(id);
    holdDialogs();
    let message;
    try {
      message = { ok: true, value: (await commands[name](args, inline)) ?? null };
    } catch (error) {
      message = {
        ok: false,
        code: error instanceof Failure ? error.code : "browser_unknown_error",
        message: describe(error),
        retryable: error instanceof Failure && error.retryable,
      };
    }
    if (HOLDS_DIALOGS.has(name) && message.ok) {
      dialogTimer = setTimer(releaseDialogs, DIALOG_HOLD_MS);
    } else {
      releaseDialogs();
    }
    send({ id, ...message, dialogs: takeDialogs() });
  };

  /** Fails a call whose script the browser could not even read. */
  const expectStarted = (token, id) => {
    if (token !== TOKEN || started.has(id)) return;
    send({
      id,
      ok: false,
      code: "browser_unknown_error",
      message: "browser_evaluate input is not a valid JavaScript function.",
      retryable: false,
      dialogs: [],
    });
  };

  Object.defineProperty(window, NAME, { value: Object.freeze({ run, expectStarted }) });
})();
