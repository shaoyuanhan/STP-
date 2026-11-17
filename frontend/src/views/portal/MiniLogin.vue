<script setup lang="ts">
/**
 * 司机小程序登录。默认手机号 + 短信验证码（司机日常只记手机号）。
 * 同一手机号在多家承运商有档案时，先弹出承运商选择，选完再进任务列表。
 * 需要密码登录的司机可通过底部入口切换。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import CarrierSheet from '@/components/CarrierSheet.vue'
import {
  confirmSmsLogin,
  driverPasswordLogin,
  sendSmsCode,
  setSession,
  smsLogin,
  type DriverCarrierOption,
  type PortalProfile,
} from '@/services/portal'

const router = useRouter()
const message = useMessage()

const mode = ref<'sms' | 'password'>('sms')
const phone = ref('')
const code = ref('')
const account = ref('')
const password = ref('')

const loading = ref(false)
const countdown = ref(0)
const devCode = ref('')
const lastCarrier = ref<number | null>(Number(localStorage.getItem('stp_last_carrier')) || null)

const tickets = ref('')
const carriers = ref<DriverCarrierOption[]>([])
const showSheet = ref(false)

let timer: number | undefined
const codeButtonText = computed(() => (countdown.value > 0 ? `${countdown.value}s 后重发` : '获取验证码'))

// 自动填充/输入法常带入空格或横线，统一过滤为连续字符，避免用户看到 "139 1111 0008" 这类分组
function onPhoneInput(e: Event) {
  const el = e.target as HTMLInputElement
  const cleaned = el.value.replace(/[\s-]/g, '')
  if (el.value !== cleaned) el.value = cleaned
  phone.value = cleaned
}

function onAccountInput(e: Event) {
  const el = e.target as HTMLInputElement
  const cleaned = el.value.replace(/[\s-]/g, '')
  if (el.value !== cleaned) el.value = cleaned
  account.value = cleaned
}

function startCountdown() {
  countdown.value = 60
  window.clearInterval(timer)
  timer = window.setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) window.clearInterval(timer)
  }, 1000)
}

onBeforeUnmount(() => window.clearInterval(timer))

async function onSendCode() {
  if (!/^1\d{10}$/.test(phone.value)) {
    message.warning('请输入 11 位手机号')
    return
  }
  loading.value = true
  try {
    const res = await sendSmsCode(phone.value)
    devCode.value = res.dev_code || ''
    startCountdown()
    message.success(res.dev_code ? `验证码已发送（测试环境：${res.dev_code}）` : '验证码已发送')
  } catch (e) {
    message.error(e instanceof Error ? e.message : '发送失败')
  } finally {
    loading.value = false
  }
}

function enter(token: string, profile: PortalProfile, auto: boolean) {
  setSession(token, profile)
  localStorage.setItem('stp_last_carrier', String(profile.carrier_id ?? ''))
  message.success(
    auto && profile.carrier_name
      ? `已进入 ${profile.carrier_name}`
      : `登录成功，${profile.driver_name || profile.name}`
  )
  router.replace('/m/tasks')
}

async function onSmsSubmit() {
  if (!/^1\d{10}$/.test(phone.value)) {
    message.warning('请输入 11 位手机号')
    return
  }
  if (!/^\d{6}$/.test(code.value)) {
    message.warning('请输入 6 位验证码')
    return
  }
  loading.value = true
  try {
    const res = await smsLogin(phone.value, code.value)
    if (res.need_choice) {
      tickets.value = res.ticket
      carriers.value = res.carriers
      showSheet.value = true
      return
    }
    enter(res.token, res.profile, Boolean(res.auto_selected))
  } catch (e) {
    message.error(e instanceof Error ? e.message : '登录失败')
  } finally {
    loading.value = false
  }
}

async function onPickCarrier(carrierId: number) {
  loading.value = true
  try {
    const res = await confirmSmsLogin(tickets.value, carrierId)
    showSheet.value = false
    enter(res.token, res.profile, false)
  } catch (e) {
    message.error(e instanceof Error ? e.message : '登录失败')
  } finally {
    loading.value = false
  }
}

async function onPasswordSubmit() {
  if (!account.value.trim()) {
    message.warning('请输入账号')
    return
  }
  if (!password.value) {
    message.warning('请输入密码')
    return
  }
  loading.value = true
  try {
    const res = await driverPasswordLogin(account.value, password.value)
    if (res.need_choice) {
      tickets.value = res.ticket
      carriers.value = res.carriers
      showSheet.value = true
      return
    }
    enter(res.token, res.profile, false)
  } catch (e) {
    message.error(e instanceof Error ? e.message : '登录失败')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="mini">
    <div class="mini__phone">
      <div class="mini__sheet">
        <div class="mini__brand">
          <img
            class="mini__logo"
            src="@/assets/brand-deepway-driver.png"
            alt="DEEP WAY 深向"
            width="278"
            height="72"
          />
        </div>
        <p class="mini__title">司机小程序</p>
        <p class="mini__sub">安全登录 · 用于运输任务操作</p>

        <form v-if="mode === 'sms'" @submit.prevent="onSmsSubmit">
          <label>
            <input
              :value="phone"
              name="phone"
              type="tel"
              aria-label="手机号"
              inputmode="numeric"
              placeholder="请输入手机号"
              autocomplete="tel"
              spellcheck="false"
              @input="onPhoneInput"
            />
          </label>
          <label class="mini__code">
            <input
              v-model="code"
              name="sms-code"
              aria-label="短信验证码"
              inputmode="numeric"
              maxlength="6"
              placeholder="请输入验证码"
              autocomplete="one-time-code"
              spellcheck="false"
            />
            <button type="button" class="mini__send" :disabled="loading || countdown > 0" @click="onSendCode">
              {{ codeButtonText }}
            </button>
          </label>
          <button type="submit" :disabled="loading">{{ loading ? '登录中…' : '登 录' }}</button>
        </form>

        <form v-else @submit.prevent="onPasswordSubmit">
          <label>
            <input
              :value="account"
              name="username"
              aria-label="账号或手机号"
              placeholder="请输入账号或手机号"
              autocomplete="username"
              spellcheck="false"
              @input="onAccountInput"
            />
          </label>
          <label>
            <input
              v-model="password"
              name="current-password"
              type="password"
              aria-label="密码"
              placeholder="请输入密码"
              autocomplete="current-password"
            />
          </label>
          <button type="submit" :disabled="loading">{{ loading ? '登录中…' : '登 录' }}</button>
        </form>

        <p class="mini__switch">
          <button type="button" @click="mode = mode === 'sms' ? 'password' : 'sms'">
            {{ mode === 'sms' ? '使用密码登录' : '使用手机号验证码登录' }}
          </button>
        </p>
        <p class="mini__copy">©2024 安徽深向科技有限公司</p>
      </div>
    </div>

    <CarrierSheet
      :show="showSheet"
      :carriers="carriers"
      :current="lastCarrier"
      :loading="loading"
      @select="onPickCarrier"
      @close="showSheet = false"
    />
  </div>
</template>

<style scoped>
.mini {
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f6fb;
}
.mini__phone {
  position: relative;
  width: min(390px, 100%);
  height: min(780px, 100%);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #eeeeee;
  background: #f5f6fb;
}
.mini__sheet {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  margin: 32px 16px 16px;
  padding: 24px 20px 18px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
}
.mini__sheet::-webkit-scrollbar {
  display: none;
}
.mini__brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.mini__logo {
  display: block;
  width: 156px;
  height: auto;
  border-radius: 4px;
}
.mini__title {
  margin: 16px 0 0;
  color: #2d3033;
  font-size: 16px;
  font-weight: 600;
  text-align: center;
}
.mini__sub {
  margin: 6px 0 24px;
  color: #666666;
  font-size: 12px;
  text-align: center;
}
form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
input {
  width: 100%;
  height: 44px;
  padding: 0 12px;
  border: 1px solid #eeeeee;
  border-radius: 4px;
  background: #ffffff;
  color: #2d3033;
  font-size: 14px;
  box-sizing: border-box;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
input::placeholder {
  color: #999999;
}
input:focus-visible {
  border-color: #1890ff;
  outline: none;
  box-shadow: 0 0 0 2px rgba(24, 144, 255, 0.12);
}
.mini__code {
  position: relative;
  display: block;
}
.mini__code input {
  padding-right: 112px;
}
.mini__send {
  position: absolute;
  top: 6px;
  right: 6px;
  height: 32px;
  min-width: 96px;
  border: 1px solid #1890ff;
  border-radius: 4px;
  background: #ffffff;
  color: #1890ff;
  font-size: 12px;
  cursor: pointer;
  touch-action: manipulation;
}
.mini__send:hover {
  background: #e6f7ff;
}
.mini__send:disabled {
  border-color: #eeeeee;
  background: #f5f6fb;
  color: #999999;
  cursor: default;
}
button[type='submit'] {
  height: 44px;
  margin-top: 8px;
  border: 1px solid #1890ff;
  border-radius: 4px;
  background: #1890ff;
  color: #ffffff;
  font-size: 14px;
  font-weight: 400;
  letter-spacing: 2px;
  cursor: pointer;
  touch-action: manipulation;
}
button[type='submit']:hover {
  border-color: #369cfd;
  background: #369cfd;
}
button[type='submit']:active {
  border-color: #087ae3;
  background: #087ae3;
}
button[type='submit']:disabled {
  opacity: 0.6;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid #1890ff;
  outline-offset: 2px;
}
.mini__switch {
  margin: 16px 0 0;
  text-align: center;
}
.mini__switch button {
  min-height: 32px;
  border: 0;
  background: transparent;
  color: #1890ff;
  font-size: 12px;
  cursor: pointer;
  touch-action: manipulation;
}
.mini__switch button:hover {
  color: #087ae3;
}
.mini__copy {
  margin: auto 0 0;
  padding-top: 28px;
  color: #999999;
  font-size: 11px;
  text-align: center;
}
@media (prefers-reduced-motion: reduce) {
  input {
    transition: none;
  }
}
</style>
