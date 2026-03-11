export type PlebqrFeeOption = "priority" | "standard"

export interface PlebqrCreateOrderRequest {
  qr: string
  fiatAmountCents: number
  refundLightningAddress: string
  exchangePriority: PlebqrFeeOption
}

export interface PlebqrOrder {
  id: string
  key?: string
  bolt11?: string
  totalAmountSats?: number
  fiatAmountCents?: number
  status?: PlebqrOrderStatus
  hasExpired?: boolean
  createdAt?: string
  expiresAt?: number | string
  // Additional fields from API
  fiatTotalAmountCents?: number
  fiatExchangeFeeCents?: number
  fiatServiceFeeCents?: number
  fiatCurrency?: string
  qr?: string
  // Broadcast/exchanger tracking (from getOrder)
  successfulBroadcastCount?: number
  // Receipt data (after FIAT_PAID)
  // After FIAT_PAID, user should call confirmOrder() to indicate payment received
  // or disputeOrder() if there's an issue. After confirmation, status becomes APPROVED -> COMPLETED.
  receiptImageBase64?: string
  receiptUrl?: string
  choosingReceiptAt?: number // Timestamp when exchanger started choosing receipt
}

export type PlebqrOrderStatus =
  | "UNPAID" // Initial state (from getOrder)
  | "UNCLAIMED" // Order broadcast to exchangers, awaiting taker
  | "CLAIMED" // Exchanger claimed and processing
  | "FIAT_PAID" // Fiat payment completed, awaiting user confirmation
  | "APPROVED" // User confirmed receipt of fiat payment
  | "DISPUTING" // User disputed the payment
  | "COMPLETED" // Final success state (after APPROVED)
  | "EXPIRED" // Invoice expired unpaid
  | "CANCELLED" // Order cancelled
  // Legacy statuses (may still be returned by API):
  | "CREATED" // Order created
  | "PENDING" // Payment initiated
  | "PAID" // Lightning payment received

export const PLEBQR_FINAL_STATUSES: PlebqrOrderStatus[] = [
  "FIAT_PAID",
  "COMPLETED",
  "EXPIRED",
  "CANCELLED",
]
export const PLEBQR_SUCCESS_STATUS: PlebqrOrderStatus = "FIAT_PAID"

export interface PlebqrExchangerRate {
  percent: number
  fiat: number
}

export interface PlebqrRates {
  btcRate: number
  serviceRate: PlebqrExchangerRate
  exchangerRates: {
    priority: PlebqrExchangerRate
    standard: PlebqrExchangerRate
  }
}

export interface PlebqrMarketRates {
  btcUsd: number
  usdThb: number
  btcThb: number
  timestamp: number
  cached: boolean
}

export interface PlebqrHealth {
  status: "ok" | "error"
  newOrdersEnabled: boolean
  version: string
  timestamp?: string
}

export interface PlebqrClientConfig {
  baseUrl?: string
  pollingIntervalMs?: number
  pollingTimeoutMs?: number
  defaultFeeOption?: PlebqrFeeOption
}

// Detection result types
export interface ThaiPromptPayDetected {
  isThaiPromptPay: true
  promptPayId: string
  amount?: number
}

export interface ThaiPromptPayNotDetected {
  isThaiPromptPay: false
}

export type ThaiPromptPayResult = ThaiPromptPayDetected | ThaiPromptPayNotDetected

// Thai PromptPay AID
const THAI_PROMPTPAY_AID = "A000000677"

/**
 * Detects Thai PromptPay QR codes by checking for A000000677 AID.
 * Parses EMVCo TLV format to extract PromptPay ID and optional amount.
 */
// eslint-disable-next-line func-style
export function detectThaiPromptPayQR(input: string): ThaiPromptPayResult {
  // Quick check: must contain Thai PromptPay AID (case-insensitive)
  if (
    !input.includes(THAI_PROMPTPAY_AID) &&
    !input.toLowerCase().includes(THAI_PROMPTPAY_AID.toLowerCase())
  ) {
    return { isThaiPromptPay: false }
  }

  // EMVCo TLV: 2-digit tag + 2-digit length + value
  // Tag 29 contains PromptPay data with sub-tags
  const tag29Match = input.match(/29(\d{2})([A-Za-z0-9]+)/i)
  if (!tag29Match) {
    return { isThaiPromptPay: false }
  }

  const tag29Content = tag29Match[2]

  // Within tag 29, parse TLV sub-tags
  // Sub-tag 00 = AID, Sub-tag 01 = PromptPay ID
  let pos = 0
  let promptPayId = ""

  while (pos < tag29Content.length - 4) {
    const subTag = tag29Content.substring(pos, pos + 2)
    const lenStr = tag29Content.substring(pos + 2, pos + 4)
    const len = parseInt(lenStr, 10)

    if (pos + 4 + len > tag29Content.length) {
      break
    }

    const value = tag29Content.substring(pos + 4, pos + 4 + len)

    if (subTag === "01") {
      promptPayId = value
      break
    }

    pos += 4 + len
  }

  // Tag 54 contains transaction amount (optional)
  // EMVCo TLV: tag (54) + length (2 digits) + value (length digits)
  const tag54Match = input.match(/54(\d{2})(\d+)/)
  let amount: number | undefined
  if (tag54Match) {
    const length = parseInt(tag54Match[1], 10)
    const valueStr = tag54Match[2].substring(0, length) // Only take 'length' digits
    amount = parseFloat(valueStr) / 100
  }
  if (!promptPayId) {
    return { isThaiPromptPay: false }
  }

  return {
    isThaiPromptPay: true,
    promptPayId,
    ...(amount !== undefined && { amount }),
  }
}

// Default configuration
const DEFAULT_BASE_URL = "https://plebqr.com"
const DEFAULT_POLLING_INTERVAL_MS = 3000
const DEFAULT_POLLING_TIMEOUT_MS = 600_000 // 10 minutes
const DEFAULT_FEE_OPTION: PlebqrFeeOption = "priority"
const API_VERSION = "5"

/**
 * PLEBQR WORKFLOW (Simplified for Wallet Integration)
 *
 * Unlike traditional Lightning where success = invoice paid,
 * plebqr is a bridge: Lightning ↔ Thai Baht (PromptPay).
 *
 * ⚠️ KNOWN LIMITATION:
 *   Only works when QR includes amount (tag 54 present).
 *   Most PromptPay QRs DO include amounts for merchant payments.
 *   QRs without amount require fiat-denominated UI ("Enter THB"),
 *   which Blink wallet doesn't support. Returns valid=false if amount missing.
 *
 * Flow:
 *   1. User scans Thai PromptPay QR (with amount)
 *   2. parsePaymentDestination() returns { valid: true, fiatAmount }
 *   3. Wallet calls createOrder() → receives bolt11 invoice
 *   4. User pays Lightning invoice
 *   5. Wallet polls until FIAT_PAID
 *   6. Done!
 *
 * Comparison:
 *   Standard Lightning:  pay invoice → done
 *   plebqr:             pay invoice → wait for fiat → done
 *
 * The confirmOrder()/disputeOrder() methods exist for users who want
 * to explicitly confirm fiat receipt, but wallets can treat FIAT_PAID
 * as success. This matches MoneyBadger's "3-line solution".
 *
 * Fee options:
 *   - "standard": Lower fee, may take longer for exchanger to claim
 *   - "priority": Higher fee, faster exchanger response (default)
 */

export interface PollOrderOptions {
  orderId: string
  orderKey: string
  onStatusChange?: (status: PlebqrOrderStatus) => void
}

export interface PlebqrClient {
  createOrder: (params: {
    qr: string
    fiatAmountCents: number
    refundLightningAddress: string
    exchangePriority?: PlebqrFeeOption
  }) => Promise<PlebqrOrder>
  getOrder: (orderId: string, orderKey: string) => Promise<PlebqrOrder>
  pollOrder: (options: PollOrderOptions) => Promise<PlebqrOrder>
  fetchRates: () => Promise<PlebqrRates>
  fetchMarketRates: () => Promise<PlebqrMarketRates>
  fetchHealth: () => Promise<PlebqrHealth>
  /** Confirm that fiat payment was received. Call after FIAT_PAID status. */
  confirmOrder: (orderId: string, orderKey: string) => Promise<void>
  /** Dispute the order if fiat payment was NOT received. Call after FIAT_PAID status. */
  disputeOrder: (orderId: string, orderKey: string) => Promise<void>
}

// eslint-disable-next-line func-style
export function createPlebqrClient(config?: PlebqrClientConfig): PlebqrClient {
  const baseUrl = config?.baseUrl ?? DEFAULT_BASE_URL
  const pollingInterval = config?.pollingIntervalMs ?? DEFAULT_POLLING_INTERVAL_MS
  const pollingTimeout = config?.pollingTimeoutMs ?? DEFAULT_POLLING_TIMEOUT_MS
  const defaultFee = config?.defaultFeeOption ?? DEFAULT_FEE_OPTION

  // eslint-disable-next-line func-style
  async function createOrder(params: {
    qr: string
    fiatAmountCents: number
    refundLightningAddress: string
    exchangePriority?: PlebqrFeeOption
  }): Promise<PlebqrOrder> {
    const response = await fetch(`${baseUrl}/api/v1/orders?version=${API_VERSION}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        qr: params.qr,
        fiatAmountCents: params.fiatAmountCents,
        refundLightningAddress: params.refundLightningAddress,
        exchangePriority: params.exchangePriority ?? defaultFee,
      }),
    })
    if (!response.ok) {
      throw new Error(
        `plebqr createOrder failed: ${response.status} ${response.statusText}`,
      )
    }
    return response.json() as Promise<PlebqrOrder>
  }

  // eslint-disable-next-line func-style
  async function getOrder(orderId: string, orderKey: string): Promise<PlebqrOrder> {
    const response = await fetch(
      `${baseUrl}/api/v1/orders/${orderId}?key=${encodeURIComponent(orderKey)}&version=${API_VERSION}`,
    )
    if (!response.ok) {
      throw new Error(`plebqr getOrder failed: ${response.status} ${response.statusText}`)
    }
    return response.json() as Promise<PlebqrOrder>
  }

  // eslint-disable-next-line func-style
  async function pollOrder(options: PollOrderOptions): Promise<PlebqrOrder> {
    const startTime = Date.now()
    let lastStatus = ""

    while (true) {
      if (Date.now() - startTime >= pollingTimeout) {
        throw new Error(`plebqr pollOrder timed out after ${pollingTimeout}ms`)
      }

      // eslint-disable-next-line no-await-in-loop
      const order = await getOrder(options.orderId, options.orderKey)

      // Skip if status is not available (shouldn't happen with getOrder)
      if (!order.status) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, pollingInterval))
        // eslint-disable-next-line no-continue
        continue
      }

      if (lastStatus !== order.status) {
        lastStatus = order.status
        options.onStatusChange?.(order.status)
      }

      // Check if order reached a final status OR has expired flag set
      // (API may set hasExpired=true before status transitions to EXPIRED)
      if (PLEBQR_FINAL_STATUSES.includes(order.status) || order.hasExpired === true) {
        // If hasExpired is true but status isn't EXPIRED, update status for consistency
        if (order.hasExpired === true && order.status !== "EXPIRED") {
          order.status = "EXPIRED"
        }
        return order
      }

      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, pollingInterval))
    }
  }

  // eslint-disable-next-line func-style
  async function fetchRates(): Promise<PlebqrRates> {
    const response = await fetch(`${baseUrl}/api/v1/rates`)
    if (!response.ok) {
      throw new Error(
        `plebqr fetchRates failed: ${response.status} ${response.statusText}`,
      )
    }
    return response.json() as Promise<PlebqrRates>
  }

  // eslint-disable-next-line func-style
  async function fetchMarketRates(): Promise<PlebqrMarketRates> {
    const response = await fetch(`${baseUrl}/api/v1/market-rates`)
    if (!response.ok) {
      throw new Error(
        `plebqr fetchMarketRates failed: ${response.status} ${response.statusText}`,
      )
    }
    return response.json() as Promise<PlebqrMarketRates>
  }

  // eslint-disable-next-line func-style
  async function fetchHealth(): Promise<PlebqrHealth> {
    const response = await fetch(`${baseUrl}/api/v1/health?version=${API_VERSION}`)
    if (!response.ok) {
      throw new Error(
        `plebqr fetchHealth failed: ${response.status} ${response.statusText}`,
      )
    }
    return response.json() as Promise<PlebqrHealth>
  }

  /**
   * Confirm that fiat payment was received.
   * After confirmation, order status transitions: FIAT_PAID -> APPROVED -> COMPLETED
   */
  // eslint-disable-next-line func-style
  async function confirmOrder(orderId: string, orderKey: string): Promise<void> {
    const response = await fetch(
      `${baseUrl}/api/v1/orders/${orderId}?version=${API_VERSION}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: orderKey, status: "APPROVED" }),
      },
    )
    if (!response.ok) {
      throw new Error(
        `plebqr confirmOrder failed: ${response.status} ${response.statusText}`,
      )
    }
  }

  /**
   * Dispute the order if fiat payment was NOT received.
   * After dispute, order status becomes DISPUTING.
   */
  // eslint-disable-next-line func-style
  async function disputeOrder(orderId: string, orderKey: string): Promise<void> {
    const response = await fetch(
      `${baseUrl}/api/v1/orders/${orderId}?version=${API_VERSION}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: orderKey, status: "DISPUTING" }),
      },
    )
    if (!response.ok) {
      throw new Error(
        `plebqr disputeOrder failed: ${response.status} ${response.statusText}`,
      )
    }
  }

  return {
    createOrder,
    getOrder,
    pollOrder,
    fetchRates,
    fetchMarketRates,
    fetchHealth,
    confirmOrder,
    disputeOrder,
  }
}
