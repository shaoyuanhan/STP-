/**
 * 建单时只读查询 WMS 在库。不锁库、不建波次、不拣货、不出库。
 * 配置 WMS_STOCK_QUERY_URL 时 POST { vins }，期望 { list: [{ vin, inStock, warehouseName, storageLocation }] }。
 * 未配置时走确定性 Mock：白名单优先，否则 VIN 末位 0-4 在库，其余无库存。
 */
const { errParam, errBiz } = require('../helpers');

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;

function checkedAtText(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

function normalizeVin(value) {
  const vin = String(value ?? '').trim().toUpperCase();
  if (!VIN_RE.test(vin)) throw errParam(`VIN ${vin || '（空）'} 格式不正确，应为 17 位字母或数字（不含 I/O/Q）`);
  return vin;
}

function listedVins(name) {
  return new Set(
    String(process.env[name] || '')
      .split(/[,，\s]+/)
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean),
  );
}

function mockOne(vin, checkedAt) {
  const forceOut = listedVins('WMS_STOCK_OUT_VINS');
  const forceIn = listedVins('WMS_STOCK_IN_VINS');
  let inStock;
  if (forceOut.has(vin)) inStock = false;
  else if (forceIn.has(vin)) inStock = true;
  else inStock = /[0-4]$/.test(vin);
  return {
    vin,
    inStock,
    stockStatus: inStock ? 'IN_STOCK' : 'NO_STOCK',
    warehouseName: inStock ? 'Mock 成品库' : null,
    storageLocation: inStock ? 'Mock-A-01' : null,
    checkedAt,
  };
}

async function queryRemote(vins) {
  const url = String(process.env.WMS_STOCK_QUERY_URL || '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(process.env.WMS_STOCK_TIMEOUT_MS) || 8000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = String(process.env.WMS_STOCK_TOKEN || '').trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ vins }),
      signal: controller.signal,
    });
    if (!response.ok) throw errBiz(`WMS 库存查询失败（HTTP ${response.status}）`);
    const body = await response.json();
    const list = body.list || body.data?.list || body.data || [];
    if (!Array.isArray(list)) throw errBiz('WMS 库存查询返回格式不正确');
    return list;
  } catch (error) {
    if (error.code) throw error;
    throw errBiz(`WMS 库存查询失败：${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

async function checkWmsStock(vins) {
  const list = (Array.isArray(vins) ? vins : [vins]).map(normalizeVin);
  if (!list.length) throw errParam('请提供 VIN');
  if (list.length > 200) throw errParam('单次最多查询 200 个 VIN');
  const unique = new Set(list);
  if (unique.size !== list.length) throw errParam('本次 VIN 不能重复');
  const checkedAt = checkedAtText();
  const url = String(process.env.WMS_STOCK_QUERY_URL || '').trim();
  if (!url) return list.map((vin) => mockOne(vin, checkedAt));

  const remote = await queryRemote(list);
  const byVin = new Map(remote.map((row) => [String(row.vin || '').trim().toUpperCase(), row]));
  return list.map((vin) => {
    const row = byVin.get(vin);
    if (!row || typeof row.inStock !== 'boolean') throw errBiz(`WMS 未返回 VIN ${vin} 的在库结果`);
    return {
      vin,
      inStock: row.inStock,
      stockStatus: row.inStock ? 'IN_STOCK' : 'NO_STOCK',
      warehouseName: row.warehouseName || row.warehouse_name || null,
      storageLocation: row.storageLocation || row.storage_location || null,
      checkedAt,
    };
  });
}

module.exports = { checkWmsStock, normalizeVin };
