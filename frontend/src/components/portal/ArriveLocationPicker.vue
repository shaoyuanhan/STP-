<script setup lang="ts">
/**
 * 到达位置采集（高德）：定位当前位置 + 地图选点 + 逆地理编码
 *
 * 提交后由后端按该坐标计算实际里程与实际终点；
 * HTTP 环境浏览器定位受限时降级为地图选点或手动填写地址。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { loadMapBase, type AMapInstance, type AMapNamespace, type AMapOverlay } from '@/lib/amap'

const props = withDefaults(
  defineProps<{
    longitude: number | null
    latitude: number | null
    address: string
    /** 交付地地址：无坐标时地图以它为中心 */
    fallbackAddress?: string | null
  }>(),
  { fallbackAddress: '' },
)

const emit = defineEmits<{
  (e: 'update', value: { longitude: number | null; latitude: number | null; address: string }): void
}>()

const message = useMessage()
const locating = ref(false)
const locateFailed = ref(false)
const pickerOpen = ref(false)
const mapLoading = ref(false)
const mapEl = ref<HTMLElement | null>(null)
const pickedAddress = ref('')
const pickedCoord = ref<[number, number] | null>(null)

let AMapRef: AMapNamespace | null = null
let map: AMapInstance | null = null
let marker: AMapOverlay | null = null
let geoToken = 0

const DEFAULT_CENTER: [number, number] = [116.397428, 39.90923]

const hasCoord = computed(() => props.longitude != null && props.latitude != null)

const addressText = computed({
  get: () => props.address,
  set: (value: string) => update({ address: value }),
})

function update(patch: Partial<{ longitude: number | null; latitude: number | null; address: string }>) {
  emit('update', {
    longitude: patch.longitude !== undefined ? patch.longitude : props.longitude,
    latitude: patch.latitude !== undefined ? patch.latitude : props.latitude,
    address: patch.address !== undefined ? patch.address : props.address,
  })
}

function reverseGeocode(AMap: AMapNamespace, lng: number, lat: number): Promise<string> {
  return new Promise((resolve) => {
    if (!AMap.Geocoder) return resolve('')
    const geocoder = new AMap.Geocoder({ city: '全国', radius: 500 })
    geocoder.getAddress([lng, lat], (status, result) => {
      resolve(status === 'complete' ? String(result?.regeocode?.formattedAddress || '') : '')
    })
  })
}

async function locate(showMessage = true) {
  if (locating.value) return
  locating.value = true
  locateFailed.value = false
  try {
    const AMap = await loadMapBase()
    if (!AMap.Geolocation) throw new Error('定位插件未加载')
    const geolocation = new AMap.Geolocation({
      timeout: 8000,
      showButton: false,
      showMarker: false,
      showCircle: false,
      panToLocation: false,
      zoomToAccuracy: false,
    })
    const current = await new Promise<{ lng: number; lat: number; address: string } | null>((resolve) => {
      geolocation.getCurrentPosition((status, result) => {
        if (status !== 'complete' || !result?.position) return resolve(null)
        resolve({
          lng: result.position.lng,
          lat: result.position.lat,
          address: String(result.formattedAddress || ''),
        })
      })
    })
    if (!current) throw new Error('定位失败，请在地图选点或手动填写地址')
    const address = current.address || (await reverseGeocode(AMap, current.lng, current.lat))
    update({ longitude: current.lng, latitude: current.lat, address: address || props.address })
    if (!address && !props.address) {
      message.warning('已获取坐标，但未解析出地址，可手动填写或用地图选点确认')
    } else if (showMessage) {
      message.success('已获取当前位置')
    }
  } catch (error) {
    locateFailed.value = true
    if (showMessage) message.warning(error instanceof Error ? error.message : '定位失败')
  } finally {
    locating.value = false
  }
}

function resolveCenter(AMap: AMapNamespace): Promise<{ point: [number, number]; zoom: number }> {
  if (hasCoord.value) return Promise.resolve({ point: [props.longitude!, props.latitude!], zoom: 16 })
  const keyword = String(props.fallbackAddress || '').trim()
  if (!keyword || !AMap.Geocoder) return Promise.resolve({ point: DEFAULT_CENTER, zoom: 4 })
  return new Promise((resolve) => {
    new AMap.Geocoder!({ city: '全国' }).getLocation(keyword, (status, result) => {
      const location = status === 'complete' ? String(result?.geocodes?.[0]?.location || '') : ''
      const [lngText, latText] = location.split(',')
      const lng = Number(lngText)
      const lat = Number(latText)
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        return resolve({ point: DEFAULT_CENTER, zoom: 4 })
      }
      resolve({ point: [lng, lat], zoom: 14 })
    })
  })
}

async function openPicker() {
  pickerOpen.value = true
  pickedCoord.value = hasCoord.value ? [props.longitude!, props.latitude!] : null
  pickedAddress.value = props.address || ''
  await nextTick()
  await bootMap()
}

async function bootMap() {
  if (!mapEl.value || map) return
  mapLoading.value = true
  try {
    const AMap = await loadMapBase()
    AMapRef = AMap
    const center = await resolveCenter(AMap)
    map = new AMap.Map(mapEl.value, {
      zoom: center.zoom,
      center: center.point,
      viewMode: '2D',
      zooms: [3, 18],
    })
    marker = new AMap.Marker({ position: center.point, anchor: 'center', offset: new AMap.Pixel(0, 0) })
    map.add(marker)
    pickedCoord.value = center.point
    map.on('moveend', onMapMoveEnd)
    if (!pickedAddress.value) refreshPickedAddress(center.point)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '地图加载失败')
    pickerOpen.value = false
  } finally {
    mapLoading.value = false
  }
}

function onMapMoveEnd() {
  const center = map?.getCenter?.()
  if (!center) return
  const point: [number, number] = [center.lng, center.lat]
  pickedCoord.value = point
  marker?.setPosition?.(point)
  refreshPickedAddress(point)
}

async function refreshPickedAddress(point: [number, number]) {
  if (!AMapRef) return
  const token = ++geoToken
  const address = await reverseGeocode(AMapRef, point[0], point[1])
  if (token !== geoToken) return
  if (address) pickedAddress.value = address
}

function confirmPick() {
  if (!pickedCoord.value) return
  update({
    longitude: pickedCoord.value[0],
    latitude: pickedCoord.value[1],
    address: pickedAddress.value.trim(),
  })
  closePicker()
}

function closePicker() {
  pickerOpen.value = false
  map?.destroy?.()
  map = null
  marker = null
  pickedCoord.value = null
  pickedAddress.value = ''
}

onMounted(() => {
  if (!hasCoord.value) locate(false)
})

onBeforeUnmount(() => {
  map?.destroy?.()
  map = null
  marker = null
})
</script>

<template>
  <div class="loc">
    <n-input
      v-model:value="addressText"
      placeholder="到达位置（选填，可手动填写）"
      maxlength="200"
      clearable
    />
    <div class="loc__bar">
      <n-button size="small" :loading="locating" @click="locate()">定位当前位置</n-button>
      <n-button size="small" type="primary" ghost @click="openPicker">地图选点</n-button>
      <span class="loc__coord">
        {{ hasCoord ? `${longitude!.toFixed(6)}, ${latitude!.toFixed(6)}` : '未获取坐标' }}
      </span>
    </div>
    <p v-if="locateFailed && !hasCoord" class="loc__hint">
      定位失败，可手动填写地址或地图选点；未选点则实际终点取交付地地址
    </p>
  </div>

  <div v-if="pickerOpen" class="locmap" role="dialog" aria-modal="true" aria-label="地图选点">
    <div class="locmap__head">
      <span>拖动地图，中心点即到达位置</span>
      <button type="button" class="locmap__close" aria-label="关闭地图选点" @click="closePicker">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
    <div class="locmap__stage">
      <div ref="mapEl" class="locmap__canvas" />
      <svg class="locmap__pin" aria-hidden="true" viewBox="0 0 24 36">
        <path
          d="M12 0C5.4 0 0 5.4 0 12c0 8.4 12 24 12 24s12-15.6 12-24C24 5.4 18.6 0 12 0zm0 17a5 5 0 110-10 5 5 0 010 10z"
          fill="#18a058"
        />
      </svg>
      <div v-if="mapLoading" class="locmap__loading">地图加载中…</div>
    </div>
    <div class="locmap__foot">
      <span class="locmap__addr">{{ pickedAddress || '移动地图选择位置' }}</span>
      <n-button type="primary" size="small" :disabled="!pickedCoord" @click="confirmPick">选定</n-button>
    </div>
  </div>
</template>

<style scoped>
.loc {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.loc__bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.loc__coord {
  margin-left: auto;
  color: #8a8f99;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.loc__hint {
  margin: 0;
  color: #d03050;
  font-size: 12px;
  line-height: 1.5;
}
.locmap {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  flex-direction: column;
  background: #ffffff;
}
.locmap__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #eeeeee;
  color: #2d3033;
  font-size: 14px;
}
.locmap__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: #666666;
  cursor: pointer;
}
.locmap__close svg {
  width: 18px;
  height: 18px;
}
.locmap__stage {
  position: relative;
  flex: 1;
  min-height: 0;
}
.locmap__canvas {
  width: 100%;
  height: 100%;
}
.locmap__pin {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 24px;
  height: 36px;
  transform: translate(-50%, -100%);
  pointer-events: none;
}
.locmap__loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #8a8f99;
  font-size: 13px;
  background: rgba(255, 255, 255, 0.8);
}
.locmap__foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-top: 1px solid #eeeeee;
}
.locmap__addr {
  flex: 1;
  min-width: 0;
  color: #2d3033;
  font-size: 13px;
  line-height: 1.5;
}
</style>
