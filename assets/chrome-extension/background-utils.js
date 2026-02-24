const RELAY_TOKEN_CONTEXT = 'openclaw-extension-relay-v1'
const RELAY_AUTH_HEADER = 'x-openclaw-relay-token'
const textEncoder = new TextEncoder()

function toHex(buffer) {
  const bytes = new Uint8Array(buffer)
  let out = ''
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0')
  }
  return out
}

function normalizeGatewayToken(gatewayToken) {
  const token = String(gatewayToken || '').trim()
  if (!token) {
    throw new Error('Missing gatewayToken in extension settings (chrome.storage.local.gatewayToken)')
  }
  return token
}

function normalizeRelayPort(port) {
  const parsed = Number.parseInt(String(port || ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid relay port: ${String(port)}`)
  }
  return parsed
}

export async function deriveRelayAuthToken(port, gatewayToken) {
  const token = normalizeGatewayToken(gatewayToken)
  const relayPort = normalizeRelayPort(port)
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto API unavailable for relay token derivation')
  }

  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(token),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const msg = textEncoder.encode(`${RELAY_TOKEN_CONTEXT}:${relayPort}`)
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, msg)
  return toHex(sig)
}

export async function buildRelayAuthHeaders(port, gatewayToken) {
  const relayToken = await deriveRelayAuthToken(port, gatewayToken)
  return { [RELAY_AUTH_HEADER]: relayToken }
}

export async function buildRelayWsUrl(port, gatewayToken) {
  const relayPort = normalizeRelayPort(port)
  const relayToken = await deriveRelayAuthToken(relayPort, gatewayToken)
  return `ws://127.0.0.1:${relayPort}/extension?token=${encodeURIComponent(relayToken)}`
}

export function reconnectDelayMs(
  attempt,
  opts = { baseMs: 1000, maxMs: 30000, jitterMs: 1000, random: Math.random },
) {
  const baseMs = Number.isFinite(opts.baseMs) ? opts.baseMs : 1000
  const maxMs = Number.isFinite(opts.maxMs) ? opts.maxMs : 30000
  const jitterMs = Number.isFinite(opts.jitterMs) ? opts.jitterMs : 1000
  const random = typeof opts.random === 'function' ? opts.random : Math.random
  const safeAttempt = Math.max(0, Number.isFinite(attempt) ? attempt : 0)
  const backoff = Math.min(baseMs * 2 ** safeAttempt, maxMs)
  return backoff + Math.max(0, jitterMs) * random()
}

export function isRetryableReconnectError(err) {
  const message = err instanceof Error ? err.message : String(err || '')
  if (message.includes('Missing gatewayToken')) {
    return false
  }
  return true
}
