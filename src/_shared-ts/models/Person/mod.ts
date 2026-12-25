export { default, default as PersonDocument } from './document/mod.ts'
export { default as Person } from './model/mod.ts'
export {
  foldedName,
  formalFirstNameWarning,
  isLegalName,
  joinPersonNames,
  promotePreferredName,
  reorderPreferredName,
  splitPersonNames,
  type FormalFirstNameWarning,
  type PersonNames,
} from './names.ts'
