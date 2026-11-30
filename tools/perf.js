'use strict';
const api = require('../api');

// granularity → xv3 API endpoint/param 매핑
function granularityToEndpoint(granularity) {
  switch (granularity) {
    case '10min':   return { type: 'raw',     collectType: 'T' };
    case 'hourly':  return { type: 'raw',     collectType: 'H' };
    case 'daily':   return { type: 'daily',   collectType: 'D' };
    case 'monthly': return { type: 'monthly', collectType: 'M' };
    default:        return { type: 'raw',     collectType: 'H' };
  }
}

// ──────────────────────────────────────────────
// 수집 항목 목록
// ──────────────────────────────────────────────
async function listCollectItems() {
  return api.get('/xv3/api/collect-item');
}

function formatPerfResult(data, limit, if_name) {
  if (Array.isArray(data)) {
    const filtered = if_name
      ? data.filter(r => (r.ifName ?? r.if_name ?? '').includes(if_name))
      : data;
    return filtered.slice(0, limit);
  }
  if (data && Array.isArray(data.content)) {
    const filtered = if_name
      ? data.content.filter(r => (r.ifName ?? r.if_name ?? '').includes(if_name))
      : data.content;
    return filtered.slice(0, limit);
  }
  return data ?? [];
}

// ──────────────────────────────────────────────
// 장비 레벨 성능 조회 (CPU, Memory, 온도 등)
// ──────────────────────────────────────────────
function kstDateStr(offsetDays = 0) {
  const d = new Date(Date.now() + 9 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function isEmptyPerf(data) {
  if (data == null) return true;
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data === 'object') return Object.keys(data).length === 0;
  return false;
}

function shiftDateStr(dateStr, deltaDays) {
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(t)) return kstDateStr(deltaDays);
  return new Date(t + deltaDays * 86400 * 1000).toISOString().slice(0, 10);
}

async function queryPerfSummary(endpoint, device_id, collectType, groupIds, startDate, endDate, limit, interface_id) {
  const batches = await Promise.all(
    groupIds.map(gid => {
      const params = { deviceId: device_id, collectType, collectItemGroupId: gid, startDate, endDate };
      if (interface_id != null) params.interfaceId = interface_id;
      return api.get(endpoint, params)
        .then(d => {
          const res = formatPerfResult(d, limit);
          if (isEmptyPerf(res)) return [];
          return Array.isArray(res) ? res : [res];
        })
        .catch(() => []);
    })
  );
  return batches.flat();
}

async function fetchPerfSummary(endpoint, device_id, collectType, collect_item_id, from, to, limit, interface_id) {
  const groupIds = collect_item_id != null ? [collect_item_id] : (interface_id != null ? [3, 4] : [1, 2]);
  const startDate = from ? String(from).slice(0, 10) : kstDateStr(-1);
  const endDate = to ? String(to).slice(0, 10) : kstDateStr(0);
  let merged = await queryPerfSummary(endpoint, device_id, collectType, groupIds, startDate, endDate, limit, interface_id);
  if (merged.length === 0) {
    // 당일 집계가 아직 생성되지 않은 경우(perf-daily 전일 롤업) 하루 앞당겨 최근 집계 조회
    const widerStart = shiftDateStr(startDate, -1);
    merged = await queryPerfSummary(endpoint, device_id, collectType, groupIds, widerStart, endDate, limit, interface_id);
  }
  return merged.slice(-limit);
}

async function resolveDeviceId({ device_id, ip, name } = {}) {
  if (ip) {
    const { getDevice } = require('./get');
    const dev = await getDevice({ ip: String(ip).trim() });
    if (!dev || !dev.id) throw new Error(`IP ${ip} 에 해당하는 장비를 찾을 수 없습니다.`);
    return dev.id;
  }
  if (!device_id && name) {
    const { listDevices } = require('./get');
    const devs = await listDevices({ name: String(name).trim(), limit: 5 });
    if (!devs.length) throw new Error(`장비명 ${name} 에 해당하는 장비를 찾을 수 없습니다.`);
    return devs[0].id;
  }
  if (!device_id) throw new Error('device_id, ip 또는 name 중 하나는 필수입니다.');
  return device_id;
}

async function getPerfDevice({ device_id, ip, name, collect_item_id, granularity = 'hourly', from, to, limit = 48 } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const { type, collectType } = granularityToEndpoint(granularity);

  if (type === 'raw') {
    const body = {
      device_id,
      collect_type: collectType,
      collect_item_id_list: collect_item_id != null ? [collect_item_id] : [1, 2, 9, 10],
    };
    if (from) body.start_time = from;
    if (to)   body.end_time   = to;
    const data = await api.post('/xv3/api/perf-raw', body);
    const formatted = formatPerfResult(data, limit);
    if (!isEmptyPerf(formatted)) return formatted;
    // perf-raw 가 빈 객체({})를 반환하면 perf-daily(시간별 집계 포함)로 폴백
    return fetchPerfSummary('/xv3/api/perf-daily', device_id, collectType, collect_item_id, from, to, limit);
  }

  const endpoint = type === 'daily' ? '/xv3/api/perf-daily' : '/xv3/api/perf-monthly';
  return fetchPerfSummary(endpoint, device_id, collectType, collect_item_id, from, to, limit);
}

// ──────────────────────────────────────────────
// 인터페이스 레벨 성능 조회 (bps, Util, PPS 등)
// ──────────────────────────────────────────────
async function getPerfInterface({
  device_id,
  ip,
  name,
  interface_id,
  collect_item_id,
  if_name,
  granularity = 'hourly',
  from,
  to,
  limit = 48,
} = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const { type, collectType } = granularityToEndpoint(granularity);

  // interface_id 미지정이고 if_name이 주어진 경우 인터페이스 목록에서 interface_id 자동 검색
  if (interface_id == null && if_name) {
    const { getDeviceInterfaces } = require('./get');
    const ifs = await getDeviceInterfaces({ device_id }).catch(() => []);
    const match = ifs.find(f => (f.name ?? '').toLowerCase() === if_name.toLowerCase() || (f.name ?? '').toLowerCase().includes(if_name.toLowerCase()));
    if (match) interface_id = match.interface_id ?? match.id;
  }

  if (type === 'raw') {
    const body = {
      device_id,
      collect_type: collectType,
      collect_item_id_list: collect_item_id != null ? [collect_item_id] : [3, 4, 5, 6],
    };
    if (interface_id != null) body.interface_id = interface_id;
    if (from) body.start_time = from;
    if (to)   body.end_time   = to;
    const data = await api.post('/xv3/api/perf-raw', body);
    const formatted = formatPerfResult(data, limit, if_name);
    if (!isEmptyPerf(formatted)) return formatted;

    // perf-raw 가 빈 객체({})를 반환하면 perf-daily 로 폴백
    return fetchPerfSummary('/xv3/api/perf-daily', device_id, collectType, collect_item_id, from, to, limit, interface_id);
  }

  const endpoint = type === 'daily' ? '/xv3/api/perf-daily' : '/xv3/api/perf-monthly';
  return fetchPerfSummary(endpoint, device_id, collectType, collect_item_id, from, to, limit, interface_id);
}

// ──────────────────────────────────────────────
// Top-N 성능 조회 — 전체(또는 사이트) 장비별 성능 집계 또는 특정 장비의 인터페이스 Top N 정렬
// ──────────────────────────────────────────────
async function getPerfTopN({
  collect_item_id = 1,
  granularity = 'hourly',
  from,
  to,
  n = 10,
  value_type = 'avg',
  site_id,
  device_id,
  ip,
  name,
} = {}) {
  const topN = Math.max(1, Number(n) || 10);

  // ip나 name이 주어진 경우 device_id 자동 해석
  if (!device_id && (ip || name)) {
    try {
      device_id = await resolveDeviceId({ ip, name });
    } catch (_) {
      // 해석 실패 시 전체 조회로 진행하지 않고 에러 방지
    }
  }

  // 1) 특정 장비의 인터페이스 Top N 조회
  if (device_id != null) {
    const { getDeviceInterfaces } = require('./get');
    const ifs = await getDeviceInterfaces({ device_id }).catch(() => []);
    if (!Array.isArray(ifs) || !ifs.length) return [];

    const { collectType } = granularityToEndpoint(granularity);
    const BATCH_SIZE = 10;
    const ranked = [];

    for (let i = 0; i < ifs.length; i += BATCH_SIZE) {
      const batch = ifs.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async (f) => {
          const ifId = f.interface_id ?? f.id;
          const rows = await fetchPerfSummary(
            '/xv3/api/perf-daily',
            device_id,
            collectType,
            collect_item_id,
            from,
            to,
            48,
            ifId
          ).catch(() => []);

          if (!Array.isArray(rows) || !rows.length) return null;
          const avgs = rows.map(x => Number(x.avgValue ?? x.avg_value ?? x.value)).filter(Number.isFinite);
          const maxs = rows.map(x => Number(x.maxValue ?? x.max_value ?? x.value)).filter(Number.isFinite);
          if (!avgs.length && !maxs.length) return null;

          const avgVal = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : 0;
          const maxVal = maxs.length ? Math.max(...maxs) : avgVal;
          const latest = rows[rows.length - 1];
          const latestVal = Number(latest?.avgValue ?? latest?.avg_value ?? latest?.value ?? avgVal);

          return {
            device_id,
            interface: f.name,
            interface_id: f.interface_id,
            description: f.description || '',
            alias: f.alias || '',
            collect_item_id,
            avg_value: Number(avgVal.toFixed(2)),
            max_value: Number(maxVal.toFixed(2)),
            latest_value: Number(latestVal.toFixed(2)),
            latest_date: latest?.insertDate ?? null,
            samples: rows.length,
            _score: value_type === 'max' ? maxVal : avgVal,
          };
        })
      );
      for (const r of batchResults) {
        if (r) ranked.push(r);
      }
    }

    ranked.sort((a, b) => b._score - a._score);
    return ranked.slice(0, topN).map(({ _score, ...rest }, idx) => ({ rank: idx + 1, ...rest }));
  }

  // 2) 전체(또는 사이트) 장비 Top N 조회
  const { listDevices } = require('./get');
  const devs = await listDevices({ site_id, limit: 100 });
  const BATCH_SIZE = 10;
  const ranked = [];
  for (let i = 0; i < devs.length; i += BATCH_SIZE) {
    const batch = devs.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (d) => {
        const rows = await getPerfDevice({
          device_id: d.id,
          collect_item_id,
          granularity,
          from,
          to,
          limit: 48,
        }).catch(() => []);
        if (!Array.isArray(rows) || !rows.length) return null;
        const avgs = rows.map(x => Number(x.avgValue ?? x.avg_value ?? x.value)).filter(Number.isFinite);
        const maxs = rows.map(x => Number(x.maxValue ?? x.max_value ?? x.value)).filter(Number.isFinite);
        if (!avgs.length && !maxs.length) return null;
        const avgVal = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : 0;
        const maxVal = maxs.length ? Math.max(...maxs) : avgVal;
        const latest = rows[rows.length - 1];
        const latestVal = Number(latest?.avgValue ?? latest?.avg_value ?? latest?.value ?? avgVal);
        return {
          device_id: d.id,
          device_name: d.name,
          ip: d.ip,
          site_name: d.site_name,
          collect_item_id,
          avg_value: Number(avgVal.toFixed(2)),
          max_value: Number(maxVal.toFixed(2)),
          latest_value: Number(latestVal.toFixed(2)),
          latest_date: latest?.insertDate ?? null,
          samples: rows.length,
          _score: value_type === 'max' ? maxVal : avgVal,
        };
      })
    );
    for (const r of results) {
      if (r) ranked.push(r);
    }
  }
  ranked.sort((a, b) => b._score - a._score);
  return ranked.slice(0, topN).map(({ _score, ...rest }, idx) => ({ rank: idx + 1, ...rest }));
}

module.exports = {
  listCollectItems,
  getPerfDevice,
  getPerfInterface,
  getPerfTopN,
};