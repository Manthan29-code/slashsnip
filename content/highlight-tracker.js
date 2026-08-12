// content/highlight-tracker.js
//
// Why the CSS Custom Highlight API instead of wrapping matches in <span>?
// Sites like ChatGPT/Claude/Gemini use ProseMirror-style editors that own
// their DOM. Injecting a <span> ourselves is a foreign mutation to them —
// on their next re-render they may strip it out or, worse, get confused
// about their own document model. The Highlight API (Chrome 105+) lets us
// register Range objects for a purely visual underline via CSS, without
// touching the DOM at all. If it's unsupported, we degrade gracefully:
// matches are still tracked and still expandable on hover, just without
// the visible underline.

(function (global) {
  const SUPPORTED = typeof Highlight !== 'undefined' && !!CSS.highlights;

  class HighlightTracker {
    constructor() {
      this.matches = new Map(); // id -> { range, command, root }
      this._counter = 0;
      if (SUPPORTED) {
        this.highlight = new Highlight();
        CSS.highlights.set('snipcmd-match', this.highlight);
      }
    }

    get isSupported() {
      return SUPPORTED;
    }

    add(range, command, root) {
      const id = 'm' + this._counter++;
      this.matches.set(id, { range, command, root });
      if (SUPPORTED) this.highlight.add(range);
      return id;
    }

    remove(id) {
      const m = this.matches.get(id);
      if (!m) return;
      if (SUPPORTED) this.highlight.delete(m.range);
      this.matches.delete(id);
    }

    // Drop matches whose Range no longer makes sense (e.g. the text
    // changed underneath them, or the containing root was removed).
    clearAll() {
      if (SUPPORTED) this.highlight.clear();
      this.matches.clear();
    }

    clearForRoot(root) {
      for (const [id, m] of this.matches) {
        if (m.root === root) this.remove(id);
      }
    }

    // Hit-test a viewport point (from a mousemove/mouseover) against all
    // tracked ranges, so we know when to show the accept-popup.
    findAtPoint(x, y) {
      for (const [id, m] of this.matches) {
        let rects;
        try {
          rects = m.range.getClientRects();
        } catch (e) {
          continue; // range detached from a removed node
        }
        for (const r of rects) {
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
            return { id, ...m };
          }
        }
      }
      return null;
    }

    get(id) {
      return this.matches.get(id) || null;
    }
  }

  global.__SnipCmdHighlightTracker = HighlightTracker;
})(window);
