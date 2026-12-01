/**
 * 登录会话。用户来自后台 / 小程序登录后写入的门户账号。
 */
import { defineStore } from 'pinia'
import { getDataScope, getProfile, roleLabel, setDataScope } from '@/services/portal'
import type { DataScope } from '@/types/api'

export interface SessionUser {
  id: number | string
  name: string
  role: string
  roleLabel: string
  dataScope: DataScope
}

function userFromProfile(): SessionUser {
  const profile = getProfile()
  const dataScope = getDataScope()
  if (!profile) return { id: '', name: '', role: '', roleLabel: '', dataScope }
  return {
    id: profile.account_id,
    name: profile.name,
    role: profile.account_type,
    roleLabel: profile.role_name || roleLabel(profile.account_type),
    dataScope,
  }
}

export const useSessionStore = defineStore('session', {
  state: () => ({
    user: userFromProfile(),
    permissions: getProfile()?.permissions ?? null as string[] | null,
    dataScope: getDataScope(),
    demoMode: false,
  }),
  getters: {
    userName: (state) => state.user.name,
    userRoleLabel: (state) => state.user.roleLabel,
    isLoggedIn: (state) => Boolean(state.user.id),
  },
  actions: {
    applyProfile() {
      this.user = userFromProfile()
      this.dataScope = this.user.dataScope
      this.permissions = getProfile()?.permissions ?? null
      this.demoMode = false
    },
    setUser(user: SessionUser) {
      this.user = user
      this.dataScope = user.dataScope || 'ALL'
      this.demoMode = false
    },
    setDataScope(scope: 'ALL' | 'TRIAL_ONLY') {
      this.dataScope = scope
      this.user = { ...this.user, dataScope: scope }
      setDataScope(scope)
    },
    clearSession() {
      setDataScope('ALL')
      this.dataScope = 'ALL'
      this.user = { id: '', name: '', role: '', roleLabel: '', dataScope: 'ALL' }
      this.demoMode = false
    },
  },
})
