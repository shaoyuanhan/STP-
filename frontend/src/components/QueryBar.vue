<template>
  <div class="qb">
    <div class="qb__fields">
      <slot />
    </div>
    <div v-if="$slots.actions" class="qb__actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<style>
/* 查询区：字段按容器宽度排成 4/2/1 列，展开只增加行，不把按钮挤进半行。
   操作按钮始终单独占一行，靠右对齐。 */
.qb {
  --qb-label-width: 110px;
  --qb-control-width: 220px;
  --qb-field-width: calc(var(--qb-label-width) + 8px + var(--qb-control-width));
  --qb-column-gap: 16px;
  --qb-row-gap: 15px;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--qb-row-gap);
}

.qb__fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: var(--qb-row-gap) var(--qb-column-gap);
  align-items: center;
}

.qb__fields > .qb-field--wide {
  grid-column: span 2;
}

.qb .qb__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 12px 20px;
  margin: 0;
  width: 100%;
}

@container (max-width: 640px) {
  .qb__fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .qb__fields > .qb-field--wide {
    grid-column: auto;
  }
}
</style>
