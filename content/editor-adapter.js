// content/editor-adapter.js
//
// The core problem: ChatGPT, Claude.ai and Gemini all use rich editors
// (ProseMirror or similar) that keep their OWN internal document model.
// If we just mutate the DOM text node directly, the DOM and the editor's
// internal model go out of sync — and the next time the editor re-renders
// (which can happen on any keystroke), it repaints from ITS model and our
// change silently disappears.
//
// The fix used here: never touch the DOM directly. Instead, select the
// exact range that needs replacing and dispatch the same events a real
// keystroke would produce, in the same order a browser would produce
// them, so the editor's own input handling pipeline does the work:
//
//   1. Try document.execCommand('insertText', ...) first. Despite being
//      "deprecated" in spec text, Chrome still implements it and it goes
//      through the real editing commands pipeline — this is what most
//      production text-expander extensions rely on because it correctly
//      triggers React/ProseMirror controlled-input updates and, as a
//      bonus, registers as a SINGLE undo step (see note below).
//   2. If execCommand fails (returns false / throws, e.g. on some
//      locked-down editors), fall back to manually dispatching
//      beforeinput -> DOM mutation -> input, which covers plain
//      contenteditable and most other cases.
//
// Undo behavior: because we do the whole replacement as one execCommand
// call (or one InputEvent pair in the fallback), a single Ctrl+Z reverts
// the entire expansion back to "\command" in one step, rather than
// unwinding it character by character. This matches what a user expects
// from a text-expander.

(function (global) {
  function isFormField(el) {
    return el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT');
  }

  // --- contenteditable / rich editor path -----------------------------
  function replaceRange(range, replacementText) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    let handled = false;
    try {
      handled = document.execCommand('insertText', false, replacementText);
    } catch (e) {
      handled = false;
    }

    if (!handled) {
      // Manual fallback: reconstruct the same event sequence.
      const target =
        range.startContainer.nodeType === Node.TEXT_NODE
          ? range.startContainer.parentElement
          : range.startContainer;

      target.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertText',
          data: replacementText,
          bubbles: true,
          cancelable: true,
          composed: true
        })
      );

      range.deleteContents();
      const textNode = document.createTextNode(replacementText);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);

      target.dispatchEvent(
        new InputEvent('input', {
          inputType: 'insertText',
          data: replacementText,
          bubbles: true,
          cancelable: false,
          composed: true
        })
      );
    }

    return sel.getRangeAt(0).cloneRange();
  }

  // --- plain <input> / <textarea> path ---------------------------------
  // React (and other frameworks) wrap the native value setter, so a plain
  // `el.value = x` gets silently overwritten on the next render because
  // React's tracked value never learns about the change. Grabbing the
  // native setter directly and dispatching a real 'input' event afterward
  // is the standard workaround.
  function replaceInFormField(el, startIndex, endIndex, replacementText) {
    const proto =
      el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;

    const before = el.value.slice(0, startIndex);
    const after = el.value.slice(endIndex);
    const newValue = before + replacementText + after;

    nativeSetter.call(el, newValue);

    const cursorPos = startIndex + replacementText.length;
    el.setSelectionRange(cursorPos, cursorPos);

    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Resolves {cursor} placeholder: returns the visible text plus the
  // relative index where the caret should land after insertion.
  function resolveExpansion(raw) {
    const marker = '{cursor}';
    const idx = raw.indexOf(marker);
    if (idx === -1) return { text: raw, cursorOffset: raw.length };
    return {
      text: raw.slice(0, idx) + raw.slice(idx + marker.length),
      cursorOffset: idx
    };
  }

  global.__SnipCmdEditorAdapter = {
    isFormField,
    replaceRange,
    replaceInFormField,
    resolveExpansion
  };
})(window);
