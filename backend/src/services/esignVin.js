/** 台账按 VIN 收成一行：签署状态取最新一张签（物流签完才进客户签，顺序成立）；物流/客户各取该类型最新一张。 */

function isCustomerEsign(row) {
  return String(row.sign_status || '').startsWith('深向-物流-客户')
    || Boolean(row.party_customer)
    || String(row.sign_party || '').includes('客户')
    || String(row.sign_type || '').includes('客户');
}

function lastOfKind(records, customer) {
  const ofKind = records.filter((row) => isCustomerEsign(row) === customer);
  return ofKind.length ? ofKind[ofKind.length - 1] : null;
}

function assembleVinRow(records) {
  const sorted = [...records].sort((a, b) => Number(a.id) - Number(b.id));
  const latest = sorted[sorted.length - 1] || null;
  const log = lastOfKind(sorted, false);
  const cust = lastOfKind(sorted, true);
  let initiate = log?.initiate_time || cust?.initiate_time || latest?.initiate_time || null;
  if (log?.initiate_time && cust?.initiate_time) {
    initiate = new Date(log.initiate_time) <= new Date(cust.initiate_time) ? log.initiate_time : cust.initiate_time;
  }
  return {
    ...latest,
    esign_id: latest?.esign_id || null,
    sign_status: latest?.sign_status || null,
    logistics_sign_status: log?.sign_status || null,
    customer_sign_status: cust?.sign_status || null,
    logistics_sign_time: log?.logistics_sign_time || null,
    customer_sign_time: cust?.customer_sign_time || null,
    party_consignor: latest?.party_consignor || log?.party_consignor || cust?.party_consignor || null,
    party_carrier: latest?.party_carrier || log?.party_carrier || cust?.party_carrier || null,
    party_customer: cust?.party_customer || null,
    initiate_time: initiate,
  };
}

function groupEsignRowsByVin(rows) {
  const map = new Map();
  for (const row of rows) {
    const vin = row.vin || '';
    if (!map.has(vin)) map.set(vin, []);
    map.get(vin).push(row);
  }
  return [...map.keys()].sort().map((vin) => assembleVinRow(map.get(vin)));
}

module.exports = { isCustomerEsign, groupEsignRowsByVin };
