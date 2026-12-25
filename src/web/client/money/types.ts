import type {
  AgentMoneyGrant,
  BillingProfile,
  EffectiveAuthority,
  PrivateDeliveryAddress,
  PurchaseOrder,
  PurchasingProfile,
  WalletRecord,
} from '#lib/money/types.ts'

export interface WorkspaceProfile extends PurchasingProfile {
  spentMinor: number
  heldMinor: number
  remainingMinor: number | null
  agentCount: number
}

export interface WorkspaceAgent {
  key: string
  name: string
  role: string
  agentStatus: string
  grant: AgentMoneyGrant
  authority: EffectiveAuthority
  spentMinor: number
  heldMinor: number
}

export interface MoneyWorkspace {
  asOf: string
  globalPaused: boolean
  globalPausedAt?: string
  needsCount: number
  hasPrivacyWallet: boolean
  privacyConnected: boolean
  orders: PurchaseOrder[]
  profiles: WorkspaceProfile[]
  wallets: WalletRecord[]
  billingProfiles: BillingProfile[]
  deliveryAddresses: PrivateDeliveryAddress[]
  agents: WorkspaceAgent[]
}
