import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { clearSession, getDataScope, getProfile, getToken } from '@/services/portal'

/**
 * 路由表（契约第 8 节：全部路由 + 懒加载，页面阶段不改路由）
 *
 * 8 个页面全部注册为懒加载占位；meta.title 供面包屑与 document.title，
 * meta.group 为菜单分组名（工作台/基础数据/运输调度/应付运费/电子签章/演示）。
 */

const APP_TITLE = 'DEEP WAY 智能运输管理平台'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: () => import('@/layouts/BasicLayout.vue'),
    redirect: '/dashboard',
    children: [
      {
        path: 'dashboard',
        name: 'dashboard',
        component: () => import('@/views/dashboard/index.vue'),
        meta: { title: '工作台', group: '工作台' },
      },
      {
        path: 'carriers',
        name: 'carriers',
        component: () => import('@/views/base/carriers/index.vue'),
        meta: { title: '承运商管理', group: '基础数据' },
      },
      {
        path: 'pickup-points',
        name: 'pickup-points',
        component: () => import('@/views/base/pickup-points/index.vue'),
        meta: { title: '发运地点管理', group: '基础数据' },
      },
      {
        path: 'drivers',
        name: 'drivers',
        component: () => import('@/views/base/drivers/index.vue'),
        meta: { title: '司机管理', group: '基础数据' },
      },
      {
        path: 'tasks',
        name: 'tasks',
        component: () => import('@/views/dispatch/tasks/index.vue'),
        meta: { title: '发运任务', group: '运输调度' },
      },
      // 旧「全国态势 / 历史轨迹」入口统一并入运输监控，保留链接兼容
      { path: 'tracking/overview', redirect: '/tracking' },
      { path: 'tracking/history', redirect: '/tracking?scope=history' },
      {
        path: 'exceptions',
        name: 'exceptions',
        component: () => import('@/views/dispatch/exceptions/index.vue'),
        meta: { title: '异常审批', group: '运输调度' },
      },
      {
        path: 'tracking',
        name: 'tracking',
        component: () => import('@/views/dispatch/tracking/index.vue'),
        meta: { title: '运输监控', group: '运输调度' },
      },
      {
        path: 'waybill-report',
        name: 'waybill-report',
        component: () => import('@/views/reports/waybill.vue'),
        meta: { title: '整车运输 · 运单月报', group: '报表' },
      },
      {
        path: 'carrier-report',
        name: 'carrier-report',
        component: () => import('@/views/reports/carriers.vue'),
        meta: { title: '整车运输 · 承运商月报', group: '报表' },
      },
      {
        path: 'reports',
        name: 'reports',
        component: () => import('@/views/reports/index.vue'),
        meta: { title: '整车运输', group: '报表' },
      },
      { path: 'reports/shipping', redirect: '/reports' },
      { path: 'reports/status', redirect: '/reports' },
      { path: 'reports/carriers', redirect: '/carrier-report' },
      {
        path: 'freight',
        name: 'freight',
        component: () => import('@/views/settlement/freight/index.vue'),
        meta: { title: '结算管理', group: '应付运费' },
      },
      {
        path: 'esigns',
        name: 'esigns',
        component: () => import('@/views/signatures/esigns/index.vue'),
        meta: { title: '电子签台账', group: '电子签章' },
      },
      {
        path: 'accounts',
        name: 'accounts',
        component: () => import('@/views/system/accounts/index.vue'),
        meta: { title: '账号管理', group: '系统管理' },
      },
      {
        path: 'roles',
        name: 'roles',
        component: () => import('@/views/system/roles/index.vue'),
        meta: { title: '角色管理', group: '系统管理' },
      },
      {
        path: 'outbound-records',
        name: 'outbound-records',
        component: () => import('@/views/system/logs/index.vue'),
        meta: { title: '系统日志', group: '系统管理' },
      },
    ],
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/portal/Login.vue'),
    meta: { title: '登录' },
  },
  { path: '/portal/login', redirect: '/login' },
  {
    path: '/portal/carrier',
    component: () => import('@/layouts/BasicLayout.vue'),
    redirect: '/portal/carrier/tasks',
    children: [
      { path: 'dashboard', redirect: '/portal/carrier/tasks' },
      {
        path: 'tasks',
        name: 'portal-carrier-tasks',
        component: () => import('@/views/portal/carrier/Tasks.vue'),
        meta: { title: '运输任务', group: '运输协同' },
      },
      {
        path: 'drivers',
        name: 'portal-carrier-drivers',
        component: () => import('@/views/portal/carrier/Drivers.vue'),
        meta: { title: '司机管理', group: '运力管理' },
      },
      {
        path: 'esigns',
        name: 'portal-carrier-esigns',
        component: () => import('@/views/portal/carrier/Esigns.vue'),
        meta: { title: '电子签', group: '运输协同' },
      },
      { path: 'messages', redirect: '/portal/carrier/tasks' },
    ],
  },
  { path: '/portal/driver', redirect: '/m/tasks' },
  {
    path: '/portal/driver/:pathMatch(.*)*',
    redirect: (to) => {
      const raw = to.params.pathMatch
      const rest = Array.isArray(raw) ? raw.join('/') : raw || 'tasks'
      return `/m/${rest}`
    },
  },
  {
    path: '/m/login',
    name: 'mini-login',
    component: () => import('@/views/portal/MiniLogin.vue'),
    meta: { title: '司机登录' },
  },
  {
    path: '/m',
    component: () => import('@/layouts/DriverLayout.vue'),
    redirect: '/m/tasks',
    children: [
      {
        path: 'tasks',
        name: 'portal-driver-tasks',
        component: () => import('@/views/portal/driver/Tasks.vue'),
        meta: { title: '我的任务' },
      },
      {
        path: 'tasks/:id',
        name: 'portal-driver-task-detail',
        component: () => import('@/views/portal/driver/TaskDetail.vue'),
        meta: { title: '任务详情' },
      },
    ],
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/dashboard',
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

function homeOf(type: string) {
  if (type === 'DRIVER') return '/m/tasks'
  if (type === 'CARRIER') return '/portal/carrier/tasks'
  return '/dashboard'
}

/** 未登录去登录页。平台管理员看运营菜单，承运商看协同菜单，司机只能进小程序。 */
router.beforeEach((to) => {
  const token = getToken()
  const profile = getProfile()
  const loggedIn = Boolean(token && profile)

  if (to.path === '/login') {
    if (loggedIn && profile && profile.type !== 'DRIVER') return homeOf(profile.type)
    return true
  }
  if (to.path === '/m/login') {
    if (loggedIn && profile?.type === 'DRIVER') return '/m/tasks'
    return true
  }
  if (to.path.startsWith('/m')) {
    if (!loggedIn || profile?.type !== 'DRIVER') return '/m/login'
    return true
  }
  if (!loggedIn || !profile) return '/login'
  if (profile.type === 'DRIVER') return '/m/tasks'
  if (to.path.startsWith('/portal/carrier')) {
    const need = portalPermOf(to.path)
    const permissions = Array.isArray(profile.permissions) ? profile.permissions : []
    if (need && !permissions.includes(need)) {
      const fallback = firstPortalHome(permissions)
      if (fallback && fallback !== to.path) return fallback
      clearSession()
      return '/login'
    }
    return true
  }
  if (profile.type === 'CARRIER') return '/portal/carrier/tasks'
  if ((to.path === '/parts' || to.path.startsWith('/parts/')) && getDataScope() !== 'ALL') return '/dashboard'
  const platformNeed = platformPermOf(to.path)
  const permissions = Array.isArray(profile.permissions) ? profile.permissions : []
  if (platformNeed && profile.role !== 'PLATFORM001' && !permissions.includes(platformNeed)) {
    const fallback = firstPlatformHome(permissions)
    if (fallback && fallback !== to.path) return fallback
    clearSession()
    return '/login'
  }
  return true
})

const PLATFORM_ROUTE_PERMS: Array<[string, string]> = [
  ['/dashboard', 'dashboard:view'],
  ['/pickup-points', 'pickup-points:view'],
  ['/carriers', 'carriers:view'],
  ['/drivers', 'drivers:view'],
  ['/tasks', 'tasks:view'],
  ['/exceptions', 'exceptions:view'],
  ['/tracking', 'tracking:view'],
  ['/waybill-report', 'reports:view'],
  ['/carrier-report', 'reports:view'],
  ['/reports', 'reports:view'],
  ['/freight', 'freight:view'],
  ['/esigns', 'esigns:view'],
  ['/accounts', 'accounts:view'],
  ['/roles', 'roles:view'],
  ['/outbound-records', 'outboundRecords:view'],
]

function platformPermOf(path: string) {
  const hit = PLATFORM_ROUTE_PERMS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`))
  return hit ? hit[1] : ''
}

function firstPlatformHome(permissions: string[]) {
  const hit = PLATFORM_ROUTE_PERMS.find(([, perm]) => permissions.includes(perm))
  return hit ? hit[0] : ''
}

function firstPortalHome(permissions: string[]) {
  if (permissions.includes('portal.dashboard:view')) return '/portal/carrier/dashboard'
  if (permissions.includes('portal.tasks:view')) return '/portal/carrier/tasks'
  if (permissions.includes('portal.drivers:view')) return '/portal/carrier/drivers'
  return ''
}

function portalPermOf(path: string) {
  if (path.startsWith('/portal/carrier/esigns')) return 'portal.tasks:view'
  if (path.startsWith('/portal/carrier/tasks')) return 'portal.tasks:view'
  if (path.startsWith('/portal/carrier/drivers')) return 'portal.drivers:view'
  if (path.startsWith('/portal/carrier/dashboard')) return 'portal.dashboard:view'
  return ''
}

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · ${APP_TITLE}` : APP_TITLE
})

export default router
