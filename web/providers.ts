export const confirmations = 32
// Limit a cold scan to roughly ten minutes of recent blocks.
export const maxGap = 5600
export const interval = 12000
export const endpoints = [
  'https://robinhood.rpc.pinax.network',
  'https://rpc.mainnet.chain.robinhood.com',
] as const
