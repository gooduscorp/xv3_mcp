'use strict';
const api = require('../api');
const { extractItems } = api;

function defaultDateRange() {
  const now = new Date();
  const kstNow = new Date(now.getTime() + 9 * 3600 * 1000);
  const kstPast = new Date(kstNow.getTime() - 7 * 86400 * 1000); // 최근 7일
  const toStr = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
  return {
    startTime: toStr(kstPast),
    endTime: toStr(kstNow),
  };
}

async function resolveDeviceId({ device_id, ip, name } = {}) {
  if (ip) {
    const { getDevice } = require('./get');
    const dev = await getDevice({ ip: String(ip).trim() }).catch(() => null);
    if (dev && dev.id) return dev.id;
  }
  if (!device_id && name) {
    const { listDevices } = require('./get');
    const devs = await listDevices({ name: String(name).trim(), limit: 5 }).catch(() => []);
    if (devs.length) return devs[0].id;
  }
  return device_id;
}

// ──────────────────────────────────────────────
// 이벤트 로그 조회 (issue-history)
// ──────────────────────────────────────────────
async function listEvents({ device_id, ip, name, site_id, issue_type, severity, syslog_keyword, start_date, end_date, active_only, limit = 100 } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const params = { size: limit };
  if (device_id)  params.deviceIdList  = device_id;
  if (site_id)    params.siteId        = site_id;
  if (issue_type) params.issueTypeList = issue_type;
  if (severity)   params.severityList  = severity;

  if (start_date) {
    params.startTime = start_date;
  } else {
    params.startTime = defaultDateRange().startTime;
  }
  if (end_date) {
    params.endTime = end_date;
  } else {
    params.endTime = defaultDateRange().endTime;
  }

  const data = await api.get('/xv3/api/issue-history', params);
  let arr = extractItems(data);

  if (active_only)    arr = arr.filter(r => !r.endDate && !r.endTime);
  if (syslog_keyword) arr = arr.filter(r => (r.syslogKeyword ?? r.message ?? '').includes(syslog_keyword));

  return arr.slice(0, limit).map(r => ({
    id:              r.id,
    device_id:       r.deviceId,
    device_name:     r.deviceName,
    device_ip:       r.deviceIp,
    issue_type:      r.issueType,
    issue_name:      r.issueTypeName ?? r.issueName,
    collect_item_id: r.collectItemId,
    interface_id:    r.interfaceId,
    interface_name:  r.interfaceName,
    instance_id:     r.instanceId,
    instance_name:   r.instanceName,
    severity:        r.severity,
    severity_name:   r.severityName,
    syslog_keyword:  r.syslogKeyword,
    message:         r.message,
    count:           r.count,
    is_display:      r.isDisplay,
    create_date:     r.createDate,
    modify_date:     r.modifyDate,
    end_date:        r.endDate,
  }));
}

// ──────────────────────────────────────────────
// 이벤트 집계 요약 (issue-history 기반 JS 집계)
// ──────────────────────────────────────────────
async function getEventSummary({ device_id, ip, name, site_id, start_date, end_date } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const params = { size: 1000 };
  if (device_id != null) params.deviceIdList = device_id;
  if (site_id != null)   params.siteId       = site_id;
  if (start_date) {
    params.startTime = start_date;
  } else {
    params.startTime = defaultDateRange().startTime;
  }
  if (end_date) {
    params.endTime = end_date;
  } else {
    params.endTime = defaultDateRange().endTime;
  }

  const data = await api.get('/xv3/api/issue-history', params);
  const arr = extractItems(data);

  const typeMap = new Map();
  const severityMap = new Map();

  for (const r of arr) {
    const typeKey = r.issueType ?? 'UNKNOWN';
    if (!typeMap.has(typeKey)) {
      typeMap.set(typeKey, {
        issue_type: typeKey,
        issue_name: r.issueTypeName ?? r.issueName ?? typeKey,
        count: 0,
      });
    }
    typeMap.get(typeKey).count += 1;

    const sevKey = r.severity ?? 'UNKNOWN';
    if (!severityMap.has(sevKey)) {
      severityMap.set(sevKey, {
        severity: sevKey,
        severity_name: r.severityName ?? String(sevKey),
        count: 0,
      });
    }
    severityMap.get(sevKey).count += 1;
  }

  return {
    total: arr.length,
    by_type: Array.from(typeMap.values()).sort((a, b) => b.count - a.count),
    by_severity: Array.from(severityMap.values()).sort((a, b) => Number(a.severity) - Number(b.severity)),
  };
}

// ──────────────────────────────────────────────
// 지속 이슈 조회 (inventory-issue-list)
// ──────────────────────────────────────────────
async function listPersistentIssues({ device_id, ip, name, site_id, issue_type, severity, active_only = true, limit = 100 } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const params = { size: limit };
  if (device_id)  params.deviceId  = device_id;
  if (issue_type) params.issueType = issue_type;

  const data = await api.get('/xv3/api/inventory-issue-list', params);
  let arr = extractItems(data);

  if (site_id != null) arr = arr.filter(r => r.siteId === site_id);
  if (severity != null) arr = arr.filter(r => r.severity === severity);
  if (active_only) arr = arr.filter(r => !r.endDate && !r.endTime);

  return arr.slice(0, limit).map(r => ({
    id:              r.id,
    device_id:       r.deviceId,
    device_name:     r.deviceName,
    device_ip:       r.deviceIp,
    issue_type:      r.issueType,
    issue_name:      r.issueName,
    collect_item_id: r.collectItemId,
    interface_id:    r.interfaceId,
    interface_name:  r.interfaceName,
    instance_id:     r.instanceId,
    instance_name:   r.instanceName,
    severity:        r.severity,
    severity_name:   r.severityName,
    syslog_keyword:  r.syslogKeyword,
    message:         r.message,
    count:           r.count,
    create_date:     r.createDate,
    modify_date:     r.modifyDate,
    end_date:        r.endDate,
  }));
}

module.exports = { listEvents, getEventSummary, listPersistentIssues };
