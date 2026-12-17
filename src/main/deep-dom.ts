// Page-side helpers that see through OPEN shadow roots, as source text to paste
// at the top of a script evaluated in the page.
//
// Why: `document.querySelectorAll`, `contains` and `elementFromPoint` all stop at
// a shadow host. On a web-component app (Salesforce, design systems) every button
// lives behind one, so a script using the plain DOM calls reports "no match" on a
// control the user is looking at. Closed shadow roots stay unreachable: the page
// itself cannot read them.
//
// Pure text, evaluated against fake nodes in deep-dom.test.ts.

export const DEEP_DOM = `
  // Every searchable root: the document, then each open shadow root, nested ones included.
  const deepRoots = () => {
    const out = [document];
    for (let i = 0; i < out.length; i++) {
      for (const el of out[i].querySelectorAll('*')) if (el.shadowRoot) out.push(el.shadowRoot);
    }
    return out;
  };
  const deepAll = (selector) => deepRoots().flatMap((root) => [...root.querySelectorAll(selector)]);
  // The parent across a shadow boundary: a shadow root's parent is its host.
  const deepParent = (n) => n.parentNode || n.host || null;
  const deepContains = (a, b) => {
    for (let n = b; n; n = deepParent(n)) if (n === a) return true;
    return false;
  };
  // Drop every element that contains another one of the list.
  const deepestOf = (els) => {
    const ancestors = new Set();
    for (const el of els) {
      for (let n = deepParent(el); n && !ancestors.has(n); n = deepParent(n)) ancestors.add(n);
    }
    return els.filter((el) => !ancestors.has(el));
  };
  // Every element that can carry rendered text: below <body>, and inside each shadow root.
  const deepElements = () =>
    deepRoots().flatMap((root) => [...root.querySelectorAll(root === document ? 'body *' : '*')]);
  // closest() that keeps climbing past the shadow root.
  const deepClosest = (el, selector) => {
    for (let e = el; e; e = e.getRootNode().host) {
      const m = e.closest(selector);
      if (m) return m;
    }
    return null;
  };
  // What really sits at a point: elementFromPoint stops at the host, so go in.
  const deepHit = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  // Does a click landing on \`hit\` act on \`el\`? Beyond plain containment: text
  // projected into a slot belongs to the host, though it shows inside the button of
  // its shadow tree, and a label drawn over its own checkbox toggles it.
  const deepReaches = (el, hit) => {
    if (!hit) return false;
    if (deepContains(el, hit)) return true;
    if (hit.shadowRoot && deepContains(hit.shadowRoot, el)) return true;
    const label = deepClosest(hit, 'label');
    return !!label && label.control === el;
  };`
