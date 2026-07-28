export const IPC = {
  snapshotGet: 'snapshot:get',
  snapshotUpdated: 'snapshot:updated',
  quotaRefresh: 'quota:refresh',
  settingsUpdate: 'settings:update',
  settingsOpenRequested: 'settings:open-requested',
  connectionSave: 'connection:save',
  scanStart: 'scan:start',
  scanCancel: 'scan:cancel',
  windowSetMode: 'window:set-mode',
  windowMove: 'window:move',
  windowFinishDrag: 'window:finish-drag',
  windowToggleAlwaysOnTop: 'window:toggle-always-on-top',
  deepScanAcknowledge: 'scan:acknowledge',
  diagnosticExport: 'diagnostic:export',
  tiboRefresh: 'tibo:refresh',
  externalOpen: 'external:open',
  appQuit: 'app:quit'
} as const
