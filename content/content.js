// content/content.js
// Orchestrates everything: watches typing, decides between "still typing a
// prefix -> show autocomplete dropdown" vs "finished a full command in a
// rich editor -> underline it and wait for hover-accept", and performs the
// actual expansion via editor-adapter.js.
//
// KNOWN LIMITATIONS (being upfront about these rather than pretending the
// implementation is bulletproof):
//  - Only single-line-ish token lookup: we search up to 60 chars back for
//    a "\" that isn't preceded by whitespace. Very long trigger words
//    beyond that window won't be found (unlikely in practice).
//  - Hover-to-accept underline only works in contenteditable-based editors
//    (which covers ChatGPT/Claude/Gemini). Plain <textarea>/<input> use
//    the autocomplete dropdown only — Tab/Enter to accept — since you
//    can't underline text inside a native form control's value.
//  - Closed shadow roots are invisible to any extension by browser design;
//    open shadow roots work because input/keydown events are `composed`
//    and bubble up to the document regardless of shadow boundaries.
//  - Selections (non-collapsed caret) are ignored; detection only runs
//    when the caret is a simple blinking cursor.

(function () {
  if (window.__snipCmdInjected) return;
  window.__snipCmdInjected = true;

  const Trie = window.__SnipCmdTrie;
  const HighlightTracker = window.__SnipCmdHighlightTracker;
  const EditorAdapter = window.__SnipCmdEditorAdapter;

  const trie = new Trie();
  const tracker = new HighlightTracker();

  let dropdownEl = null;
  let dropdownCtx = null; // { mode, el, bsIndex, caret, nodes }
  let dropdownItems = [];
  let dropdownActiveIndex = 0;

  let popupEl = null;
  let popupHideTimer = null;
  let mouseMoveScheduled = false;

  // ---------------------------------------------------------------------
  // Storage / trie sync
  // ---------------------------------------------------------------------
  function loadCommands() {
    chrome.storage.local.get('snipcmd_commands', (data) => {
      trie.buildFromCommands(data.snipcmd_commands || []);
    });
  }
  loadCommands();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.snipcmd_commands) {
      trie.buildFromCommands(changes.snipcmd_commands.newValue || []);
      tracker.clearAll();
      closeDropdown();
    }
  });

  // ---------------------------------------------------------------------
  // Text-position helpers for contenteditable (TreeWalker-based mapping
  // between "flat text offset" and real DOM Range boundaries)
  // ---------------------------------------------------------------------
  function textNodesOf(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    return nodes;
  }

  function getTextBeforeCaret(root) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!range.collapsed) return null;

    const focusNode = range.startContainer;
    const focusOffset = range.startOffset;
    const nodes = textNodesOf(root);

    let text = '';
    let caretIndex = -1;
    for (const node of nodes) {
      if (node === focusNode) {
        text += node.textContent.slice(0, focusOffset);
        caretIndex = text.length;
        break;
      }
      text += node.textContent;
    }
    if (caretIndex === -1) return null;
    return { text, caretIndex, nodes };
  }

  function rangeFromOffsets(nodes, start, end) {
    let pos = 0;
    let startNode, startOff, endNode, endOff;
    for (const node of nodes) {
      const len = node.textContent.length;
      if (startNode === undefined && start <= pos + len) {
        startNode = node;
        startOff = start - pos;
      }
      if (endNode === undefined && end <= pos + len) {
        endNode = node;
        endOff = end - pos;
      }
      if (startNode !== undefined && endNode !== undefined) break;
      pos += len;
    }
    if (startNode === undefined || endNode === undefined) return null;
    const r = document.createRange();
    r.setStart(startNode, startOff);
    r.setEnd(endNode, endOff);
    return r;
  }

  function moveCaretBack(range, count) {
    if (count <= 0) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    for (let i = 0; i < count; i++) sel.modify('move', 'backward', 'character');
  }

  // ---------------------------------------------------------------------
  // Trigger detection
  // ---------------------------------------------------------------------
  function findEditableRoot(el) {
    return el.closest ? el.closest('[contenteditable="true"]') : null;
  }

  function onInput(e) {
    const path = e.composedPath ? e.composedPath() : [e.target];
    const raw = path[0];
    const el = raw.nodeType === Node.TEXT_NODE ? raw.parentElement : raw;
    if (!el) return;

    if (EditorAdapter.isFormField(el)) {
      processTrigger({
        mode: 'field',
        el,
        text: el.value,
        caret: el.selectionStart
      });
      return;
    }

    const root = el.isContentEditable ? findEditableRoot(el) : null;
    if (!root) {
      closeDropdown();
      return;
    }
    tracker.clearForRoot(root); // re-evaluate underline fresh on every keystroke
    const ctx = getTextBeforeCaret(root);
    if (!ctx) {
      closeDropdown();
      return;
    }
    processTrigger({ mode: 'editable', el: root, text: ctx.text, caret: ctx.caretIndex, nodes: ctx.nodes });
  }

  function processTrigger(ctx) {
    const { text, caret } = ctx;
    const windowStart = Math.max(0, caret - 60);
    let bsIndex = -1;
    for (let i = caret - 1; i >= windowStart; i--) {
      const c = text[i];
      if (c === '\\') {
        bsIndex = i;
        break;
      }
      if (/\s/.test(c)) break; // a whitespace boundary kills the search
    }
    if (bsIndex === -1) {
      closeDropdown();
      return;
    }

    const token = text.slice(bsIndex + 1, caret);
    if (!/^[a-zA-Z0-9_]*$/.test(token)) {
      closeDropdown();
      return;
    }

    // Longest-match trie walk (handles \email vs \emailwork automatically:
    // as more characters are typed, a longer complete match naturally
    // replaces a shorter one on the next keystroke's re-evaluation).
    const match = trie.longestMatch(text, bsIndex + 1);
    const isExactFullMatch = match && match.matchedLength === token.length && token.length > 0;

    if (isExactFullMatch && ctx.mode === 'editable') {
      const range = rangeFromOffsets(ctx.nodes, bsIndex, caret);
      if (range) tracker.add(range, match.command, ctx.el);
      closeDropdown();
      return;
    }

    const suggestions = trie.collectByPrefix(token, 8);
    if (suggestions.length > 0) {
      openOrUpdateDropdown(ctx, bsIndex, suggestions);
    } else {
      closeDropdown();
    }
  }

  // ---------------------------------------------------------------------
  // Autocomplete dropdown (Slack "/" style)
  // ---------------------------------------------------------------------
  function ensureDropdownEl() {
    if (!dropdownEl) {
      dropdownEl = document.createElement('div');
      dropdownEl.className = 'snipcmd-dropdown';
      document.body.appendChild(dropdownEl);
    }
    return dropdownEl;
  }

  function openOrUpdateDropdown(ctx, bsIndex, suggestions) {
    dropdownCtx = { ...ctx, bsIndex };
    dropdownItems = suggestions;
    dropdownActiveIndex = 0;
    ensureDropdownEl();
    renderDropdown();
    positionDropdown(ctx, bsIndex);
  }

  function renderDropdown() {
    if (!dropdownEl) return;
    dropdownEl.innerHTML = dropdownItems
      .map(
        (cmd, i) => `
        <div class="snipcmd-item ${i === dropdownActiveIndex ? 'active' : ''}" data-index="${i}">
          <span class="snipcmd-item-trigger">\\${escapeHtml(cmd.trigger)}</span>
          <span class="snipcmd-item-preview">${escapeHtml(truncate(cmd.expansion.replace('{cursor}', ''), 54))}</span>
        </div>`
      )
      .join('');
    dropdownEl.querySelectorAll('.snipcmd-item').forEach((node) => {
      node.addEventListener('mousedown', (e) => {
        e.preventDefault(); // don't steal focus from the editor
        acceptDropdownItem(Number(node.dataset.index));
      });
      node.addEventListener('mouseenter', () => {
        dropdownActiveIndex = Number(node.dataset.index);
        updateActiveDropdownItem(false);
      });
    });
    updateActiveDropdownItem(true);
  }

  function updateActiveDropdownItem(shouldScroll = true) {
    if (!dropdownEl) return;
    const items = dropdownEl.querySelectorAll('.snipcmd-item');
    items.forEach((node, i) => {
      if (i === dropdownActiveIndex) {
        node.classList.add('active');
        if (shouldScroll) {
          node.scrollIntoView({ block: 'nearest' });
        }
      } else {
        node.classList.remove('active');
      }
    });
  }

  function positionDropdown(ctx, bsIndex) {
    if (!dropdownEl) return;
    let rect;
    if (ctx.mode === 'field') {
      rect = ctx.el.getBoundingClientRect();
    } else {
      const r = rangeFromOffsets(ctx.nodes, bsIndex, ctx.caret);
      rect = (r && r.getBoundingClientRect().height > 0)
        ? r.getBoundingClientRect()
        : ctx.el.getBoundingClientRect();
    }

    const dropdownHeight = dropdownEl.offsetHeight;
    const dropdownWidth = dropdownEl.offsetWidth;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;

    const marginY = 6;
    const viewportMargin = 8;

    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;

    let top;
    if (spaceBelow < dropdownHeight + marginY && spaceAbove > spaceBelow) {
      top = rect.top + window.scrollY - dropdownHeight - marginY;
      if (top < window.scrollY + viewportMargin) {
        top = window.scrollY + viewportMargin;
      }
    } else {
      top = rect.bottom + window.scrollY + marginY;
      if (top + dropdownHeight > window.scrollY + viewportHeight - viewportMargin) {
        top = window.scrollY + viewportHeight - dropdownHeight - viewportMargin;
      }
    }

    let left = rect.left + window.scrollX;
    if (left + dropdownWidth > window.scrollX + viewportWidth - viewportMargin) {
      left = window.scrollX + viewportWidth - dropdownWidth - viewportMargin;
    }
    if (left < window.scrollX + viewportMargin) {
      left = window.scrollX + viewportMargin;
    }

    dropdownEl.style.left = left + 'px';
    dropdownEl.style.top = top + 'px';
  }

  function closeDropdown() {
    if (dropdownEl) {
      dropdownEl.remove();
      dropdownEl = null;
    }
    dropdownCtx = null;
    dropdownItems = [];
  }

  function acceptDropdownItem(index) {
    const command = dropdownItems[index];
    if (!command || !dropdownCtx) return;
    const { mode, el, bsIndex, caret } = dropdownCtx;
    const { text: expansionText, cursorOffset } = EditorAdapter.resolveExpansion(command.expansion);

    if (mode === 'field') {
      EditorAdapter.replaceInFormField(el, bsIndex, caret, expansionText);
      const pos = bsIndex + cursorOffset;
      el.setSelectionRange(pos, pos);
      el.focus();
    } else {
      const range = rangeFromOffsets(dropdownCtx.nodes, bsIndex, caret);
      if (range) {
        const finalRange = EditorAdapter.replaceRange(range, expansionText);
        moveCaretBack(finalRange, expansionText.length - cursorOffset);
      }
    }
    closeDropdown();
  }

  // ---------------------------------------------------------------------
  // Hover-to-accept popup (contenteditable only — Grammarly-style)
  // ---------------------------------------------------------------------
  function acceptHoverMatch(hit) {
    const { command, range } = hit;
    const { text: expansionText, cursorOffset } = EditorAdapter.resolveExpansion(command.expansion);
    const finalRange = EditorAdapter.replaceRange(range.cloneRange(), expansionText);
    moveCaretBack(finalRange, expansionText.length - cursorOffset);
    tracker.remove(hit.id);
    hidePopup();
  }

  function showPopup(hit) {
    if (!popupEl) {
      popupEl = document.createElement('div');
      popupEl.className = 'snipcmd-popup';
      document.body.appendChild(popupEl);
      popupEl.addEventListener('mouseenter', () => clearTimeout(popupHideTimer));
      popupEl.addEventListener('mouseleave', scheduleHidePopup);
    }
    clearTimeout(popupHideTimer);

    const preview = truncate(hit.command.expansion.replace('{cursor}', '\u2502'), 220);
    popupEl.innerHTML = `
      <div class="snipcmd-popup-trigger">\\${escapeHtml(hit.command.trigger)}</div>
      <div class="snipcmd-popup-preview">${escapeHtml(preview)}</div>
      <button type="button" class="snipcmd-popup-accept">Accept \u2192</button>
    `;
    popupEl.querySelector('.snipcmd-popup-accept').onmousedown = (e) => {
      e.preventDefault();
      acceptHoverMatch(hit);
    };

    const rect = hit.range.getBoundingClientRect();
    popupEl.style.left = Math.max(8, rect.left + window.scrollX) + 'px';
    popupEl.style.top = rect.bottom + window.scrollY + 8 + 'px';
    popupEl.style.display = 'block';
  }

  function scheduleHidePopup() {
    popupHideTimer = setTimeout(hidePopup, 250);
  }

  function hidePopup() {
    if (popupEl) popupEl.style.display = 'none';
  }

  function onMouseMove(e) {
    if (mouseMoveScheduled) return;
    mouseMoveScheduled = true;
    requestAnimationFrame(() => {
      mouseMoveScheduled = false;
      const hit = tracker.findAtPoint(e.clientX, e.clientY);
      if (hit) {
        showPopup(hit);
      } else if (popupEl && popupEl.style.display === 'block') {
        const overPopup = popupEl.contains(document.elementFromPoint(e.clientX, e.clientY));
        if (!overPopup) scheduleHidePopup();
      }
    });
  }

  // ---------------------------------------------------------------------
  // Keyboard handling — MUST intercept Tab/Enter before the host page
  // (e.g. ChatGPT/Claude/Gemini use Enter to send the message)
  // ---------------------------------------------------------------------
  function onKeyDown(e) {
    if (!dropdownEl || dropdownItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      dropdownActiveIndex = (dropdownActiveIndex + 1) % dropdownItems.length;
      updateActiveDropdownItem(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      dropdownActiveIndex = (dropdownActiveIndex - 1 + dropdownItems.length) % dropdownItems.length;
      updateActiveDropdownItem(true);
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      acceptDropdownItem(dropdownActiveIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      closeDropdown();
    }
  }

  function onMouseDownOutside(e) {
    if (dropdownEl && !dropdownEl.contains(e.target)) closeDropdown();
  }

  function onScrollOrResize(e) {
    if (e && e.target && dropdownEl && (e.target === dropdownEl || dropdownEl.contains(e.target))) {
      return;
    }
    closeDropdown();
    hidePopup();
  }

  // ---------------------------------------------------------------------
  // Small utils
  // ---------------------------------------------------------------------
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function truncate(s, n) {
    return s.length > n ? s.slice(0, n) + '\u2026' : s;
  }

  // ---------------------------------------------------------------------
  // Wire up (capture:true + composed events means this reaches into open
  // shadow roots automatically, no per-root observers needed)
  // ---------------------------------------------------------------------
  document.addEventListener('input', onInput, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('mousedown', onMouseDownOutside, true);
  document.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize);
})();
