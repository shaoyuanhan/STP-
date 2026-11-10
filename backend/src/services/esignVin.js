/** 台账按 VIN 收成一行：当前未废弃的物流/客户状态各取一张。 */

function isCustomerEsign(row) {
  return String(row.sign_status || '').startsWith('深向-物流-客户')
    || Boolean(row.party_customer)
    || String(row.sign_party || '').includes('客户')
    || String(row.sign_type || '').includes('客户');
}

function lastLive(records, customer) {
  const live = records.filter((row) => row.sign_status !== '已废弃' && isCustomerEsign(row) === customer);
  return live.length ? live[live.length - 1] : null;
}

function assembleVinRow(records) {
  const sorted = [...records].sort((a, b) => Number(a.id) - Number(b.id));
  const log = lastLive(sorted, false);
  const cust = lastLive(sorted, true);
  const base = log || cust || sorted[sorted.length - 1];
  let initiate = log?.initiate_time || cust?.initiate_time || base?.initiate_time || null;
  if (log?.initiate_time && cust?.initiate_time) {
    initiate = new Date(log.initiate_time) <= new Date(cust.initiate_time) ? log.initiate_time : cust.initiate_time;
  }
  return {
    ...base,
    esign_id: log?.esign_id || cust?.esign_id || null,
    sign_status: cust?.sign_status || log?.sign_status || null,
    logistics_sign_status: log?.sign_status || null,
    customer_sign_status: cust?.sign_status || null,
    logistics_sign_time: log?.logistics_sign_time || null,
    customer_sign_time: cust?.customer_sign_time || null,
    party_consignor: log?.party_consignor || cust?.party_consignor || base?.party_consignor || null,
    party_carrier: log?.party_carrier || cust?.party_carrier || base?.party_carrier || null,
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
