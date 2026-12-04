const { Router } = require('express');
const { query } = require('../db');
const {
  wrap, ok, errParam, errBiz, errNotFound, pageOf, pageData, queryOf, assertPhone,
} = require('../helpers');
const { regionOptions } = require('../services/regions');
const { requirePerm, requireAuthAccess } = require('../services/access');
const { logRequestOperation } = require('../services/operationLogger');

const router = Router();

const PICKUP_QUERY_ALIASES = {
  factory: 'factory',
  pointName: 'point_name',
  province: 'province',
  city: 'city',
  contactName: 'contact_name',
};

function pickupWhere(q) {
  const {
    factory = '', point_name = '', province = '', city = '', contact_name = '',
  } = q;
  const where = ['deleted = 0'];
  const params = [];
  const like = (value) => `%${String(value).trim()}%`;
  if (factory) where.push('factory LIKE ?'), params.push(like(factory));
  if (point_name) where.push('point_name LIKE ?'), params.push(like(point_name));
  if (province) where.push('province = ?'), params.push(String(province).trim());
  if (city) where.push('city LIKE ?'), params.push(like(city));
  if (contact_name) where.push('contact_name LIKE ?'), params.push(like(contact_name));
  return { whereSql: `WHERE ${where.join(' AND ')}`, params };
}

router.get('/', wrap(async (req, res) => {
  await requirePerm(req, 'pickup-points:view');
  const q = queryOf(req, PICKUP_QUERY_ALIASES);
  const { page, size, offset } = pageOf(q);
  const { whereSql, params } = pickupWhere(q);
  const totalRows = await query(`SELECT COUNT(*) AS n FROM factory_pickup_point ${whereSql}`, params);
  const list = await query(
    `SELECT * FROM factory_pickup_point ${whereSql}
     ORDER BY create_time DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, size, offset]
  );
  ok(res, pageData(list, Number(totalRows[0].n), page, size));
}));

router.get('/enabled', wrap(async (req, res) => {
  await requireAuthAccess(req);
  const list = await query(
    'SELECT * FROM factory_pickup_point WHERE deleted = 0 ORDER BY factory, point_name, id LIMIT 1000'
  );
  ok(res, list);
}));

router.get('/regions', wrap(async (req, res) => {
  await requireAuthAccess(req);
  ok(res, regionOptions);
}));

function requiredText(value, label, maxLength) {
  const textValue = String(value ?? '').trim();
  if (!textValue) throw errParam(`${label}必填`);
  if (textValue.length > maxLength) throw errParam(`${label}不能超过 ${maxLength} 字`);
  return textValue;
}

function normalizePickupPointBody(body) {
  const cityCode = requiredText(body.city_code ?? body.cityCode, '城市编码', 16);
  if (!/^\d{6}$/.test(cityCode)) throw errParam('城市编码必须为 6 位数字');
  const remark = String(body.remark ?? '').trim();
  if (remark.length > 255) throw errParam('备注不能超过 255 字');
  return {
    factory: requiredText(body.factory, '工厂名称', 64),
    point_name: requiredText(body.point_name ?? body.pointName, '提车点名称/仓库', 128),
    province: requiredText(body.province, '提车省份', 32),
    city: requiredText(body.city, '提车城市', 32),
    district: requiredText(body.district, '提车区/县', 32),
    city_code: cityCode,
    address: requiredText(body.address, '详细地址', 255),
    contact_name: requiredText(body.contact_name ?? body.contactName, '提车联系人姓名', 64),
    contact_phone: assertPhone(body.contact_phone ?? body.contactPhone, { label: '提车联系人电话' }),
    remark: remark || null,
  };
}

async function assertPointNameUnique(pointName, excludeId = 0) {
  const duplicate = await query(
    `SELECT id FROM factory_pickup_point WHERE point_name = ? AND deleted = 0${excludeId ? ' AND id != ?' : ''}`,
    excludeId ? [pointName, excludeId] : [pointName]
  );
  if (duplicate.length) throw errBiz(`提车点 ${pointName} 已存在`);
}

router.post('/', wrap(async (req, res) => {
  const access = await requirePerm(req, 'pickup-points:create');
  const operator = access.accountName || '系统管理员';
  const value = normalizePickupPointBody(req.body);
  await assertPointNameUnique(value.point_name);
  const inserted = await query(
    `INSERT INTO factory_pickup_point (
      factory, point_name, province, city, district, city_code,
      address, contact_name, contact_phone, remark, create_name, update_name
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      value.factory, value.point_name, value.province, value.city, value.district,
      value.city_code, value.address, value.contact_name, value.contact_phone, value.remark,
      operator, operator,
    ]
  );
  const [created] = await query('SELECT * FROM factory_pickup_point WHERE id = ?', [inserted.insertId]);
  void logRequestOperation(req, {
    bizType: 'PICKUP_POINT_CREATE',
    bizName: '新增发运地点',
    bizNo: created.point_name,
    operator,
    responseBody: created,
  });
  ok(res, created, '新增发运地点成功');
}));

router.put('/:id', wrap(async (req, res) => {
  const access = await requirePerm(req, 'pickup-points:edit');
  const operator = access.accountName || '系统管理员';
  const id = Number(req.params.id);
  const [existing] = await query('SELECT id FROM factory_pickup_point WHERE id = ? AND deleted = 0', [id]);
  if (!existing) throw errNotFound('发运地点不存在');
  const value = normalizePickupPointBody(req.body);
  await assertPointNameUnique(value.point_name, id);
  await query(
    `UPDATE factory_pickup_point SET
      factory = ?, point_name = ?, province = ?, city = ?, district = ?, city_code = ?,
      address = ?, contact_name = ?, contact_phone = ?, remark = ?, update_name = ?
     WHERE id = ?`,
    [
      value.factory, value.point_name, value.province, value.city, value.district,
      value.city_code, value.address, value.contact_name, value.contact_phone, value.remark, operator, id,
    ]
  );
  const [updated] = await query('SELECT * FROM factory_pickup_point WHERE id = ?', [id]);
  void logRequestOperation(req, {
    bizType: 'PICKUP_POINT_UPDATE',
    bizName: '编辑发运地点',
    bizNo: updated.point_name,
    operator,
    responseBody: updated,
  });
  ok(res, updated, '发运地点信息已保存');
}));

router.delete('/:id', wrap(async (req, res) => {
  const access = await requirePerm(req, 'pickup-points:delete');
  const operator = access.accountName || '系统管理员';
  const id = Number(req.params.id);
  const [existing] = await query('SELECT id, point_name FROM factory_pickup_point WHERE id = ? AND deleted = 0', [id]);
  if (!existing) throw errNotFound('发运地点不存在');
  await query(
    'UPDATE factory_pickup_point SET deleted = 1, update_name = ? WHERE id = ?',
    [operator, id]
  );
  void logRequestOperation(req, {
    bizType: 'PICKUP_POINT_DELETE',
    bizName: '删除发运地点',
    bizNo: existing.point_name,
    operator,
    responseBody: { id, point_name: existing.point_name },
  });
  ok(res, { id }, `发运地点 ${existing.point_name} 已删除`);
}));

module.exports = router;
