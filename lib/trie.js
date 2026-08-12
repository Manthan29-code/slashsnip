// lib/trie.js
// A simple prefix trie used for two things:
//   1. Autocomplete: given a partial trigger like "em", list all commands
//      that start with it.
//   2. Longest-match resolution: given "\email" typed and both "email" and
//      "emailwork" exist as saved triggers, we must NOT resolve to "email"
//      just because it matched first — we keep walking the trie as far as
//      the typed characters allow, and only accept the deepest node marked
//      isEnd. That's what makes "longest match wins" fall out naturally
//      instead of needing special-case string comparisons.

(function (global) {
  class SnipTrie {
    constructor() {
      this.root = { children: null, isEnd: false, value: null };
    }

    clear() {
      this.root = { children: null, isEnd: false, value: null };
    }

    insert(trigger, value) {
      if (!trigger) return;
      let node = this.root;
      for (const ch of trigger) {
        if (!node.children) node.children = Object.create(null);
        if (!node.children[ch]) {
          node.children[ch] = { children: null, isEnd: false, value: null };
        }
        node = node.children[ch];
      }
      node.isEnd = true;
      node.value = value;
    }

    buildFromCommands(commands) {
      this.clear();
      for (const cmd of commands) {
        if (cmd && cmd.trigger) this.insert(cmd.trigger, cmd);
      }
    }

    // Walk the trie starting at text[startIndex]. Returns the LONGEST
    // complete match found along the way, or null if none.
    // { command, matchedLength } where matchedLength is chars consumed
    // after startIndex.
    longestMatch(text, startIndex) {
      let node = this.root;
      let best = null;
      let i = startIndex;
      while (i < text.length) {
        const ch = text[i];
        if (!node.children || !node.children[ch]) break;
        node = node.children[ch];
        i++;
        if (node.isEnd) {
          best = { command: node.value, matchedLength: i - startIndex };
        }
      }
      return best;
    }

    // Returns all commands whose trigger starts with `prefix` (for the
    // autocomplete dropdown). Simple DFS collection, fine for the scale
    // of a personal snippet list (tens to low hundreds of entries).
    collectByPrefix(prefix, limit = 20) {
      let node = this.root;
      for (const ch of prefix) {
        if (!node.children || !node.children[ch]) return [];
        node = node.children[ch];
      }
      const out = [];
      const stack = [node];
      while (stack.length && out.length < limit) {
        const n = stack.pop();
        if (n.isEnd) out.push(n.value);
        if (n.children) {
          for (const key in n.children) stack.push(n.children[key]);
        }
      }
      return out.sort((a, b) => a.trigger.localeCompare(b.trigger));
    }
  }

  global.__SnipCmdTrie = SnipTrie;
})(window);
