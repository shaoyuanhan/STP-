<script setup lang="ts">
/**
 * 司机端布局（H5，移动优先）
 * 与司机登录页（MiniLogin）保持同一手机尺寸，视觉对齐 PC 端主题
 * 顶部显示当前承运商，多承运商司机可在此切换（换 token 后整页重载）
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import CarrierSheet from '@/components/CarrierSheet.vue'
import {
  clearSession,
  fetchMyCarriers,
  getProfile,
  setSession,
  switchCarrier,
  type DriverCarrierOption,
} from '@/services/portal'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const profile = ref(getProfile())

const tabs = [
  {
    path: '/m/tasks',
    label: '我的任务',
    icon: 'M8.5 6.5h11M8.5 12h11M8.5 17.5h11M4 6.5h.01M4 12h.01M4 17.5h.01',
  },
]

const activePath = computed(() => tabs.find((t) => route.path.startsWith(t.path))?.path ?? '')
const hideTabbar = computed(() => /\/tasks\/\d+/.test(route.path))

const carriers = ref<DriverCarrierOption[]>([])
const showSheet = ref(false)
const switching = ref(false)
const canSwitch = computed(() => carriers.value.length > 1)

onMounted(async () => {
  if (profile.value?.type !== 'DRIVER') return
  try {
    carriers.value = await fetchMyCarriers()
  } catch {
    // 拉取失败不影响主流程，切换入口保持隐藏
  }
})

function logout() {
  clearSession()
  router.replace('/m/login')
}

async function onPickCarrier(carrierId: number) {
  if (carrierId === profile.value?.carrier_id) {
    showSheet.value = false
    return
  }
  switching.value = true
  try {
    const res = await switchCarrier(carrierId)
    setSession(res.token, res.profile)
    profile.value = res.profile
    showSheet.value = false
    message.success(`已切换到 ${res.profile.carrier_name || '目标承运商'}`)
    // 任务按新的司机档案取数，整页重载最稳妥
    window.location.href = '/m/tasks'
  } catch (e) {
    message.error(e instanceof Error ? e.message : '切换失败')
  } finally {
    switching.value = false
  }
}
</script>

<template>
  <div class="driver-shell">
    <div class="driver">
      <header class="driver__header">
        <div class="driver__who">
          <div class="driver__brandrow">
            <img
              class="driver__logo"
              src="@/assets/brand-deepway-driver.png"
              alt="DEEP WAY 深向"
              width="278"
              height="72"
            />
            <span class="driver__brand">司机端</span>
          </div>
          <div class="driver__hello">{{ profile?.driver_name || profile?.name || '司机' }}，您好</div>
          <button
            v-if="profile?.carrier_name"
            type="button"
            class="driver__carrier"
            :class="{ 'driver__carrier--switch': canSwitch }"
            :disabled="!canSwitch"
            @click="canSwitch && (showSheet = true)"
          >
            <span class="driver__carrier-dot" />
            <span class="driver__carrier-name">{{ profile.carrier_name }}</span>
            <span v-if="canSwitch" class="driver__carrier-arrow">切换</span>
          </button>
        </div>
        <div class="driver__actions">
          <button v-if="canSwitch" type="button" class="driver__ghost" @click="showSheet = true">切换承运商</button>
          <button type="button" class="driver__ghost" @click="logout">退出</button>
        </div>
      </header>

      <main class="driver__main">
        <router-view />
      </main>

      <nav v-if="!hideTabbar" class="driver__tabbar">
        <router-link
          v-for="tab in tabs"
          :key="tab.path"
          :to="tab.path"
          class="driver__tab"
          :class="{ 'driver__tab--active': activePath === tab.path }"
        >
          <span class="driver__tab-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path :d="tab.icon" />
            </svg>
          </span>
          <span class="driver__tab-label">{{ tab.label }}</span>
        </router-link>
      </nav>

      <CarrierSheet
        :show="showSheet"
        :carriers="carriers"
        :current="profile?.carrier_id ?? null"
        :loading="switching"
        title="切换承运商"
        @select="onPickCarrier"
        @close="showSheet = false"
      />
    </div>
  </div>
</template>

<style scoped>
.driver-shell {
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f6fb;
}
.driver {
  position: relative;
  width: min(390px, 100%);
  height: min(780px, 100%);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #eeeeee;
  background: #f5f6fb;
  /* 让页面内 position:fixed 的弹层以手机框为定位容器 */
  transform: translateZ(0);
}
.driver__header {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  background: #001529;
  color: #ffffff;
}
.driver__who {
  min-width: 0;
}
.driver__brandrow {
  display: flex;
  align-items: center;
  gap: 8px;
}
.driver__logo {
  display: block;
  width: 120px;
  height: auto;
  border-radius: 4px;
}
.driver__brand {
  padding-left: 10px;
  border-left: 1px solid rgba(255, 255, 255, 0.2);
  color: #ffffff;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.driver__hello {
  margin-top: 8px;
  font-size: 16px;
  font-weight: 500;
  line-height: 1.4;
  color: #ffffff;
}
.driver__carrier {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-top: 8px;
  padding: 4px 8px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.82);
  font-size: 12px;
  line-height: 1.4;
  cursor: default;
  touch-action: manipulation;
}
.driver__carrier--switch {
  cursor: pointer;
}
.driver__carrier--switch:hover {
  background: rgba(255, 255, 255, 0.12);
}
.driver__carrier-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #1890ff;
}
.driver__carrier-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.driver__carrier-arrow {
  flex: none;
  color: #69c0ff;
}
.driver__actions {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.driver__ghost {
  min-height: 28px;
  padding: 3px 8px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 4px;
  background: transparent;
  color: rgba(255, 255, 255, 0.82);
  font-size: 11px;
  line-height: 1.5;
  cursor: pointer;
  touch-action: manipulation;
}
.driver__ghost:hover,
.driver__ghost:active {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}
.driver button:focus-visible,
.driver a:focus-visible {
  outline: 2px solid #69c0ff;
  outline-offset: 2px;
}
.driver__main {
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px 12px 16px;
  background: #f5f6fb;
  -webkit-overflow-scrolling: touch;
}
.driver__tabbar {
  flex: none;
  display: flex;
  gap: 8px;
  padding: 6px 12px calc(6px + env(safe-area-inset-bottom));
  background: #ffffff;
  border-top: 1px solid #eeeeee;
}
.driver__tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 48px;
  padding: 5px 0;
  border-radius: 4px;
  color: #666666;
  text-decoration: none;
  transition: color 0.18s ease, background-color 0.18s ease;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}
.driver__tab:hover {
  background: #f5f6fb;
  color: #1890ff;
}
.driver__tab-icon svg {
  width: 20px;
  height: 20px;
  display: block;
}
.driver__tab-label {
  font-size: 12px;
  line-height: 1.4;
}
.driver__tab--active,
.driver__tab--active:hover {
  color: #ffffff;
  font-weight: 500;
  background: #1890ff;
}
@media (prefers-reduced-motion: reduce) {
  .driver__tab {
    transition: none;
  }
}
</style>
