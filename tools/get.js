'use strict';
const api = require('../api');
const { extractItems } = api;

// ──────────────────────────────────────────────
// 장비(Device) 조회
// ──────────────────────────────────────────────

async function listDevices({ site_id, status, vendor, device_type_id, group_id, disabled, name, site_name, limit = 100 } = {}) {
  // GET /xv3/api/device-all-list: siteId, keyword 지원
  // status/disabled 필드는 API 응답에 없어 JS-side 필터 불가 (향후 API 개선 필요)
  let siteIds = site_id != null ? [site_id] : null;
  if (siteIds == null && site_name) {
    const sites = extractItems(await listSites());
    const q = String(site_name).trim().toLowerCase();
    const matched = sites.filter(
      s => (s.name || '').toLowerCase().includes(q) || (s.siteCode || '').toLowerCase().includes(q)
    );
    if (!matched.length) return [];
    siteIds = matched.map(s => s.id);
  }

  let arr = [];
  if (siteIds) {
    const batches = await Promise.all(
      siteIds.map(sid => {
        const params = { siteId: sid };
        if (name) params.keyword = name;
        return api.get('/xv3/api/device-all-list', params).then(d => (Array.isArray(d) ? d : []));
      })
    );
    arr = batches.flat();
  } else {
    const params = {};
    if (name) params.keyword = name;
    const data = await api.get('/xv3/api/device-all-list', params);
    arr = Array.isArray(data) ? data : [];
  }

  if (vendor)                 arr = arr.filter(d => d.vendor?.includes(vendor));
  if (device_type_id != null) arr = arr.filter(d => d.deviceTypeId === device_type_id);

  return arr.slice(0, Number(limit)).map(d => ({
    id:             d.id,
    site_id:        d.siteId,
    site_name:      d.siteName,
    name:           d.name,
    ip:             d.ip,
    vendor:         d.vendor,
    model:          d.model,
    device_type_id: d.deviceTypeId,
    device_type:    d.deviceTypeName,
  }));
}

async function getDevice({ id, ip } = {}) {
  if (!id && !ip) throw new Error('id 또는 ip 중 하나는 필수입니다.');

  if (id) {
    const d = await api.get(`/xv3/api/device/${id}`);
    return d ? normalizeDevice(d) : null;
  }

  // IP 검색: device-all-list keyword 활용 후 정확히 일치하는 항목 선택
  const list = await api.get('/xv3/api/device-all-list', { keyword: ip });
  const arr  = Array.isArray(list) ? list : [];
  const found = arr.find(d => d.ip === ip);
  if (!found) return null;
  const d = await api.get(`/xv3/api/device/${found.id}`);
  return d ? normalizeDevice(d) : null;
}

function normalizeDevice(d) {
  return {
    id:                   d.id,
    site_id:              d.siteId,
    site_name:            d.siteName,
    name:                 d.name,
    vendor:               d.vendor,
    model:                d.model,
    ip:                   d.ip,
    device_type_id:       d.deviceTypeId,
    device_type_name:     d.deviceTypeName,
    disabled:             d.disabled,
    sys_location:         d.sysLocation,
    ping_enabled:         d.pingEnabled,
    snmp_enabled:         d.snmpEnabled,
    config_enabled:       d.configEnabled,
    port_collect_enabled: d.portCollectEnabled,
    ping_template_id:     d.pingTemplateId,
    snmp_template_id:     d.snmpTemplateId,
    description:          d.description,
    telemetry_enable:     d.telemetryEnable,
    create_date:          d.createDate,
    modify_date:          d.modifyDate,
  };
}


async function resolveDeviceId({ device_id, ip, name } = {}) {
  if (device_id != null && Number.isFinite(Number(device_id)) && Number(device_id) > 100) {
    return Number(device_id);
  }
  if (ip) {
    const dev = await getDevice({ ip: String(ip).trim() }).catch(() => null);
    if (dev && dev.id) return dev.id;
  }
  if (name) {
    const devs = await listDevices({ name: String(name).trim(), limit: 5 }).catch(() => []);
    if (devs.length) return devs[0].id;
  }
  if (!device_id) throw new Error('device_id, ip 또는 name 중 하나는 필수입니다.');
  return Number(device_id);
}

async function getDeviceInterfaces({ device_id, ip, name, admin_status, oper_status } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });

  const data = await api.get('/xv3/api/device-interface', { deviceId: device_id });
  let arr = Array.isArray(data) ? data : [];

  if (admin_status != null) arr = arr.filter(i => i.adminStatus === admin_status);
  if (oper_status != null)  arr = arr.filter(i => i.operStatus === oper_status);

  return arr.map(i => ({
    id:             i.id,
    device_id,
    interface_id:   i.interfaceId,
    name:           i.name,
    description:    i.description,
    alias:          i.alias,
    admin_status:   i.adminStatus,
    oper_status:    i.operStatus,
    speed:          i.speed,
    duplex:         i.duplex,
    stp_status:     i.stpStatus,
    last_used_date: i.lastUsedDate,
  }));
}

async function listDeviceInterfaceSummary({
  site_id,
  site_name,
  name,
  status,
  vendor,
  device_type_id,
  group_id,
  disabled,
  admin_status,
  oper_status,
  limit = 100,
} = {}) {
  const devices = await listDevices({
    site_id,
    site_name,
    name,
    status,
    vendor,
    device_type_id,
    group_id,
    disabled,
    limit,
  });

  const BATCH_SIZE = 10;
  const summaries = [];

  for (let i = 0; i < devices.length; i += BATCH_SIZE) {
    const batch = devices.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async (d) => {
        const ifaces = await getDeviceInterfaces({
          device_id: d.id,
          admin_status,
          oper_status,
        });

        let adminUp = 0;
        let adminDown = 0;
        let operUp = 0;
        let operDown = 0;
        let descCount = 0;
        let aliasCount = 0;
        let lastModified = null;

        for (const iface of ifaces) {
          if (iface.admin_status === 1) adminUp++;
          else if (iface.admin_status === 2) adminDown++;

          if (iface.oper_status === 1) operUp++;
          else if (iface.oper_status === 2) operDown++;

          if (iface.description) descCount++;
          if (iface.alias) aliasCount++;
          if (iface.last_used_date && (!lastModified || iface.last_used_date > lastModified)) {
            lastModified = iface.last_used_date;
          }
        }

        return {
          device_id:               d.id,
          site_id:                 d.site_id,
          site_name:               d.site_name,
          device_name:             d.name,
          device_ip:               d.ip,
          vendor:                  d.vendor,
          model:                   d.model,
          device_type:             d.device_type,
          interface_total:         ifaces.length,
          admin_up:                adminUp,
          admin_down:              adminDown,
          oper_up:                 operUp,
          oper_down:               operDown,
          description_count:       descCount,
          alias_count:             aliasCount,
          interface_last_modified: lastModified,
        };
      })
    );
    summaries.push(...batchResults);
  }

  return summaries;
}

async function getDeviceIpAddresses({ device_id, ip, name } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const data = await api.get(`/xv3/api/interface-ip/${device_id}`, { parentId: device_id });
  return extractItems(data).map(ip => ({
    id:             ip.id,
    device_id:      ip.deviceId ?? device_id,
    interface_id:   ip.interfaceId,
    interface_ip:   ip.interfaceIp,
    network_ip:     ip.networkIp,
    network_mask:   ip.networkMask,
    interface_name: ip.interfaceName,
    create_date:    ip.createDate,
    modify_date:    ip.modifyDate,
  }));
}

async function getDeviceCamTable({ device_id, ip, name, interface_id, mac, target_ip, limit = 200 } = {}) {
  // target_ip가 없는데 ip가 들어왔고 device_id가 없으면 장비 IP로 해석
  if (!device_id && ip && !target_ip) {
    try {
      device_id = await resolveDeviceId({ ip, name });
    } catch (_) {
      device_id = null;
    }
  } else if (!device_id && name) {
    device_id = await resolveDeviceId({ name });
  }
  if (!device_id) throw new Error('device_id, ip 또는 name 중 하나는 필수입니다.');

  const params = { deviceId: device_id, size: limit };
  if (interface_id != null) params.interfaceId = interface_id;
  if (mac)                  params.mac = mac;
  if (target_ip)            params.ip = target_ip;

  const data = await api.get('/xv3/api/interface-arp', params);
  return extractItems(data).map(r => ({
    device_id,
    interface_id:   r.interfaceId,
    interface_name: r.interfaceName,
    mac:            r.mac,
    ip:             r.ip,
    vlan:           r.vlan,
    create_date:    r.createDate,
    modify_date:    r.modifyDate,
  }));
}

// IP로 장비 또는 인터페이스 검색
async function searchByIp({ ip } = {}) {
  if (!ip) throw new Error('ip는 필수입니다.');

  const [deviceRes, ifaceRes] = await Promise.allSettled([
    api.get('/xv3/api/device-all-list', { keyword: ip }),
    api.get('/xv3/api/interface-arp', { ip, size: 20 }),
  ]);

  if (deviceRes.status === 'rejected' && ifaceRes.status === 'rejected') {
    throw deviceRes.reason;
  }

  const deviceData = deviceRes.status === 'fulfilled' ? deviceRes.value : [];
  const ifaceData  = ifaceRes.status === 'fulfilled' ? ifaceRes.value : null;

  const devices    = (Array.isArray(deviceData) ? deviceData : []).filter(d => d.ip?.includes(ip));
  const interfaces = extractItems(ifaceData);

  return { devices, interfaces };
}

// ──────────────────────────────────────────────
// 알람 / 이슈
// ──────────────────────────────────────────────

async function listAlarms({ device_ip, device_name, start_date, end_date, limit = 100 } = {}) {
  const params = { size: limit };
  if (start_date) params.createDate = start_date;

  const data = await api.get('/xv3/api/sms-log', params);
  let arr = extractItems(data);

  // API 미지원 필터: JS-side 처리
  if (device_ip)   arr = arr.filter(r => r.deviceIp?.includes(device_ip) || r.message?.includes(device_ip));
  if (device_name) arr = arr.filter(r => r.deviceName?.includes(device_name) || r.message?.includes(device_name));
  if (end_date)    arr = arr.filter(r => !r.createDate || r.createDate <= end_date);

  return arr.slice(0, Number(limit));
}

async function listIssues({ device_id, ip, severity, issue_type, start_date, end_date, active_only, limit = 100 } = {}) {
  if (!device_id && ip) {
    const dev = await getDevice({ ip }).catch(() => null);
    if (dev && dev.id) device_id = dev.id;
  }
  const params = { size: limit };
  if (device_id)  params.deviceIdList = device_id;
  if (severity)   params.severityList = severity;
  if (issue_type) params.issueTypeList = issue_type;
  if (start_date) params.startTime = start_date;
  if (end_date)   params.endTime = end_date;

  const data = await api.get('/xv3/api/issue-history', params);
  let arr = extractItems(data);

  if (active_only) arr = arr.filter(r => !r.endDate && !r.endTime);

  return arr.map(r => ({
    id:              r.id,
    device_id:       r.deviceId,
    device_name:     r.deviceName,
    device_ip:       r.deviceIp,
    issue_type:      r.issueType,
    issue_type_name: r.issueTypeName,
    severity:        r.severity,
    severity_name:   r.severityName,
    interface_name:  r.interfaceName,
    instance_name:   r.instanceName,
    message:         r.message,
    count:           r.count,
    create_date:     r.createDate,
    modify_date:     r.modifyDate,
    end_date:        r.endDate,
    is_display:      r.isDisplay,
  }));
}


async function getIssueSummary({ device_id, site_id } = {}) {
  // dashboard/issue-status-today: deviceIdList, siteId 필터 지원
  const params = {};
  if (device_id != null) params.deviceIdList = device_id;
  if (site_id != null)   params.siteId = site_id;

  const data = await api.get('/xv3/api/dashboard/issue-status-today', params);
  const arr = Array.isArray(data) ? data : (data ? [data] : []);
  const total = arr.reduce((s, r) => s + (Number(r.count) || 0), 0);
  return { total_active: total, by_severity: arr };
}

async function listIssueTypes() {
  return api.get('/xv3/api/issue-type-list');
}

async function listIssueSeverities() {
  return api.get('/xv3/api/issue-severity-list');
}

// ──────────────────────────────────────────────
// 사이트 / 그룹 / 사용자
// ──────────────────────────────────────────────

async function listSites() {
  return api.get('/xv3/api/sites', { disabled: false });
}

async function listDeviceGroups({ site_id, name } = {}) {
  // /xv3/api/device-group/{siteId} 형태만 지원 → site_id 없으면 전체 사이트 순회
  let groups = [];
  if (site_id != null) {
    groups = extractItems(await api.get(`/xv3/api/device-group/${site_id}`));
  } else {
    const sites = await api.get('/xv3/api/sites');
    const siteArr = extractItems(sites);
    const results = await Promise.all(
      siteArr.map(s => api.get(`/xv3/api/device-group/${s.id}`).then(d => extractItems(d)).catch(() => []))
    );
    groups = results.flat();
  }
  if (name) groups = groups.filter(g => g.name?.includes(name));

  return groups.map(g => ({
    id:           g.id,
    site_id:      g.siteId,
    site_name:    g.siteName,
    name:         g.name,
    description:  g.description,
    disabled:     g.disabled,
    device_count: g.deviceCount,
  }));
}

async function getDeviceGroupMembers({ group_id } = {}) {
  if (!group_id) throw new Error('group_id는 필수입니다.');
  const data = await api.get(`/xv3/api/device-group-mapping/${group_id}`, { groupId: group_id });
  return extractItems(data).map(m => ({
    id:          m.id,
    group_id:    m.groupId ?? group_id,
    device_id:   m.deviceId,
    device_name: m.deviceName,
    device_ip:   m.deviceIp,
    vendor:      m.vendor,
    model:       m.model,
    disabled:    m.disabled,
  }));
}

async function listUsers({ site_id, role_type, group_id, limit = 100 } = {}) {
  // /xv3/api/users/{siteId} 형태만 지원 → site_id 없으면 전체 사이트 순회
  let arr = [];
  if (site_id != null) {
    arr = extractItems(await api.get(`/xv3/api/users/${site_id}`));
  } else {
    const sites = await api.get('/xv3/api/sites');
    const siteArr = extractItems(sites);
    const results = await Promise.all(
      siteArr.map(s => api.get(`/xv3/api/users/${s.id}`).then(d => extractItems(d)).catch(() => []))
    );
    arr = results.flat();
  }
  if (role_type)  arr = arr.filter(u => u.roleType === role_type);
  if (group_id)   arr = arr.filter(u => u.groupId === group_id);

  return arr.map(u => ({
    id:            u.id,
    site_id:       u.siteId,
    site_name:     u.siteName,
    user_id:       u.userId,
    name:          u.name,
    role_type:     u.roleType,
    is_master:     u.isMaster,
    group_name:    u.groupName,
    dept_name:     u.deptName,
    position_name: u.positionName,
    phone:         u.phone,
    mobile:        u.mobile,
    email:         u.email,
    notification:  u.notification,
    create_date:   u.createDate,
    modify_date:   u.modifyDate,
  }));
}

// ──────────────────────────────────────────────
// 토폴로지
// ──────────────────────────────────────────────

async function listTopologyMaps({ site_id } = {}) {
  const params = {};
  if (site_id != null) params.siteId = site_id;
  try {
    const data = await api.get('/xv3/api/topology', params);
    const arr = Array.isArray(data) ? data : (data ? [data] : []);
    if (arr.length > 0) return arr;
  } catch (_) {}

  // 백엔드 GET /topology NPE 발생 시 sites 목록 기반 가상 토폴로지 맵 목록 제공
  const sites = await listSites().catch(() => []);
  return sites.map(s => ({
    id: s.id,
    map_id: s.id,
    name: `${s.name} 토폴로지`,
    siteId: s.id,
    siteName: s.name,
    description: s.description || `${s.name} 기본 토폴로지 맵`,
  }));
}

async function getTopologyNodes({ map_id, site_id, device_id, ip, name } = {}) {
  let targetSiteId = site_id;
  if (targetSiteId == null && map_id != null) {
    const maps = await listTopologyMaps();
    const target = maps.find(m => m.id === map_id);
    if (target) targetSiteId = target.siteId;
  }
  if (targetSiteId == null) targetSiteId = 1;

  const data = await api.get('/xv3/api/topology/xy', { siteId: targetSiteId });
  let nodes = data?.topologyData?.nodes ?? [];

  if (ip || name || device_id) {
    const targetDevId = await resolveDeviceId({ device_id, ip, name }).catch(() => null);
    if (targetDevId != null) {
      nodes = nodes.filter(n => n.id === targetDevId || n.device_id === targetDevId || n.ip === ip);
    }
  }

  return nodes.map(n => ({
    id:          n.node_id ?? n.id,
    map_id:      n.map_id ?? map_id ?? targetSiteId,
    device_id:   n.id,
    device_name: n.name,
    device_ip:   n.ip,
    icon_type:   n.icon_type,
    x:           n.x,
    y:           n.y,
    description: n.description,
    site_id:     n.site_id ?? targetSiteId,
  }));
}

async function getTopologyLinks({ map_id, site_id, device_id, ip, name } = {}) {
  let targetSiteId = site_id;
  if (targetSiteId == null && map_id != null) {
    const maps = await listTopologyMaps();
    const target = maps.find(m => m.id === map_id);
    if (target) targetSiteId = target.siteId;
  }
  if (targetSiteId == null) targetSiteId = 1;

  const data = await api.get('/xv3/api/topology/xy', { siteId: targetSiteId });
  let links = data?.topologyData?.links ?? [];

  if (ip || name || device_id) {
    const targetDevId = await resolveDeviceId({ device_id, ip, name }).catch(() => null);
    if (targetDevId != null) {
      links = links.filter(l => l.source === targetDevId || l.target === targetDevId);
    }
  }

  return links.map(l => ({
    id:        l.id,
    site_id:   l.site_id ?? targetSiteId,
    source:    l.source,
    target:    l.target,
    thickness: l.thickness,
  }));
}

// ──────────────────────────────────────────────
// 수집기 / 설정 / 기타
// ──────────────────────────────────────────────

async function listCollectors() {
  return api.get('/xv3/api/collector-all');
}

async function getDeviceConfig({ device_id, ip, name } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  return api.get(`/xv3/api/config-data/${device_id}`);
}

async function getConfigHistory({ device_id, ip, name, limit = 20 } = {}) {
  device_id = await resolveDeviceId({ device_id, ip, name });
  const data = await api.get('/xv3/api/config-backup-history', { deviceId: device_id, size: limit });
  return extractItems(data);
}

async function listDeviceTypes() {
  return api.get('/xv3/api/device-type');
}

async function getDeviceStatusSummary({ site_id } = {}) {
  const params = {};
  if (site_id != null) params.siteIdList = site_id;
  const data = await api.get('/xv3/api/dashboard/status-panel', params);
  return (Array.isArray(data) ? data : []).map(s => ({
    site_id:         s.siteId,
    site_name:       s.name,
    total:           s.devCnt,
    up:              s.ohtCnt,
    critical_issues: s.criCnt,
    pending_issues:  s.penbCnt,
    disabled:        s.pdisCnt,
  }));
}

async function listSnmpTemplates({ site_id } = {}) {
  const data = await api.get('/xv3/api/snmp-template', { size: 1000 });
  let arr = extractItems(data);
  if (site_id != null) arr = arr.filter(t => t.siteId === site_id);
  return arr.map(t => ({
    id:             t.id,
    site_id:        t.siteId,
    name:           t.name,
    snmp_version:   t.snmpVersion,
    security_level: t.securityLevel,
    user_name:      t.userName,
    auth_protocol:  t.authProtocol,
    timeout:        t.timeout,
    description:    t.description,
  }));
}

async function getSystemSettings({ site_id } = {}) {
  if (site_id == null) throw new Error('site_id는 필수입니다.');
  return api.get(`/xv3/api/system-setting/${site_id}`);
}

module.exports = {
  getIssueSummary,
  listDevices,
  getDevice,
  getDeviceInterfaces,
  listDeviceInterfaceSummary,
  getDeviceIpAddresses,
  getDeviceCamTable,
  searchByIp,
  listAlarms,
  listIssues,
  listIssueTypes,
  listIssueSeverities,
  listSites,
  listDeviceGroups,
  getDeviceGroupMembers,
  listUsers,
  listTopologyMaps,
  getTopologyNodes,
  getTopologyLinks,
  listCollectors,
  getDeviceConfig,
  getConfigHistory,
  listDeviceTypes,
  getDeviceStatusSummary,
  listSnmpTemplates,
  getSystemSettings,
};
