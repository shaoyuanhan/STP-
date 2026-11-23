/**
 * 相邻上报点之间的道路匹配：逐段调用高德 Web 服务驾车规划，结果缓存在 localStorage。
 * 上线后应改为后端增量计算并入库，前端直接读折线；这里是后端就绪前的前端实现。
 * 使用与预计剩余里程相同的 VITE_AMAP_KEY（restapi），不走 JS 插件 AMap.Driving。
 */
import { fetchDrivingPath } from '@/lib/amapRoute'
import { acceptRoute, segmentKey, type LngLat, type RoutedPath } from '@/lib/track-display'

export type RouteFn = (a: LngLat, b: LngLat) => Promise<RoutedPath | null>

const CACHE_KEY = 'stp:track-route:v3'
const CACHE_MAX = 3000
const CONCURRENCY = 1

let cache: Record<string, RoutedPath | null> | null = null

function readCache(): Record<string, RoutedPath | null> {
  if (cache) return cache
  try {
    cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}')
  } catch {
    cache = {}
  }
  return cache!
}

function writeCache() {
  if (!cache) return
  const keys = Object.keys(cache)
  if (keys.length > CACHE_MAX) keys.slice(0, keys.length - CACHE_MAX).forEach((k) => delete cache![k])
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
  } catch {
    // 超出配额时只用内存缓存
  }
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export const amapDriving: RouteFn = async (a, b) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(500 * attempt)
    const result = await fetchDrivingPath(a, b)
    if (result && result.path.length >= 2) return { coords: result.path, distance: result.km * 1000 }
  }
  return null
}

/**
 * 规划所有相邻点对；失败（含接口不可用）的段记为 null，由调用方退回直线。
 * 返回 unavailable=true 表示规划服务整体不可用。
 */
export async function routePairs(
  pairs: Array<[LngLat, LngLat]>,
  router: RouteFn = amapDriving,
  onProgress?: (done: number, total: number) => void,
): Promise<{ routes: Map<string, RoutedPath | null>; unavailable: boolean }> {
  const store = readCache()
  const routes = new Map<string, RoutedPath | null>()
  const todo: Array<[string, LngLat, LngLat]> = []
  for (const [a, b] of pairs) {
    const key = segmentKey(a, b)
    if (routes.has(key)) continue
    if (key in store) routes.set(key, store[key])
    else {
      routes.set(key, null)
      todo.push([key, a, b])
    }
  }
  let done = pairs.length - todo.length
  let attempts = 0
  let failures = 0
  let serviceDown = false
  onProgress?.(done, pairs.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < todo.length && !serviceDown) {
      const [key, a, b] = todo[cursor++]
      try {
        const accepted = acceptRoute(a, b, await router(a, b))
        routes.set(key, accepted)
        if (accepted) store[key] = accepted
        else delete store[key]
        await wait(300)
      } catch {
        failures++
      }
      attempts++
      if (attempts >= 3 && failures === attempts) serviceDown = true
      onProgress?.(++done, pairs.length)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  writeCache()
  const planned = [...routes.values()]
  // 驾车规划整批没有结果（例如 Key 平台不匹配）时，不能把正常间隔画成缺失点线
  const noneRouted = planned.length > 0 && planned.every((path) => path == null)
  return { routes, unavailable: serviceDown || noneRouted || (todo.length > 0 && failures === todo.length) }
}
