// background.js
// Only job: make the toolbar icon open the side panel, and seed default storage.

chrome.runtime.onInstalled.addListener(async (details) => {
  // Clicking the extension icon opens the side panel directly.
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (e) {
    console.warn('SlashSnip: sidePanel behavior not available', e);
  }

  if (details.reason === 'install') {
    const existing = await chrome.storage.local.get('snipcmd_commands');
    if (!existing.snipcmd_commands) {
      await chrome.storage.local.set({
        snipcmd_commands: [
          {
            id: 'seed-1',
            trigger: 'sig',
            expansion: 'Best,\n{cursor}',
            category: 'General',
            createdAt: Date.now()
          },
          {
            id: 'seed-2',
            trigger: 'debug',
            expansion:
              'Explain this error like I am debugging it step by step. Include: 1) likely root cause 2) how to confirm it 3) the fix. {cursor}',
            category: 'Dev',
            createdAt: Date.now()
          }
        ]
      });
    }
  }
});
