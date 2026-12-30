// Beeper Desktop: the local API, its sign-in, the keychain entry, the
// capture that turns its chats into saved messages, and opening or restarting
// the app when the sync finds it closed or stuck.

export {
  BEEPER_BASE_URL,
  BEEPER_NOT_RUNNING,
  BEEPER_UNRESPONSIVE,
  BeeperClient,
  BeeperError,
  beeperInfo,
} from './client.ts'
export {
  BEEPER_OPENED,
  BEEPER_RESTARTED,
  openClosedBeeper,
  restartStuckBeeper,
  syncRestartingBeeper,
} from './restart.ts'
export type { BeeperAppHost, BeeperOpen, BeeperRestart } from './restart.ts'
export type {
  BeeperAccount,
  BeeperAttachment,
  BeeperChat,
  BeeperClientOptions,
  BeeperFailure,
  BeeperInfo,
  BeeperMessage,
  BeeperPage,
  BeeperUser,
  ChatSearch,
} from './client.ts'
export {
  BEEPER_SCOPES,
  buildBeeperAuthUrl,
  exchangeBeeperCode,
  grantExpired,
  grantExpiry,
  registerBeeperClient,
  startBeeperSignIn,
} from './oauth.ts'
export type { BeeperGrant, BeeperSignIn } from './oauth.ts'
export {
  BEEPER_GRANT_ENTRY,
  BEEPER_SECRETS_CATEGORY,
  deleteBeeperGrant,
  loadBeeperGrant,
  saveBeeperGrant,
} from './secrets.ts'
export { beeperText, decodeEntities } from './text.ts'
export {
  AccountRuleSchema,
  beeperCapture,
  BeeperSyncStateSchema,
  chatLabel,
  HeldChatSchema,
  isSlackAccount,
  judgeChat,
  loadBeeperSyncState,
  markKnown,
  networkOf,
  reconcileAccountRules,
  saveBeeperSyncState,
  syncBeeper,
  unknownSender,
  updateAccountRule,
  updateBeeperSyncState,
} from './capture.ts'
export type {
  AccountRule,
  BeeperSource,
  BeeperSyncOptions,
  BeeperSyncResult,
  BeeperSyncState,
  ChatVerdict,
  HeldChat,
  LastRun,
  SenderNames,
} from './capture.ts'
export { beeperNotice } from './notice.ts'
export type { BeeperNotice } from './notice.ts'
export { previewBeeper } from './preview.ts'
export { notebookSenderNames } from './senders.ts'
export { createFirstContactPitchScreen, holdsFirstContactPitches } from './firstContactPitch.ts'
export type { BeeperPreview, BeeperPreviewSource, PreviewPile, PreviewRow } from './preview.ts'
