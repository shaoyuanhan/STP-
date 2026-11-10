<script setup lang="ts">
import { zhCN, dateZhCN } from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'

const themeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#1890ff',
    primaryColorHover: '#369cfd',
    primaryColorPressed: '#087ae3',
    primaryColorSuppl: '#1890ff',
    infoColor: '#2080f0',
    successColor: '#18a058',
    warningColor: '#f0a020',
    errorColor: '#d03050',
    borderRadius: '4px',
    borderRadiusSmall: '4px',
    fontSize: '14px',
    fontSizeMedium: '14px',
    fontSizeSmall: '12px',
    fontSizeLarge: '14px',
    fontFamily:
      "'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'WenQuanYi Micro Hei', 'Helvetica Neue', Arial, sans-serif",
    textColorBase: '#2d3033',
    textColor1: '#2d3033',
    textColor2: '#2d3033',
    textColor3: '#666666',
    textColorDisabled: '#999999',
    placeholderColor: '#999999',
    borderColor: '#eeeeee',
    dividerColor: '#eeeeee',
    bodyColor: '#f5f6fb',
    cardColor: '#ffffff',
    modalColor: '#ffffff',
    popoverColor: '#ffffff',
    tableColor: '#ffffff',
    inputColor: '#ffffff',
  },
  Form: {
    labelTextColor: '#666666',
  },
  Card: {
    borderRadius: '4px',
    boxShadow: 'none',
  },
  Modal: {
    borderRadius: '4px',
  },
  DataTable: {
    thColor: '#fafafa',
    thTextColor: '#2d3033',
    thFontWeight: '500',
    thFontSizeSmall: '14px',
    tdFontSizeSmall: '14px',
    tdColor: '#ffffff',
    tdColorHover: '#f7fafd',
    tdColorSorted: '#f7fafd',
    tdTextColor: '#2d3033',
    borderColor: '#eeeeee',
    thPaddingSmall: '11px 12px',
    tdPaddingSmall: '10px 12px',
  },
  Menu: {
    borderRadius: '4px',
  },
  Tag: {
    borderRadius: '4px',
  },
  Button: {
    fontWeight: '400',
  },
}
</script>

<template>
  <n-config-provider
    class="app-provider"
    :locale="zhCN"
    :date-locale="dateZhCN"
    :theme-overrides="themeOverrides"
    :inline-theme-disabled="true"
  >
    <n-message-provider placement="top">
      <n-dialog-provider>
        <n-notification-provider>
          <router-view />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<style>
/* 全局基础样式（App 级，非 scoped） */
html,
body,
#app {
  height: 100%;
  margin: 0;
  padding: 0;
}

body {
  font-family: 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'WenQuanYi Micro Hei',
    'Helvetica Neue', Arial, sans-serif;
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  background-color: #f5f6fb;
  color: #2d3033;
  overflow: hidden;
}

* {
  box-sizing: border-box;
}

/* 页面通用容器：所有 views 页面根节点使用 */
.stp-page {
  min-width: 0;
  padding: 10px 20px 20px;
}

/* 司机端 H5 页面（#/m/**）：body 高度受 .app-provider 影响，须显式拉满，否则布局 height:100% 失效、内容无法滚动 */
.app-provider:has(.driver) {
  height: 100%;
}

.stp-page__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.stp-page__title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  margin: 0;
}

.query-card,
.table-card,
.page-card {
  border-color: #eeeeee !important;
}

/* 查询区按真实系统为带边框白卡片，列表卡片保持无边框白底 */
.query-card {
  margin-bottom: 10px;
  border: 1px solid #eae5e5 !important;
}

.query-card > .n-card-content,
.page-card > .n-card-content {
  padding: 15px !important;
}

.query-card__caret {
  display: inline-block;
  margin-left: 4px;
  font-size: 0;
  line-height: 1;
}

.query-card__caret::before {
  content: '▾';
  font-size: 12px;
}

.query-card__caret.is-open::before {
  content: '▴';
}

/* 列表卡片：工具栏 10/15 内边距，表格与卡片同宽（对齐真实 table-cont） */
.table-card > .n-card-content {
  padding: 0 0 10px !important;
}

.query-bar {
  width: 100%;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 15px;
}

.query-fields {
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 15px 16px;
  align-items: center;
}

@container (max-width: 640px) {
  .query-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}

.query-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.query-item > span:first-child {
  width: 110px;
  flex: none;
  text-align: right;
  color: #666666;
  font-size: 14px;
  white-space: nowrap;
}

.query-item > .n-input,
.query-item > .n-select,
.query-item > .n-date-picker,
.query-item > .n-input-number {
  width: auto;
  flex: 1 1 auto;
  min-width: 0;
}

.query-buttons {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 12px 20px;
  margin: 0;
  width: 100%;
}

/* 列表工具栏：位于列表卡片内右上角（opt-bar），左侧为统计/说明文字 */
.table-toolbar {
  min-height: 32px;
  margin-bottom: 10px;
  padding: 10px 15px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
}

.table-toolbar__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 20px;
  /* 说明文字换行时，操作按钮仍固定在卡片右上角 */
  margin-left: auto;
  flex: none;
}

/* 工具栏末尾直接放按钮的页面同样右贴（说明文字过长换行时按钮不跑到左侧） */
.table-toolbar > :last-child:not(.table-toolbar__hint):not(.table-summary) {
  margin-left: auto;
}

.table-toolbar__hint {
  color: #999999;
  font-size: 12px;
}

.table-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 24px;
  color: #666666;
}

.table-summary strong {
  color: #2d3033;
  font-weight: 600;
}

.action-buttons {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: nowrap;
  gap: 8px;
  white-space: nowrap;
}

/* 弹窗底部按钮：右对齐「确认（主色）+ 取消」 */
.modal-footer {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 20px;
}

.form-modal {
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 48px);
}

.form-modal > .n-card-header,
.form-modal > .n-card__footer {
  flex: none;
}

.form-modal > .n-card-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.stp-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  color: #2d3033;
  font-size: 14px;
  font-weight: 900;
}

.stp-section-title::before {
  content: '';
  width: 4px;
  height: 16px;
  flex: none;
  border-radius: 2px;
  background: #1890ff;
}

/* 表格列宽拖拽手柄：默认隐藏竖杠，悬停/拖动时才显示高亮条，拖拽热区与 col-resize 光标保持不变 */
.n-data-table-resize-button::after {
  background-color: transparent !important;
}

.n-data-table-resize-button:hover::after,
.n-data-table-resize-button--active::after {
  background-color: var(--n-th-icon-color-active) !important;
}
</style>
