export async function lockedUpdate(scope: string, update: () => Promise<number>) {
  let ran = false
  try {
    const locks = navigator.locks
    if (locks)
      return await locks.request(scope, { signal: AbortSignal.timeout(8000) }, () => {
        ran = true
        return update()
      })
  } catch (error) {
    if (ran) throw error
    // A blocked Web Locks API must not block reading public data.
  }
  return update()
}
