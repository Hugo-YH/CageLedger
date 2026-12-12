// One same-document entry covers all nested mobile overlays. No draft, selection
// or actor data belongs in session history. Re-arm before requesting dismissal:
// a pending save or an asynchronous guard may decline to close the panel.
type Layer = { back: () => void };
const layers: Layer[] = [];
const marker = "cageledgerMobileOverlay";
let removing = false;
let owned = false;

function marked(state: unknown) {
  return typeof state === "object" && state !== null && marker in state && state[marker] === true;
}

function arm() {
  if (removing || owned) return;
  try {
    if (!marked(history.state)) history.pushState({ ...history.state, [marker]: true }, "");
    owned = true;
  } catch {
    // Sandboxed webviews can deny history writes. Explicit controls remain available.
  }
}

function pop(event: PopStateEvent) {
  if (removing) {
    removing = false;
    if (layers.length) arm();
    else window.removeEventListener("popstate", pop);
    return;
  }
  if (!owned || marked(event.state)) return;
  owned = false;
  const layer = layers.at(-1);
  if (!layer) return;
  arm();
  layer.back();
}

function release() {
  if (layers.length || removing) return;
  if (owned && marked(history.state)) {
    removing = true;
    history.back();
  } else {
    window.removeEventListener("popstate", pop);
  }
  owned = false;
}

export function registerMobileOverlay(back: () => void) {
  const layer = { back };
  layers.push(layer);
  window.addEventListener("popstate", pop);
  arm();
  return {
    top: () => layers.at(-1) === layer,
    dispose() {
      const index = layers.indexOf(layer);
      if (index !== -1) layers.splice(index, 1);
      // StrictMode and a replacement dialog can mount again in the same commit.
      if (!layers.length) queueMicrotask(release);
    },
  };
}
