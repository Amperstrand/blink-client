# Galoy Client

JavaScript client library for the Blink stack. This is used in front-end applications like the web and mobile wallets.

## Installation

Install the package with:

```bash
yarn add @blinkbitcoin/blink-client
```

## Usage

### parsePaymentDestination

```js
import { parsePaymentDestination } from "@blinkbitcoin/blink-client"

const { valid, paymentType, amount } = parsePaymentDestination({
  destination: "username or invoice or bitcoin address",
  network: "mainnet", // or signet or regtest
})
```

### Experimental Features

#### Thai PromptPay QR Support (plebqr)

> ⚠️ **Experimental**: This feature is disabled by default and may change in future versions.

Thai PromptPay QR code support allows Blink users to pay Thai merchants who display PromptPay QR codes. The plebqr service acts as a bridge between Lightning and Thailand's PromptPay payment network.

**Known Limitation:** Only works when the QR includes an amount (tag 54). QRs without amount return `valid: false, missingAmount: true` because Blink wallet doesn't support fiat-denominated input ("Enter amount in THB").

**Enable the feature:**

```js
const result = parsePaymentDestination({
  destination: "00020101021129370016A00000067701011101130066637588067...",
  network: "mainnet",
  lnAddressDomains: [],
  enablePlebqr: true, // Enable experimental Thai QR detection
})

if (result.paymentType === "plebqr") {
  if (result.valid) {
    console.log("Thai PromptPay QR detected")
    console.log("PromptPay ID:", result.promptPayId)
    console.log("Amount (THB):", result.fiatAmount)
  } else if (result.missingAmount) {
    console.log("QR lacks amount - not supported")
  }
}
```

**API Client for order creation:**

```js
import { createPlebqrClient } from "@blinkbitcoin/blink-client"

const client = createPlebqrClient({
  defaultFeeOption: "priority", // or "standard"
})

// Create order
const order = await client.createOrder({
  qr: thaiQRString,
  fiatAmountCents: 100, // 1 THB
  refundLightningAddress: "user@blink.sv",
  exchangePriority: "priority",
})

// Poll for status changes
const finalOrder = await client.pollOrder({
  orderId: order.id,
  orderKey: order.key,
  onStatusChange: (status) => console.log("Status:", status),
})

// Confirm payment received (optional)
await client.confirmOrder(order.id, order.key)
```

## Test

Test with Jest framework:

```bash
pnpm test
```

## Build

Build production (distribution) files in **dist** folder:

```bash
pnpm build
```

## Local development

<details>
<summary>using pnpm</summary>

Run:

```bash
pnpm link --global
```

and in your test project run:

```bash
pnpm link --global @blinkbitcoin/blink-client
```

If you want to remove the link, run:

```bash
# in your test project
pnpm unlink @blinkbitcoin/blink-client

# in blinkbitcoin/client folder
pnpm unlink --global
```

</details>

<details>
<summary>using yarn</summary>

Run:

```bash
yarn link
```

and in your test project run:

```bash
yarn link @galoymoney/client
```

If you want to remove the symlink, run:

```bash
# in your test project
yarn unlink @galoymoney/client

# in galoymoney/client folder
yarn unlink
```

</details>

<details>
<summary>using yalc</summary>

Run:

```bash
# in galoymoney/client folder
yalc publish
```

in your test project run:

```bash
yalc add @galoymoney/client
```

If you want to remove the symlink, run:

```bash
# in your test project
yalc remove @galoymoney/client
```

to update changes, you have to run <code>yalc publish</code> before run:

```bash
# in your test project
yalc update
```

</details>
