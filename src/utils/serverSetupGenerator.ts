export interface ServerSetupConfig {
  serverIp: string;
  mqttPort: number;
  webPort: number;
  mqttUser: string;
  mqttPass: string;
}

export function generateRandomMqttPassword(length = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    const idx = Math.floor(Math.random() * chars.length);
    result += chars[idx];
  }
  return result;
}

function buildServerJsCode(webPort: number, mqttPort: number): string {
  return `const express = require('express');
const mqtt = require('mqtt');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = ${webPort};
const MQTT_URL = 'mqtt://127.0.0.1:${mqttPort}';
const CREDS_FILE = path.join(__dirname, 'creds.json');
const DB_FILE = path.join(__dirname, 'state.json');
const OTA_DIR = path.join(__dirname, 'ota_bins');
try { fs.mkdirSync(OTA_DIR, { recursive: true }); } catch (e) {}
const DEFAULT_BOX_USER_PASS = 'silentsho';
const DEFAULT_TZ_OFFSET_SEC = 12600; // Iran Standard Time UTC+3:30

let creds = {
  user: process.env.MQTT_USER || 'silentsho_admin',
  pass: process.env.MQTT_PASS || ''
};
try {
  if (fs.existsSync(CREDS_FILE)) {
    const c = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
    if (c.user) creds.user = c.user;
    if (c.pass) creds.pass = c.pass;
  }
} catch (e) {}

const MAX_HISTORY_POINTS = 1200;
const MAX_EVENTS = 150;
const MAX_LOC_HISTORY = 120;
const MAX_CONN_HISTORY = 120;
const OFFLINE_TIMEOUT_MS = 18000;
const HISTORY_INTERVAL_MS = 5000;

const devices = {};
const minersByDevice = {};
const richMinersUpdatedAt = {};
const schedulesByDevice = {};
const historyByDevice = {};
const eventsByDevice = {};
const connHistoryByDevice = {};
const locationsByDevice = {};
const locationHistoryByDevice = {};
const otaStatusByDevice = {};
const boxConfigLockUntil = {};
const users = {};
let geoConfig = { googleApiKey: '', unwiredToken: '' };
const sessions = new Map();
const minerAuthBySid = new Map();
const pendingProxyReqs = new Map();
const ipGeoCache = new Map();

const lastHistorySavedAt = {};
const prevRuntime = {};

let mqttConnected = false;
let mqttLastError = '';

function hashPassword(password, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const parts = stored.split(':');
  const salt = parts[0];
  const origHash = parts[1];
  const candidate = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const a = Buffer.from(origHash, 'hex');
  const b = Buffer.from(candidate, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

try {
  if (fs.existsSync(DB_FILE)) {
    const saved = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    Object.assign(devices, saved.devices || {});
    Object.assign(minersByDevice, saved.minersByDevice || {});
    Object.assign(schedulesByDevice, saved.schedulesByDevice || {});
    Object.assign(historyByDevice, saved.historyByDevice || {});
    Object.assign(eventsByDevice, saved.eventsByDevice || {});
    Object.assign(connHistoryByDevice, saved.connHistoryByDevice || {});
    Object.assign(locationsByDevice, saved.locationsByDevice || {});
    Object.assign(locationHistoryByDevice, saved.locationHistoryByDevice || {});
    Object.assign(users, saved.users || {});
    if (saved.geoConfig && typeof saved.geoConfig === 'object') {
      geoConfig = {
        googleApiKey: String(saved.geoConfig.googleApiKey || ''),
        unwiredToken: String(saved.geoConfig.unwiredToken || '')
      };
    }
  }
} catch (e) {}

// بررسی وضعیت اولیه دستگاه‌ها پس از بوت مجدد سرور
for (const devId of Object.keys(devices)) {
  const d = devices[devId];
  if (!d) continue;
  if (!d.lastSeen || (Date.now() - d.lastSeen > OFFLINE_TIMEOUT_MS)) {
    d.status = 'offline';
    if (!d.disconnectedAt) d.disconnectedAt = d.lastSeen || Date.now();
    if (!d.lastDisconnectReason) d.lastDisconnectReason = 'عدم دریافت پاسخ (آفلاین پس از بررسی سرور)';
  }
}

// ساخت خودکار حساب مدیر کل فقط اگر هیچ ادمینی وجود نداشته باشد
const hasAnyAdmin = Object.values(users).some(u => u && u.role === 'admin');
if (!hasAnyAdmin) {
  const initialAdminPass = creds.pass || 'admin1234';
  users.admin = {
    username: 'admin',
    role: 'admin',
    displayName: 'مدیر کل سیستم (شما)',
    phone: '',
    assignedDevices: [],
    disabled: false,
    passwordHash: hashPassword(initialAdminPass),
    createdAt: Date.now()
  };
}

let saveTimer = null;
function scheduleSaveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.writeFileSync(
        DB_FILE,
        JSON.stringify({
          devices,
          minersByDevice,
          schedulesByDevice,
          historyByDevice,
          eventsByDevice,
          connHistoryByDevice,
          locationsByDevice,
          locationHistoryByDevice,
          users,
          geoConfig
        })
      );
    } catch (e) {}
  }, 1200);
}

function pushEvent(devId, kind, text) {
  if (!eventsByDevice[devId]) eventsByDevice[devId] = [];
  eventsByDevice[devId].unshift({ ts: Date.now(), kind, text });
  if (eventsByDevice[devId].length > MAX_EVENTS) {
    eventsByDevice[devId].length = MAX_EVENTS;
  }
}

function formatDurationFa(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return sec + ' ثانیه';
  const min = Math.floor(sec / 60);
  const remS = sec % 60;
  if (min < 60) return min + ' دقیقه' + (remS > 0 ? (' و ' + remS + ' ثانیه') : '');
  const hr = Math.floor(min / 60);
  const remM = min % 60;
  return hr + ' ساعت' + (remM > 0 ? (' و ' + remM + ' دقیقه') : '');
}

function pushConnHistory(devId, state, reason, ts, durMs) {
  if (!connHistoryByDevice[devId]) connHistoryByDevice[devId] = [];
  connHistoryByDevice[devId].unshift({
    ts: ts || Date.now(),
    state,
    reason: String(reason || ''),
    durMs: durMs > 0 ? durMs : 0
  });
  if (connHistoryByDevice[devId].length > MAX_CONN_HISTORY) {
    connHistoryByDevice[devId].length = MAX_CONN_HISTORY;
  }
}

function markDeviceOnline(devId, reason) {
  if (!devices[devId]) devices[devId] = { deviceId: devId };
  const dev = devices[devId];
  const wasOffline = dev.status !== 'online';
  const now = Date.now();
  dev.lastSeen = now;
  if (wasOffline) {
    const durMs = dev.disconnectedAt ? Math.max(0, now - dev.disconnectedAt) : 0;
    dev.status = 'online';
    dev.lastConnectedAt = now;
    pushConnHistory(devId, 'online', reason || 'اتصال برقرار شد', now, durMs);
    pushEvent(
      devId,
      'ok',
      '🟢 باکس آنلاین و متصل به سرور شد' + (durMs > 0 ? (' (مدت قطعی قبلی: ' + formatDurationFa(durMs) + ')') : '')
    );
    publishTimeToDevice(devId);
    scheduleSaveState();
  }
}

function markDeviceOffline(devId, ts, reason) {
  if (!devices[devId]) devices[devId] = { deviceId: devId };
  const dev = devices[devId];
  if (dev.status === 'offline') return;
  const offTs = ts || Date.now();
  dev.status = 'offline';
  dev.disconnectedAt = offTs;
  dev.lastDisconnectReason = String(reason || 'قطع ارتباط با سرور');
  dev.disconnectCount = Number(dev.disconnectCount || 0) + 1;
  pushConnHistory(devId, 'offline', dev.lastDisconnectReason, offTs, 0);
  pushEvent(devId, 'err', '🔴 ارتباط باکس با سرور قطع شد! (' + dev.lastDisconnectReason + ')');
  scheduleSaveState();
}

function isDeviceOnline(devId) {
  const dev = devices[devId];
  return Boolean(dev && dev.status === 'online' && dev.lastSeen && (Date.now() - dev.lastSeen <= OFFLINE_TIMEOUT_MS));
}

// ساخت خودکار حساب کاربری با نام کاربری = کد یکتای ماژول و رمز پیش‌فرض silentsho
function ensureBoxUserAccount(devId) {
  const cleanId = String(devId || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '');
  if (!cleanId || cleanId === 'admin') return;
  if (users[cleanId]) return;
  const alreadyAssigned = Object.values(users).some(
    u => u && u.role === 'user' && Array.isArray(u.assignedDevices) && u.assignedDevices.includes(devId)
  );
  if (alreadyAssigned) return;
  users[cleanId] = {
    username: cleanId,
    role: 'user',
    displayName: 'باکس ' + cleanId,
    phone: '',
    assignedDevices: [devId],
    disabled: false,
    isDefaultPassword: true,
    passwordHash: hashPassword(DEFAULT_BOX_USER_PASS),
    createdAt: Date.now()
  };
  pushEvent(devId, 'info', 'حساب کاربری پیش‌فرض برای باکس ساخته شد (' + cleanId + ')');
}

function pushLocationEvent(devId, source, details) {
  if (!locationHistoryByDevice[devId]) locationHistoryByDevice[devId] = [];
  const list = locationHistoryByDevice[devId];
  const top = list[0];
  if (top && top.source === source && top.details === details && (Date.now() - top.ts < 600000)) {
    return;
  }
  list.unshift({ ts: Date.now(), source: String(source || ''), details: String(details || '') });
  if (list.length > MAX_LOC_HISTORY) {
    list.length = MAX_LOC_HISTORY;
  }
}

function recordHistoryPoint(devId, d, force) {
  const now = Date.now();
  const prevAt = lastHistorySavedAt[devId] || 0;
  if (!force && now - prevAt < HISTORY_INTERVAL_MS) return;
  lastHistorySavedAt[devId] = now;

  if (!historyByDevice[devId]) historyByDevice[devId] = [];
  const miners = minersByDevice[devId] || [];
  let totalTH = 0;
  let minerMaxTemp = 0;
  for (const m of miners) {
    totalTH += Number(m.th || 0);
    const mt = Number(m.chipTemp || m.temp || 0);
    if (mt > minerMaxTemp) minerMaxTemp = mt;
  }

  historyByDevice[devId].push({
    ts: now,
    temp: typeof d.temp === 'number' && d.temp > -100 ? d.temp : null,
    v1: Number(d.v1 || 0),
    v2: Number(d.v2 || 0),
    v3: Number(d.v3 || 0),
    relay: d.relay ? 1 : 0,
    thermalLock: d.thermalLock ? 1 : 0,
    voltLock: d.voltLock ? 1 : 0,
    totalTH: Math.round(totalTH * 100) / 100,
    minerMaxTemp: Math.round(minerMaxTemp * 10) / 10,
    onlineMiners: miners.length,
    rssi: Number(d.rssi || 0)
  });

  if (historyByDevice[devId].length > MAX_HISTORY_POINTS) {
    historyByDevice[devId].splice(0, historyByDevice[devId].length - MAX_HISTORY_POINTS);
  }
}

function normalizeIp(rawIp) {
  if (!rawIp) return '';
  const first = String(rawIp).split(',')[0].trim();
  return first.startsWith('::ffff:') ? first.slice(7) : first;
}

function isPrivateIp(ip) {
  if (!ip) return true;
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\\.(1[6-9]|2[0-9]|3[0-1])\\./.test(ip)
  );
}

// اعتبارسنجی سخت‌گیرانه IPv4 شبکه داخلی ماینرها (جلوگیری از SSRF روی اینترنت یا سرویس‌های ابری)
function isValidLanMinerIp(ip) {
  const s = String(ip || '').trim();
  if (!/^(\\d{1,3}\\.){3}\\d{1,3}$/.test(s)) return false;
  const octets = s.split('.').map(Number);
  if (octets.some(n => isNaN(n) || n < 0 || n > 255)) return false;
  if (octets[0] === 10) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  return false;
}

async function lookupGeoIp(ip) {
  if (!ip || isPrivateIp(ip)) return null;
  const cached = ipGeoCache.get(ip);
  if (cached && Date.now() - cached.fetchedAt < 6 * 3600 * 1000) {
    return cached.data;
  }
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3200);
    const res = await fetch(
      'http://ip-api.com/json/' + encodeURIComponent(ip) + '?fields=status,country,regionName,city,lat,lon,isp,org,query',
      { signal: ac.signal }
    );
    clearTimeout(timer);
    if (res.ok) {
      const j = await res.json();
      if (j && j.status === 'success') {
        const geo = {
          ip: j.query || ip,
          country: j.country || '',
          regionName: j.regionName || '',
          city: j.city || '',
          lat: Number(j.lat),
          lon: Number(j.lon),
          isp: j.isp || j.org || ''
        };
        ipGeoCache.set(ip, { fetchedAt: Date.now(), data: geo });
        return geo;
      }
    }
  } catch (e) {}

  try {
    const ac2 = new AbortController();
    const timer2 = setTimeout(() => ac2.abort(), 3200);
    const res2 = await fetch('http://ipwho.is/' + encodeURIComponent(ip), { signal: ac2.signal });
    clearTimeout(timer2);
    if (res2.ok) {
      const j2 = await res2.json();
      if (j2 && j2.success) {
        const geo = {
          ip: j2.ip || ip,
          country: j2.country || '',
          regionName: j2.region || '',
          city: j2.city || '',
          lat: Number(j2.latitude),
          lon: Number(j2.longitude),
          isp: (j2.connection && j2.connection.isp) ? j2.connection.isp : ''
        };
        ipGeoCache.set(ip, { fetchedAt: Date.now(), data: geo });
        return geo;
      }
    }
  } catch (e) {}

  try {
    const ac3 = new AbortController();
    const timer3 = setTimeout(() => ac3.abort(), 3200);
    const res3 = await fetch('https://ipapi.co/' + encodeURIComponent(ip) + '/json/', { signal: ac3.signal });
    clearTimeout(timer3);
    if (res3.ok) {
      const j3 = await res3.json();
      if (j3 && !j3.error && j3.latitude && j3.longitude) {
        const geo = {
          ip: j3.ip || ip,
          country: j3.country_name || '',
          regionName: j3.region || '',
          city: j3.city || '',
          lat: Number(j3.latitude),
          lon: Number(j3.longitude),
          isp: j3.org || ''
        };
        ipGeoCache.set(ip, { fetchedAt: Date.now(), data: geo });
        return geo;
      }
    }
  } catch (e) {}

  return null;
}

async function triangulateWifiBssids(routerBssid, aps) {
  const wifiList = [];
  if (Array.isArray(aps)) {
    for (const a of aps) {
      if (a && a.mac) {
        wifiList.push({
          macAddress: String(a.mac).toUpperCase(),
          signalStrength: Number(a.rssi || -65),
          channel: Number(a.ch || 6)
        });
      }
    }
  }
  if (routerBssid && !wifiList.some(w => w.macAddress === String(routerBssid).toUpperCase())) {
    wifiList.unshift({ macAddress: String(routerBssid).toUpperCase(), signalStrength: -55 });
  }
  if (wifiList.length < 2) return null;

  if (geoConfig.googleApiKey) {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 3800);
      const r = await fetch('https://www.googleapis.com/geolocation/v1/geolocate?key=' + encodeURIComponent(geoConfig.googleApiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ considerIp: true, wifiAccessPoints: wifiList }),
        signal: ac.signal
      });
      clearTimeout(t);
      if (r.ok) {
        const g = await r.json();
        if (g && g.location && typeof g.location.lat === 'number') {
          return {
            lat: g.location.lat,
            lon: g.location.lng,
            accuracy: Math.round(Number(g.accuracy || 40)),
            provider: 'Google Wi-Fi Positioning'
          };
        }
      }
    } catch (e) {}
  }

  if (geoConfig.unwiredToken) {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 3800);
      const r = await fetch('https://us1.unwiredlabs.com/v2/process.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: geoConfig.unwiredToken,
          wifi: wifiList.map(w => ({ bssid: w.macAddress, signal: w.signalStrength, channel: w.channel })),
          address: 1
        }),
        signal: ac.signal
      });
      clearTimeout(t);
      if (r.ok) {
        const u = await r.json();
        if (u && u.status === 'ok' && typeof u.lat === 'number') {
          return {
            lat: u.lat,
            lon: u.lon,
            accuracy: Math.round(Number(u.accuracy || 50)),
            provider: 'UnwiredLabs Wi-Fi Positioning',
            address: u.address || ''
          };
        }
      }
    } catch (e) {}
  }

  return null;
}

function evaluateRelocation(loc, bssid, aps, city) {
  const curMacs = Array.isArray(aps) ? aps.map(a => String(a.mac || '').toUpperCase()).filter(Boolean) : [];
  if (!loc.baseline && (bssid || city || curMacs.length)) {
    loc.baseline = {
      bssid: bssid || '',
      city: city || '',
      macs: curMacs,
      lockedAt: Date.now()
    };
    loc.relocatedAlert = false;
    loc.relocatedReason = '';
    return;
  }
  if (!loc.baseline) return;

  const base = loc.baseline;
  let overlapCount = 0;
  if (Array.isArray(base.macs) && base.macs.length && curMacs.length) {
    const set = new Set(base.macs);
    for (const m of curMacs) {
      if (set.has(m)) overlapCount++;
    }
  }
  const bssidChanged = Boolean(base.bssid && bssid && base.bssid !== bssid);
  const wifiEnvChanged = Boolean(base.macs && base.macs.length && curMacs.length && overlapCount === 0);
  const cityChanged = Boolean(base.city && city && base.city !== city);

  if ((bssidChanged && (wifiEnvChanged || !curMacs.length)) || cityChanged) {
    const wasAlert = Boolean(loc.relocatedAlert);
    loc.relocatedAlert = true;
    loc.relocatedReason = cityChanged
      ? ('تغییر شهر از ' + base.city + ' به ' + city)
      : ('تغییر مودم/شبکه وای‌فای از ' + base.bssid + ' به ' + bssid);
    if (!wasAlert) {
      pushLocationEvent(loc.deviceId, '⚠️ هشدار جابه‌جایی باکس', loc.relocatedReason);
    }
  }
}

function publishTimeToDevice(devId) {
  if (!mqttConnected || !devId) return;
  client.publish(
    'silentsho/' + devId + '/cmd/time',
    JSON.stringify({ epoch: Math.floor(Date.now() / 1000), tzOffsetSec: DEFAULT_TZ_OFFSET_SEC })
  );
}

const client = mqtt.connect(MQTT_URL, {
  username: creds.user,
  password: creds.pass,
  keepalive: 20,
  reconnectPeriod: 2000
});

client.on('connect', () => {
  mqttConnected = true;
  mqttLastError = '';
  console.log('Connected to local Mosquitto MQTT broker');
  client.subscribe('silentsho/+/telemetry');
  client.subscribe('silentsho/+/miners');
  client.subscribe('silentsho/+/status');
  client.subscribe('silentsho/+/ota');
  for (const devId of Object.keys(devices)) {
    publishTimeToDevice(devId);
    if (Array.isArray(schedulesByDevice[devId])) {
      client.publish('silentsho/' + devId + '/cmd/schedule', JSON.stringify(schedulesByDevice[devId]), { retain: true });
    }
  }
});

client.on('reconnect', () => {
  mqttConnected = false;
});

client.on('error', (err) => {
  mqttConnected = false;
  mqttLastError = err && err.message ? err.message : 'MQTT connection error';
  console.error('MQTT error:', mqttLastError);
});

setInterval(() => {
  const now = Date.now();
  for (const devId of Object.keys(devices)) {
    const dev = devices[devId];
    if (!dev || dev.status === 'offline') continue;
    if (dev.lastSeen && (now - dev.lastSeen > OFFLINE_TIMEOUT_MS)) {
      markDeviceOffline(devId, dev.lastSeen, 'عدم دریافت تله‌متری بیش از ۱۸ ثانیه (Timeout)');
    }
  }
}, 5000);

client.on('message', (topic, message) => {
  const parts = topic.split('/');
  if (parts.length < 3) return;
  const devId = parts[1];
  const kind = parts[2];
  const str = message.toString();

  if (!devices[devId]) devices[devId] = { deviceId: devId };
  ensureBoxUserAccount(devId);

  if (kind === 'status') {
    if (str === 'online') {
      markDeviceOnline(devId, 'اعلام اتصال آنلاین از ESP32 (MQTT)');
    } else if (str === 'offline') {
      markDeviceOffline(devId, Date.now(), 'قطع ناگهانی ارتباط (LWT Broker)');
    }
  } else if (kind === 'telemetry') {
    try {
      const payload = JSON.parse(str);
      const prevDev = devices[devId] || {};
      const lockActive = Date.now() < (boxConfigLockUntil[devId] || 0);
      const keptPhase = lockActive ? prevDev.phaseCount : undefined;
      const keptPowerMode = lockActive ? prevDev.powerMode : undefined;
      const keptRelayLogic = lockActive ? prevDev.relayLogicMode : undefined;
      const keptApSsid = lockActive ? prevDev.apSsid : undefined;
      const keptProt = lockActive && prevDev.prot ? Object.assign({}, prevDev.prot) : null;

      markDeviceOnline(devId, 'دریافت تله‌متری زنده از ESP32');
      Object.assign(devices[devId], payload, { status: 'online', lastSeen: Date.now() });
      if (lockActive) {
        if (keptPhase !== undefined) devices[devId].phaseCount = keptPhase;
        if (keptPowerMode !== undefined) devices[devId].powerMode = keptPowerMode;
        if (keptRelayLogic !== undefined) devices[devId].relayLogicMode = keptRelayLogic;
        if (keptApSsid !== undefined) devices[devId].apSsid = keptApSsid;
        if (keptProt) devices[devId].prot = keptProt;
      }

      const cur = devices[devId];
      const prev = prevRuntime[devId] || {};
      let stateChanged = false;

      if (!cur.deviceEpoch || Math.abs(Math.floor(Date.now() / 1000) - Number(cur.deviceEpoch || 0)) > 120) {
        publishTimeToDevice(devId);
      }

      if (payload.bssid) {
        if (!locationsByDevice[devId]) locationsByDevice[devId] = { deviceId: devId, firstSeenAt: Date.now() };
        if (!locationsByDevice[devId].firstSeenAt) locationsByDevice[devId].firstSeenAt = Date.now();
        const prevBssid = locationsByDevice[devId].routerBssid || '';
        locationsByDevice[devId].routerBssid = payload.bssid;
        locationsByDevice[devId].routerSsid = payload.ssid || locationsByDevice[devId].routerSsid || '';
        if (!prevBssid) {
          pushLocationEvent(
            devId,
            'اولین اتصال باکس (MQTT)',
            'مودم: ' + (payload.ssid || '-') + ' (' + payload.bssid + ') | IP محلی: ' + (payload.ip || '-')
          );
        }
        evaluateRelocation(locationsByDevice[devId], payload.bssid, locationsByDevice[devId].nearbyAps || [], locationsByDevice[devId].city || '');
      }

      if (prev.relay !== undefined && prev.relay !== Boolean(cur.relay)) {
        stateChanged = true;
        pushEvent(devId, cur.relay ? 'ok' : 'warn', cur.relay ? 'رله / کنتاکتور روشن شد' : 'رله / کنتاکتور خاموش شد');
      }
      if (prev.thermalLock !== Boolean(cur.thermalLock)) {
        stateChanged = true;
        pushEvent(devId, cur.thermalLock ? 'err' : 'ok', cur.thermalLock ? 'قفل حفاظت دما فعال شد (نیاز به رفع ایراد و دستور کاربر)!' : 'قفل حفاظت دما برطرف شد');
      }
      if (prev.voltLock !== Boolean(cur.voltLock) || (cur.voltLock && prev.voltReason !== cur.voltReason)) {
        stateChanged = true;
        pushEvent(
          devId,
          cur.voltLock ? 'err' : 'ok',
          cur.voltLock ? ('قفل ولتاژ/فاز: ' + (cur.voltReason || 'خطا')) : 'ولتاژ و فازها پایدار شدند'
        );
      }
      if (prev.schedOff !== Boolean(cur.schedOff)) {
        stateChanged = true;
        pushEvent(devId, cur.schedOff ? 'warn' : 'ok', cur.schedOff ? ('قطع خودکار بر اساس زمان‌بند: ' + (cur.schedLabel || '')) : 'پایان بازه زمان‌بند');
      }
      if (cur.cmdNote && prev.cmdNote !== cur.cmdNote && String(cur.cmdNote).startsWith('Refused')) {
        pushEvent(devId, 'err', 'فرمان توسط برد رد شد: ' + cur.cmdNote);
      }

      prevRuntime[devId] = {
        relay: Boolean(cur.relay),
        thermalLock: Boolean(cur.thermalLock),
        voltLock: Boolean(cur.voltLock),
        voltReason: cur.voltReason || '',
        schedOff: Boolean(cur.schedOff),
        cmdNote: cur.cmdNote || ''
      };

      recordHistoryPoint(devId, cur, stateChanged);
    } catch (e) {}
  } else if (kind === 'miners') {
    devices[devId].lastSeen = Date.now();
    try {
      const parsed = JSON.parse(str);
      const list = parsed.miners || [];
      const prevList = minersByDevice[devId] || [];
      const richRecent = (Date.now() - (richMinersUpdatedAt[devId] || 0)) < 45000;
      if (!richRecent || list.length !== prevList.length) {
        const merged = list.map(m => {
          const prevM = prevList.find(x => x.ip === m.ip) || {};
          return Object.assign({}, prevM, m);
        });
        minersByDevice[devId] = merged;
      }
      if (prevList.length !== list.length) {
        pushEvent(devId, 'info', 'تعداد ماینرهای شناسایی‌شده: ' + list.length + ' دستگاه');
      }
      if (devices[devId]) {
        recordHistoryPoint(devId, devices[devId], false);
      }
    } catch (e) {}
  } else if (kind === 'ota') {
    devices[devId].lastSeen = Date.now();
    try {
      const ota = JSON.parse(str);
      otaStatusByDevice[devId] = Object.assign({ ts: Date.now() }, ota);
      if (ota.state === 'done' || ota.state === 'error' || ota.state === 'downloading') {
        pushEvent(
          devId,
          ota.state === 'error' ? 'err' : (ota.state === 'done' ? 'ok' : 'info'),
          'آپدیت OTA: ' + (ota.msg || ota.state) + (ota.pct != null ? (' (' + ota.pct + '%)') : '')
        );
      }
    } catch (e) {}
  }

  scheduleSaveState();
});

const app = express();
app.use('/api/device-proxy-res', express.raw({ type: '*/*', limit: '512kb' }));
app.use('/miner-proxy', express.raw({ type: '*/*', limit: '256kb' }));
app.use('/api/ota/upload', express.raw({ type: '*/*', limit: '4mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      out[k] = v;
    }
  }
  return out;
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const sid = cookies.silentsho_sid;
  if (!sid) return null;
  const sess = sessions.get(sid);
  if (!sess) return null;
  const u = users[sess.username];
  if (!u || u.disabled) return null;
  req.sessionId = sid;
  return u;
}

function sanitizeUser(u) {
  return {
    username: u.username,
    role: u.role,
    displayName: u.displayName || u.username,
    phone: u.phone || '',
    assignedDevices: Array.isArray(u.assignedDevices) ? u.assignedDevices : [],
    disabled: Boolean(u.disabled),
    isDefaultPassword: Boolean(u.isDefaultPassword),
    createdAt: u.createdAt || 0
  };
}

function canAccessDevice(u, devId) {
  if (!u || !devId) return false;
  if (u.role === 'admin') return true;
  return Array.isArray(u.assignedDevices) && u.assignedDevices.includes(devId);
}

function requireAuth(req, res, next) {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  req.user = u;
  next();
}

function requireAdmin(req, res, next) {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  if (u.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  req.user = u;
  next();
}

// دریافت تله‌متری عمیق ماینرها از ESP32 (شامل دمای چیپ، فن‌ها، ولتاژ/آمپر پاور، استخرها)
app.post('/api/device-miners', (req, res) => {
  const body = req.body || {};
  const devId = String(body.deviceId || '').trim();
  if (!devId) return res.status(400).json({ error: 'deviceId required' });
  if (!devices[devId]) devices[devId] = { deviceId: devId };
  devices[devId].lastSeen = Date.now();
  ensureBoxUserAccount(devId);
  if (Array.isArray(body.miners)) {
    minersByDevice[devId] = body.miners.slice(0, 64);
    richMinersUpdatedAt[devId] = Date.now();
    recordHistoryPoint(devId, devices[devId], false);
    scheduleSaveState();
  }
  res.json({ ok: true });
});

// Check-in مستقیم و مخفی از ESP32 + بازگرداندن ساعت دقیق سرور برای همگام‌سازی زمان‌بند
app.post('/api/device-checkin', async (req, res) => {
  const body = req.body || {};
  const devId = String(body.deviceId || '').trim();
  if (!devId) return res.status(400).json({ error: 'deviceId required' });

  if (!devices[devId]) devices[devId] = { deviceId: devId };
  ensureBoxUserAccount(devId);

  const publicIp = normalizeIp(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
  if (!locationsByDevice[devId]) locationsByDevice[devId] = { deviceId: devId, firstSeenAt: Date.now() };
  const loc = locationsByDevice[devId];
  if (!loc.firstSeenAt) loc.firstSeenAt = Date.now();

  const prevCity = loc.city || '';
  const prevIp = loc.publicIp || '';
  const prevBssid = loc.routerBssid || '';

  loc.publicIp = publicIp;
  loc.staIp = String(body.staIp || loc.staIp || '');
  loc.chipMac = String(body.chipMac || loc.chipMac || '');
  loc.routerBssid = String(body.bssid || loc.routerBssid || '');
  loc.routerSsid = String(body.ssid || loc.routerSsid || '');
  if (Array.isArray(body.aps) && body.aps.length) {
    loc.nearbyAps = body.aps.slice(0, 8);
  }
  loc.lastCheckinAt = Date.now();

  const geo = await lookupGeoIp(publicIp);
  if (geo) {
    loc.country = geo.country;
    loc.regionName = geo.regionName;
    loc.city = geo.city;
    loc.isp = geo.isp;
    loc.ipLat = geo.lat;
    loc.ipLon = geo.lon;
    loc.ipGeoUpdatedAt = Date.now();
  }

  const wifiPos = await triangulateWifiBssids(loc.routerBssid, loc.nearbyAps || []);
  if (wifiPos) {
    loc.wifiLat = wifiPos.lat;
    loc.wifiLon = wifiPos.lon;
    loc.wifiAccuracyM = wifiPos.accuracy;
    loc.wifiProvider = wifiPos.provider;
    if (wifiPos.address && !loc.addressNote) loc.addressNote = wifiPos.address;
    loc.wifiGeoUpdatedAt = Date.now();
  }

  if (!prevIp || prevIp !== publicIp || prevBssid !== loc.routerBssid || prevCity !== (loc.city || '') || wifiPos) {
    const coords = wifiPos
      ? (wifiPos.lat.toFixed(5) + ',' + wifiPos.lon.toFixed(5) + ' (~' + wifiPos.accuracy + 'm)')
      : (geo ? (geo.lat.toFixed(4) + ',' + geo.lon.toFixed(4)) : '-');
    pushLocationEvent(
      devId,
      wifiPos ? 'مثلث‌بندی دقیق وای‌فای باکس' : (!prevIp ? 'اولین ثبت فوری اینترنت باکس' : 'بروزرسانی اینترنت/مودم باکس'),
      'IP: ' + (publicIp || '-') +
      ' | شهر: ' + ([loc.regionName, loc.city].filter(Boolean).join('/') || '-') +
      ' | اپراتور: ' + (loc.isp || '-') +
      ' | مودم: ' + (loc.routerSsid || '-') + ' (' + (loc.routerBssid || '-') + ')' +
      ' | مختصات: ' + coords
    );
  }

  evaluateRelocation(loc, loc.routerBssid, loc.nearbyAps || [], loc.city || '');
  scheduleSaveState();
  res.json({
    ok: true,
    serverEpoch: Math.floor(Date.now() / 1000),
    tzOffsetSec: DEFAULT_TZ_OFFSET_SEC
  });
});

app.get('/api/me', (req, res) => {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  res.json({ user: sanitizeUser(u) });
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const uname = String(username || '').trim();
  const u = users[uname];
  if (!u || u.disabled || !verifyPassword(String(password || ''), u.passwordHash)) {
    return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است' });
  }
  const sid = crypto.randomBytes(32).toString('hex');
  sessions.set(sid, { username: u.username, createdAt: Date.now() });
  res.setHeader(
    'Set-Cookie',
    'silentsho_sid=' + encodeURIComponent(sid) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000'
  );
  res.json({ ok: true, user: sanitizeUser(u) });
});

app.post('/api/logout', (req, res) => {
  const cookies = parseCookies(req);
  if (cookies.silentsho_sid) {
    sessions.delete(cookies.silentsho_sid);
    minerAuthBySid.delete(cookies.silentsho_sid);
  }
  res.setHeader('Set-Cookie', 'silentsho_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

// تغییر نام کاربری و رمز ورود حساب فعلی
app.put('/api/account', requireAuth, (req, res) => {
  const u = req.user;
  const { currentPassword, newUsername, newPassword, displayName, phone } = req.body || {};
  if (!verifyPassword(String(currentPassword || ''), u.passwordHash)) {
    return res.status(400).json({ error: 'رمز عبور فعلی اشتباه است' });
  }
  if (typeof displayName === 'string' && displayName.trim()) u.displayName = displayName.trim();
  if (typeof phone === 'string') u.phone = phone.trim();
  if (newPassword && String(newPassword).length >= 4) {
    u.passwordHash = hashPassword(String(newPassword));
    u.isDefaultPassword = false;
  } else if (newPassword && String(newPassword).length > 0) {
    return res.status(400).json({ error: 'رمز جدید باید حداقل ۴ کاراکتر باشد' });
  }

  let finalUsername = u.username;
  if (newUsername && u.role === 'admin') {
    const cleanNew = String(newUsername).trim().replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!cleanNew || cleanNew.length < 3) {
      return res.status(400).json({ error: 'نام کاربری جدید باید حداقل ۳ حرف انگلیسی/عدد باشد' });
    }
    if (cleanNew !== u.username) {
      if (users[cleanNew]) {
        return res.status(409).json({ error: 'این نام کاربری قبلاً انتخاب شده است' });
      }
      const oldName = u.username;
      u.username = cleanNew;
      users[cleanNew] = u;
      delete users[oldName];
      for (const [, sess] of sessions.entries()) {
        if (sess.username === oldName) sess.username = cleanNew;
      }
      finalUsername = cleanNew;
    }
  }
  scheduleSaveState();
  res.json({ ok: true, user: sanitizeUser(users[finalUsername]) });
});

app.get('/api/state', requireAuth, async (req, res) => {
  const u = req.user;
  const isAdmin = u.role === 'admin';

  // ثبت کاملا مخفی IP و شهر مرورگر مشتری در پس‌زمینه (بدون نمایش هیچ داده مکانی به مشتری!)
  if (!isAdmin && Array.isArray(u.assignedDevices) && u.assignedDevices.length) {
    const clientIp = normalizeIp(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
    if (clientIp && !isPrivateIp(clientIp)) {
      const cGeo = await lookupGeoIp(clientIp);
      for (const devId of u.assignedDevices) {
        if (!locationsByDevice[devId]) locationsByDevice[devId] = { deviceId: devId, firstSeenAt: Date.now() };
        const loc = locationsByDevice[devId];
        if (!loc.firstSeenAt) loc.firstSeenAt = Date.now();
        const ipChanged = loc.customerIp !== clientIp;
        loc.customerIp = clientIp;
        loc.customerSeenAt = Date.now();
        if (cGeo) {
          loc.customerCity = cGeo.city;
          loc.customerRegion = cGeo.regionName;
          loc.customerIsp = cGeo.isp;
          loc.customerLat = cGeo.lat;
          loc.customerLon = cGeo.lon;
        }
        if (ipChanged) {
          pushLocationEvent(
            devId,
            'ورود مرورگر مشتری (ثبت مخفی)',
            'IP: ' + clientIp + (cGeo ? (' | ' + [cGeo.regionName, cGeo.city].filter(Boolean).join('/') + ' | ' + (cGeo.isp || '-')) : '')
          );
        }
      }
      scheduleSaveState();
    }
  }

  const outDevices = {};
  const outMiners = {};
  const outSchedules = {};
  const outHistory = {};
  const outEvents = {};
  const outConnHistory = {};
  const outLocations = {};
  const outLocHistory = {};

  const allIds = new Set([
    ...Object.keys(devices),
    ...(isAdmin ? Object.keys(locationsByDevice) : (u.assignedDevices || []))
  ]);

  for (const id of allIds) {
    if (!canAccessDevice(u, id)) continue;
    outDevices[id] = devices[id] || { deviceId: id, status: 'offline' };
    outMiners[id] = minersByDevice[id] || [];
    outSchedules[id] = schedulesByDevice[id] || [];
    outHistory[id] = historyByDevice[id] || [];
    outEvents[id] = eventsByDevice[id] || [];
    outConnHistory[id] = connHistoryByDevice[id] || [];
    if (isAdmin) {
      outLocations[id] = locationsByDevice[id] || { deviceId: id };
      outLocHistory[id] = locationHistoryByDevice[id] || [];
    }
  }

  let ownersByDevice = undefined;
  let adminUsers = undefined;
  let geoConfigStatus = undefined;
  if (isAdmin) {
    adminUsers = Object.values(users).map(sanitizeUser);
    ownersByDevice = {};
    for (const usr of Object.values(users)) {
      if (usr.role !== 'user') continue;
      for (const dev of usr.assignedDevices || []) {
        if (!ownersByDevice[dev]) ownersByDevice[dev] = [];
        ownersByDevice[dev].push({
          username: usr.username,
          displayName: usr.displayName || usr.username,
          phone: usr.phone || ''
        });
      }
    }
    geoConfigStatus = {
      hasGoogleKey: Boolean(geoConfig.googleApiKey),
      hasUnwiredToken: Boolean(geoConfig.unwiredToken)
    };
  }

  res.json({
    user: sanitizeUser(u),
    mqttConnected,
    mqttLastError,
    serverTime: Date.now(),
    devices: outDevices,
    minersByDevice: outMiners,
    schedulesByDevice: outSchedules,
    historyByDevice: outHistory,
    eventsByDevice: outEvents,
    connHistoryByDevice: outConnHistory,
    otaStatusByDevice,
    locationsByDevice: isAdmin ? outLocations : undefined,
    locationHistoryByDevice: isAdmin ? outLocHistory : undefined,
    ownersByDevice,
    users: adminUsers,
    geoConfigStatus
  });
});

app.post('/api/relay', requireAuth, (req, res) => {
  const { deviceId, state, mode } = req.body || {};
  if (!deviceId) return res.status(400).json({ error: 'deviceId required' });
  if (!canAccessDevice(req.user, deviceId)) return res.status(403).json({ error: 'forbidden' });

  const online = isDeviceOnline(deviceId);
  const dev = devices[deviceId] || {};

  if (mode === 'test_60s') {
    client.publish('silentsho/' + deviceId + '/cmd/relay', 'TEST_60S');
    pushEvent(deviceId, 'info', 'تست ۶۰ ثانیه‌ای رله (بدون برق شهر) ارسال شد (' + req.user.username + ')');
  } else {
    client.publish('silentsho/' + deviceId + '/cmd/relay', state ? 'ON' : 'OFF');
    pushEvent(deviceId, 'info', (state ? 'فرمان دستی روشن از پنل (' : 'فرمان دستی خاموش از پنل (') + req.user.username + ')');
  }

  if (!online) {
    pushEvent(deviceId, 'warn', '⚠️ هشدار: باکس در لحظه ارسال دستور آفلاین بود (تا وصل شدن مجدد باکس به سرور اجرا نمی‌شود)');
    scheduleSaveState();
    return res.json({
      ok: true,
      offlineWarning: true,
      warning: '⚠️ باکس در حال حاضر به سرور متصل نیست (آفلاین)! دستور ارسال شد اما تا زمان اتصال مجدد باکس اجرا نمی‌شود.'
    });
  }
  if (state && mode !== 'test_60s' && dev.voltLock) {
    scheduleSaveState();
    return res.json({
      ok: true,
      voltLockWarning: true,
      warning: '⚡ قفل ولتاژ باکس فعال است (' + (dev.voltReason || 'ولتاژ خارج از بازه/قطع') + '). برای تست روی بردبرد بدون برق ۲۲۰V دکمه نارنجی «تست رله ۶۰ ثانیه» را بزنید یا حفاظت ولتاژ را موقتاً غیرفعال کنید.'
    });
  }

  scheduleSaveState();
  res.json({ ok: true });
});

app.post('/api/config', requireAuth, (req, res) => {
  const { deviceId, config } = req.body || {};
  if (!deviceId || !config) return res.status(400).json({ error: 'invalid payload' });
  if (!canAccessDevice(req.user, deviceId)) return res.status(403).json({ error: 'forbidden' });

  if (!devices[deviceId]) devices[deviceId] = { deviceId };
  const dev = devices[deviceId];
  if (!dev.prot) dev.prot = {};
  if (typeof config.phaseCount === 'number' && config.phaseCount >= 1 && config.phaseCount <= 3) dev.phaseCount = config.phaseCount;
  if (typeof config.powerMode === 'number') dev.powerMode = config.powerMode;
  if (typeof config.relayLogicMode === 'number') dev.relayLogicMode = config.relayLogicMode;
  if (typeof config.apSsid === 'string' && config.apSsid.trim()) dev.apSsid = config.apSsid.trim();
  if (typeof config.tempProtEnabled === 'boolean') dev.prot.tProt = config.tempProtEnabled;
  if (typeof config.tempLimit === 'number') dev.prot.tLim = config.tempLimit;
  if (typeof config.tempOffset === 'number') dev.prot.tOff = config.tempOffset;
  if (typeof config.voltProtEnabled === 'boolean') dev.prot.vProt = config.voltProtEnabled;
  if (typeof config.voltMin === 'number') dev.prot.vMin = config.voltMin;
  if (typeof config.voltMax === 'number') dev.prot.vMax = config.voltMax;
  if (typeof config.voltRestoreSec === 'number') dev.prot.vRest = config.voltRestoreSec;
  if (typeof config.powerOnDelaySec === 'number') dev.prot.pwrDelay = config.powerOnDelaySec;
  if (typeof config.minerUser === 'string') dev.prot.minUser = config.minerUser;
  boxConfigLockUntil[deviceId] = Date.now() + 15000;

  const online = isDeviceOnline(deviceId);
  client.publish('silentsho/' + deviceId + '/cmd/config', JSON.stringify(config));
  pushEvent(deviceId, 'info', 'تنظیمات جدید به ESP32 ارسال و قفل همگام‌سازی فعال شد (' + req.user.username + ')');
  scheduleSaveState();
  res.json({
    ok: true,
    offlineWarning: !online,
    warning: online ? '' : '⚠️ تنظیمات روی سرور ذخیره شد اما چون باکس آفلاین است، تا اتصال مجدد روی ESP32 اعمال نمی‌شود.'
  });
});

// ================= آپدیت از راه دور فریمور ESP32 از طریق سرور (Server Pull OTA) =================
app.post('/api/ota/upload', requireAdmin, (req, res) => {
  const devId = String(req.query.deviceId || req.headers['x-ota-dev-id'] || '').trim();
  if (!devId) return res.status(400).json({ error: 'شناسه باکس الزامی است' });
  if (!Buffer.isBuffer(req.body) || req.body.length < 100000) {
    return res.status(400).json({ error: 'فایل فریمور (.bin) معتبر نیست یا حجم آن کمتر از ۱۰۰ کیلوبایت است' });
  }
  if (req.body[0] !== 0xE9) {
    return res.status(400).json({ error: 'این فایل باینری ESP32 نیست (هدر 0xE9 ندارد)' });
  }

  const safeDev = devId.replace(/[^a-zA-Z0-9_.-]/g, '');
  const fname = 'fw_' + safeDev + '_' + Date.now() + '.bin';
  const outPath = path.join(OTA_DIR, fname);
  fs.writeFileSync(outPath, req.body);

  const md5 = crypto.createHash('md5').update(req.body).digest('hex');
  const hostHeader = String(req.headers.host || ('127.0.0.1:' + PORT));
  const downloadUrl = 'http://' + hostHeader + '/api/device-ota/' + fname;

  otaStatusByDevice[devId] = {
    state: 'queued',
    pct: 0,
    size: req.body.length,
    md5,
    msg: 'فایل آماده شد؛ دستور دانلود برای ESP32 ارسال گردید',
    ts: Date.now()
  };

  client.publish('silentsho/' + devId + '/cmd/ota', JSON.stringify({
    url: downloadUrl,
    md5,
    size: req.body.length
  }));
  pushEvent(devId, 'info', 'دستور آپدیت فریمور از راه دور (OTA: ' + Math.round(req.body.length / 1024) + ' KB) ارسال شد');
  scheduleSaveState();
  res.json({ ok: true, size: req.body.length, md5, url: downloadUrl });
});

app.get('/api/device-ota/:tokenFile', (req, res) => {
  const fname = String(req.params.tokenFile || '').trim();
  if (!/^fw_[a-zA-Z0-9_.-]+_\\d+\\.bin$/.test(fname)) {
    return res.status(400).send('Invalid firmware token');
  }
  const fullPath = path.resolve(OTA_DIR, fname);
  if (!fullPath.startsWith(path.resolve(OTA_DIR) + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).send('Firmware file not found');
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.sendFile(fullPath);
});

app.post('/api/schedule', requireAuth, (req, res) => {
  const { deviceId, schedules } = req.body || {};
  if (!deviceId || !Array.isArray(schedules)) return res.status(400).json({ error: 'invalid payload' });
  if (!canAccessDevice(req.user, deviceId)) return res.status(403).json({ error: 'forbidden' });

  const cleanList = schedules.slice(0, 8).map((s, idx) => ({
    id: String(s.id || (idx + 1)).slice(0, 24),
    enabled: Boolean(s.enabled !== false),
    name: String(s.name || '').slice(0, 40),
    kind: s.kind === 'weekly' ? 'weekly' : s.kind === 'date_range' ? 'date_range' : 'daily',
    action: s.action === 'run_window' ? 'run_window' : 'cut_window',
    daysMask: Math.max(0, Math.min(127, Number(s.daysMask || 127))),
    startMin: Math.max(0, Math.min(1439, Number(s.startMin || 0))),
    endMin: Math.max(0, Math.min(1439, Number(s.endMin || 0))),
    startEpoch: Math.max(0, Number(s.startEpoch || 0)),
    endEpoch: Math.max(0, Number(s.endEpoch || 0))
  }));

  schedulesByDevice[deviceId] = cleanList;
  publishTimeToDevice(deviceId);
  client.publish('silentsho/' + deviceId + '/cmd/schedule', JSON.stringify(cleanList), { retain: true });
  pushEvent(deviceId, 'info', 'برنامه زمان‌بند و تقویم بروزرسانی شد (' + cleanList.length + ' قانون)');
  scheduleSaveState();
  res.json({ ok: true, schedules: cleanList });
});

app.post('/api/miner', requireAuth, (req, res) => {
  const payload = req.body || {};
  const { deviceId, ip, action } = payload;
  if (!deviceId || !action) return res.status(400).json({ error: 'invalid payload' });
  if (!canAccessDevice(req.user, deviceId)) return res.status(403).json({ error: 'forbidden' });
  if (ip && !isValidLanMinerIp(ip)) return res.status(400).json({ error: 'invalid miner IP' });

  const cmdPayload = Object.assign({}, payload);
  delete cmdPayload.deviceId;
  client.publish('silentsho/' + deviceId + '/cmd/miner', JSON.stringify(cmdPayload));
  pushEvent(deviceId, 'info', 'فرمان ماینر (' + action + ')' + (ip ? ' روی ' + ip : ''));
  scheduleSaveState();
  res.json({ ok: true });
});

// ================= تانل پروکسی امن صفحه وب ماینر از راه دور =================
app.post('/api/miner-proxy-auth', requireAuth, (req, res) => {
  const { deviceId, minerIp, user, pass } = req.body || {};
  if (!canAccessDevice(req.user, deviceId) || !isValidLanMinerIp(minerIp)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  let map = minerAuthBySid.get(req.sessionId);
  if (!map) {
    map = new Map();
    minerAuthBySid.set(req.sessionId, map);
  }
  map.set(deviceId + '|' + minerIp, { user: String(user || ''), pass: String(pass || '') });
  res.json({ ok: true });
});

app.get('/miner-viewer/:deviceId/:minerIp', requireAuth, (req, res) => {
  const devId = String(req.params.deviceId || '').trim();
  const minerIp = String(req.params.minerIp || '').trim();
  if (!canAccessDevice(req.user, devId)) return res.status(403).send('Forbidden');
  if (!isValidLanMinerIp(minerIp)) return res.status(400).send('Invalid LAN Miner IP');

  const safeDev = devId.replace(/[^a-zA-Z0-9_.-]/g, '');
  const iframeSrc = '/miner-proxy/' + encodeURIComponent(safeDev) + '/' + encodeURIComponent(minerIp) + '/';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(\`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>صفحه وب ماینر \${minerIp} — SilentSho Pro</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:Tahoma,sans-serif;background:#0f172a;color:#f8fafc;display:flex;flex-direction:column;height:100vh}
  .bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;background:#1e293b;border-bottom:1px solid #334155;font-size:12px}
  .grp{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
  input{padding:5px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fff;font-family:monospace;font-size:12px;width:110px}
  .btn{padding:6px 10px;border-radius:6px;border:none;font-family:Tahoma,sans-serif;font-weight:bold;font-size:11px;cursor:pointer;background:#0284c7;color:#fff;text-decoration:none}
  .btn-ok{background:#15803d}
  .btn-dark{background:#334155}
  iframe{flex:1;width:100%;border:none;background:#fff}
</style>
</head>
<body>
  <div class="bar">
    <div class="grp">
      <strong>دسترسی از راه دور به پنل ماینر:</strong>
      <code dir="ltr" style="background:#0f172a;padding:2px 6px;border-radius:4px;">\${minerIp}</code>
      <span style="opacity:.8">(از طریق باکس <span dir="ltr">\${safeDev}</span>)</span>
    </div>
    <div class="grp">
      <span>نام/رمز وب ماینر:</span>
      <input id="mu" dir="ltr" value="root" placeholder="user" />
      <input id="mp" dir="ltr" type="password" value="root" placeholder="pass" />
      <button class="btn btn-ok" type="button" onclick="applyAuth()">اعمال ورود و بارگذاری</button>
      <button class="btn" type="button" onclick="preset('admin','admin')">admin/admin</button>
      <button class="btn btn-dark" type="button" onclick="reloadFrame()">تازه‌سازی</button>
      <a class="btn btn-dark" href="/">بازگشت به داشبورد</a>
    </div>
  </div>
  <iframe id="mframe" src="\${iframeSrc}"></iframe>
  <script>
    const devId = \${JSON.stringify(safeDev)};
    const minerIp = \${JSON.stringify(minerIp)};
    const baseSrc = \${JSON.stringify(iframeSrc)};
    function reloadFrame() {
      document.getElementById('mframe').src = baseSrc + '?_t=' + Date.now();
    }
    async function applyAuth() {
      await fetch('/api/miner-proxy-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: devId,
          minerIp: minerIp,
          user: document.getElementById('mu').value,
          pass: document.getElementById('mp').value
        })
      });
      reloadFrame();
    }
    function preset(u, p) {
      document.getElementById('mu').value = u;
      document.getElementById('mp').value = p;
      applyAuth();
    }
  </script>
</body>
</html>\`);
});

app.all('/miner-proxy/:deviceId/:minerIp', requireAuth, (req, res) => {
  res.redirect('/miner-proxy/' + encodeURIComponent(req.params.deviceId) + '/' + encodeURIComponent(req.params.minerIp) + '/');
});

app.all('/miner-proxy/:deviceId/:minerIp/*', requireAuth, (req, res) => {
  const devId = String(req.params.deviceId || '').trim();
  const minerIp = String(req.params.minerIp || '').trim();
  if (!canAccessDevice(req.user, devId)) return res.status(403).send('Forbidden');
  if (!isValidLanMinerIp(minerIp)) return res.status(400).send('Invalid LAN Miner IP');

  const proxyBase = '/miner-proxy/' + encodeURIComponent(devId) + '/' + encodeURIComponent(minerIp);
  const subPath = '/' + (req.params[0] || '');
  const qIdx = req.originalUrl.indexOf('?');
  const forwardPath = subPath + (qIdx >= 0 ? req.originalUrl.slice(qIdx) : '');

  const reqId = crypto.randomBytes(8).toString('hex');
  const authMap = minerAuthBySid.get(req.sessionId);
  const credsPair = authMap ? authMap.get(devId + '|' + minerIp) : null;
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('base64') : '';

  const timer = setTimeout(() => {
    if (pendingProxyReqs.has(reqId)) {
      pendingProxyReqs.delete(reqId);
      if (!res.headersSent) {
        res.status(504).send('<div dir="rtl" style="font-family:Tahoma;padding:20px;"><h3>زمان انتظار ارتباط با ماینر تمام شد (Gateway Timeout)</h3><p>مطمئن شوید باکس به اینترنت وصل است و ماینر روی شبکه روشن می‌باشد.</p></div>');
      }
    }
  }, 16000);

  pendingProxyReqs.set(reqId, { devId, minerIp, res, timer, proxyBase });

  client.publish('silentsho/' + devId + '/cmd/proxy', JSON.stringify({
    reqId,
    ip: minerIp,
    method: req.method,
    path: forwardPath,
    ct: req.headers['content-type'] || '',
    cookie: req.headers['cookie'] || '',
    authU: credsPair ? credsPair.user : '',
    authP: credsPair ? credsPair.pass : '',
    bodyB64: rawBody
  }));
});

app.post('/api/device-proxy-res', (req, res) => {
  const reqId = String(req.headers['x-proxy-req-id'] || '').trim();
  const devId = String(req.headers['x-proxy-dev-id'] || '').trim();
  const pending = pendingProxyReqs.get(reqId);
  if (!pending || pending.devId !== devId) {
    return res.status(404).json({ error: 'unknown proxy reqId' });
  }
  pendingProxyReqs.delete(reqId);
  clearTimeout(pending.timer);

  const statusCode = Math.max(100, Math.min(599, Number(req.headers['x-proxy-status'] || 200) || 200));
  const ct = String(req.headers['x-proxy-ct'] || 'text/html; charset=utf-8');
  const loc = String(req.headers['x-proxy-loc'] || '');
  const setCookie = String(req.headers['x-proxy-cookie'] || '');

  if (loc) {
    let fixedLoc = loc;
    if (fixedLoc.startsWith('/')) {
      fixedLoc = pending.proxyBase + fixedLoc;
    } else if (fixedLoc.startsWith('http://' + pending.minerIp)) {
      fixedLoc = pending.proxyBase + fixedLoc.slice(('http://' + pending.minerIp).length);
    }
    pending.res.setHeader('Location', fixedLoc);
  }
  if (setCookie) {
    const fixedCookie = setCookie
      .replace(/Path=[^;]*/gi, 'Path=' + pending.proxyBase + '/')
      .replace(/;\\s*Secure/gi, '');
    pending.res.setHeader('Set-Cookie', fixedCookie);
  }
  pending.res.setHeader('Content-Type', ct);

  let payload = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (ct.toLowerCase().includes('text/html')) {
    let html = payload.toString('utf8');
    const basePrefix = pending.proxyBase;
    const shimScript =
      '<base href="' + basePrefix + '/">' +
      '<script>(function(){var P=' + JSON.stringify(basePrefix) + ';' +
      'function fx(u){if(typeof u==="string"&&u.startsWith("/")&&!u.startsWith(P))return P+u;return u;}' +
      'if(window.fetch){var _f=window.fetch;window.fetch=function(u,o){return _f(fx(u),o);};}' +
      'var _xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);a[1]=fx(u);return _xo.apply(this,a);};' +
      '})();</script>';
    html = html
      .replace(/(href|src|action)=(["'])\\/(?!\\/)/gi, '$1=$2' + basePrefix + '/');
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => m + shimScript);
    } else {
      html = shimScript + html;
    }
    pending.res.status(statusCode).send(html);
  } else {
    pending.res.status(statusCode).send(payload);
  }

  res.json({ ok: true });
});

app.post('/api/device-location', requireAdmin, (req, res) => {
  const { deviceId, addressNote, manualLat, manualLon, browserLat, browserLon, lockBaseline } = req.body || {};
  if (!deviceId) return res.status(400).json({ error: 'deviceId required' });

  if (!locationsByDevice[deviceId]) locationsByDevice[deviceId] = { deviceId, firstSeenAt: Date.now() };
  const loc = locationsByDevice[deviceId];

  if (typeof addressNote === 'string') loc.addressNote = addressNote.trim();
  const latNum = Number(manualLat);
  const lonNum = Number(manualLon);
  if (manualLat !== '' && manualLat !== undefined && !isNaN(latNum) && !isNaN(lonNum)) {
    loc.manualLat = latNum;
    loc.manualLon = lonNum;
    loc.manualUpdatedAt = Date.now();
    pushLocationEvent(deviceId, 'ثبت آدرس/مختصات دستی توسط مدیر', latNum.toFixed(5) + ', ' + lonNum.toFixed(5) + (loc.addressNote ? (' | ' + loc.addressNote) : ''));
  }
  const bLat = Number(browserLat);
  const bLon = Number(browserLon);
  if (browserLat !== undefined && browserLon !== undefined && !isNaN(bLat) && !isNaN(bLon)) {
    loc.browserLat = bLat;
    loc.browserLon = bLon;
    loc.browserGeoAt = Date.now();
    pushLocationEvent(deviceId, 'ثبت GPS گوشی نصاب/مدیر', bLat.toFixed(5) + ', ' + bLon.toFixed(5));
  }
  if (lockBaseline) {
    loc.baseline = {
      bssid: loc.routerBssid || '',
      city: loc.city || '',
      macs: Array.isArray(loc.nearbyAps) ? loc.nearbyAps.map(a => String(a.mac || '').toUpperCase()) : [],
      lockedAt: Date.now()
    };
    loc.relocatedAlert = false;
    loc.relocatedReason = '';
    pushLocationEvent(deviceId, 'تثبیت مبدا جغرافیایی', 'شهر: ' + (loc.city || '-') + ' | BSSID: ' + (loc.routerBssid || '-'));
  }

  scheduleSaveState();
  res.json({ ok: true });
});

// ================= مسیرهای اختصاصی مدیر کل (Super Admin) =================
app.post('/api/admin/users', requireAdmin, (req, res) => {
  const { username, password, displayName, phone, assignedDevices, role } = req.body || {};
  const uname = String(username || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '');
  if (!uname || !password || String(password).length < 4) {
    return res.status(400).json({ error: 'نام کاربری معتبر و رمز حداقل ۴ کاراکتری لازم است' });
  }
  if (users[uname]) {
    return res.status(409).json({ error: 'این نام کاربری قبلاً ساخته شده است' });
  }
  const devList = Array.isArray(assignedDevices)
    ? assignedDevices.map(s => String(s).trim()).filter(Boolean)
    : String(assignedDevices || '').split(',').map(s => s.trim()).filter(Boolean);

  users[uname] = {
    username: uname,
    role: role === 'admin' ? 'admin' : 'user',
    displayName: String(displayName || uname).trim(),
    phone: String(phone || '').trim(),
    assignedDevices: devList,
    disabled: false,
    isDefaultPassword: String(password) === DEFAULT_BOX_USER_PASS,
    passwordHash: hashPassword(String(password)),
    createdAt: Date.now()
  };
  scheduleSaveState();
  res.json({ ok: true, user: sanitizeUser(users[uname]) });
});

app.put('/api/admin/users/:username', requireAdmin, (req, res) => {
  const uname = String(req.params.username || '').trim();
  let u = users[uname];
  if (!u) return res.status(404).json({ error: 'کاربر پیدا نشد' });

  const { newUsername, password, displayName, phone, assignedDevices, disabled } = req.body || {};
  if (typeof displayName === 'string' && displayName.trim()) u.displayName = displayName.trim();
  if (typeof phone === 'string') u.phone = phone.trim();
  if (password && String(password).length >= 4) {
    u.passwordHash = hashPassword(String(password));
    u.isDefaultPassword = String(password) === DEFAULT_BOX_USER_PASS;
  }
  if (assignedDevices !== undefined) {
    u.assignedDevices = Array.isArray(assignedDevices)
      ? assignedDevices.map(s => String(s).trim()).filter(Boolean)
      : String(assignedDevices || '').split(',').map(s => s.trim()).filter(Boolean);
  }
  if (typeof disabled === 'boolean' && u.username !== req.user.username) {
    u.disabled = disabled;
  }

  let targetKey = uname;
  if (newUsername && String(newUsername).trim() !== uname) {
    const cleanNew = String(newUsername).trim().replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!cleanNew || cleanNew.length < 3) {
      return res.status(400).json({ error: 'نام کاربری جدید معتبر نیست (حداقل ۳ کاراکتر انگلیسی)' });
    }
    if (users[cleanNew]) {
      return res.status(409).json({ error: 'نام کاربری جدید قبلاً استفاده شده است' });
    }
    u.username = cleanNew;
    users[cleanNew] = u;
    delete users[uname];
    for (const [, sess] of sessions.entries()) {
      if (sess.username === uname) sess.username = cleanNew;
    }
    targetKey = cleanNew;
  }

  scheduleSaveState();
  res.json({ ok: true, user: sanitizeUser(users[targetKey]) });
});

app.delete('/api/admin/users/:username', requireAdmin, (req, res) => {
  const uname = String(req.params.username || '').trim();
  if (!users[uname]) return res.status(404).json({ error: 'کاربر پیدا نشد' });
  const adminCount = Object.values(users).filter(x => x && x.role === 'admin').length;
  if (uname === req.user.username || (users[uname].role === 'admin' && adminCount <= 1)) {
    return res.status(400).json({ error: 'امکان حذف آخرین مدیر کل یا حساب فعال وجود ندارد' });
  }
  delete users[uname];
  scheduleSaveState();
  res.json({ ok: true });
});

app.post('/api/admin/devices', requireAdmin, (req, res) => {
  const { deviceId } = req.body || {};
  const devId = String(deviceId || '').trim();
  if (!devId) return res.status(400).json({ error: 'deviceId required' });
  if (!devices[devId]) {
    devices[devId] = { deviceId: devId, status: 'offline' };
    pushEvent(devId, 'info', 'شناسه باکس توسط مدیر کل ثبت شد');
  }
  ensureBoxUserAccount(devId);
  scheduleSaveState();
  res.json({ ok: true });
});

app.post('/api/admin/geo-config', requireAdmin, (req, res) => {
  const { googleApiKey, unwiredToken } = req.body || {};
  if (typeof googleApiKey === 'string') geoConfig.googleApiKey = googleApiKey.trim();
  if (typeof unwiredToken === 'string') geoConfig.unwiredToken = unwiredToken.trim();
  scheduleSaveState();
  res.json({
    ok: true,
    hasGoogleKey: Boolean(geoConfig.googleApiKey),
    hasUnwiredToken: Boolean(geoConfig.unwiredToken)
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('SilentSho Pro Multi-User Dashboard listening on port', PORT);
});`;
}

export function buildDashboardHtml(): string {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>پنل مرکزی و کاربری SilentSho Pro</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: Tahoma, system-ui, -apple-system, sans-serif; background:#f1f5f9; color:#0f172a; margin:0; padding:14px; line-height:1.6; }
    .wrap { max-width:1400px; margin:0 auto; }
    .login-box { max-width:420px; margin:48px auto; background:#fff; border:1px solid #cbd5e1; border-radius:16px; padding:24px; box-shadow:0 12px 30px rgba(15,23,42,0.08); }
    .topbar { background:#ffffff; border:1px solid #cbd5e1; border-radius:14px; padding:14px 18px; margin-bottom:16px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; }
    .title { font-size:18px; font-weight:800; color:#0f172a; margin:0; }
    .badges { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:12px; }
    .badge { padding:5px 10px; border-radius:8px; font-weight:bold; border:1px solid transparent; display:inline-block; }
    .b-ok { background:#dcfce7; color:#166534; border-color:#86efac; }
    .b-err { background:#fee2e2; color:#991b1b; border-color:#fca5a5; }
    .b-warn { background:#fef3c7; color:#92400e; border-color:#fcd34d; }
    .b-info { background:#e0f2fe; color:#075985; border-color:#7dd3fc; }
    .b-admin { background:#312e81; color:#e0e7ff; }
    .card { background:#ffffff; border:1px solid #cbd5e1; border-radius:14px; padding:16px; margin-bottom:16px; }
    .subcard { background:#f8fafc; border:1px solid #cbd5e1; border-radius:12px; padding:14px; margin:12px 0; }
    .card-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; border-bottom:1px solid #e2e8f0; padding-bottom:12px; margin-bottom:14px; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(155px,1fr)); gap:10px; margin:12px 0; }
    .stat { background:#f8fafc; border:1px solid #e2e8f0; padding:10px 12px; border-radius:10px; }
    .stat-k { font-size:11px; color:#475569; margin-bottom:2px; }
    .stat-v { font-size:15px; font-weight:800; color:#0f172a; font-family:monospace,Tahoma; }
    .stat-sub { font-size:11px; color:#64748b; margin-top:2px; }
    .actions { display:flex; flex-wrap:wrap; gap:8px; margin:12px 0; }
    .btn { border:1px solid #cbd5e1; background:#fff; color:#0f172a; padding:7px 12px; border-radius:8px; font-weight:bold; font-size:12px; cursor:pointer; font-family:inherit; text-decoration:none; display:inline-block; }
    .btn:hover { background:#f8fafc; }
    .on { background:#15803d; color:#fff; border-color:#15803d; }
    .off { background:#dc2626; color:#fff; border-color:#dc2626; }
    .sec { background:#0369a1; color:#fff; border-color:#0369a1; }
    .darkbtn { background:#1e293b; color:#fff; border-color:#1e293b; }
    .warnbtn { background:#d97706; color:#fff; border-color:#d97706; }
    .tabs { display:flex; gap:8px; margin-bottom:16px; flex-wrap:wrap; }
    .tab-btn { padding:9px 16px; border-radius:10px; border:1px solid #cbd5e1; background:#fff; font-weight:bold; font-size:13px; cursor:pointer; font-family:inherit; }
    .tab-btn.active { background:#0f172a; color:#fff; border-color:#0f172a; }
    .charts-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(310px,1fr)); gap:14px; margin-top:14px; }
    .chart-box { background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:12px; position:relative; }
    .chart-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; }
    .chart-title { font-size:13px; font-weight:800; color:#0f172a; }
    .legend { display:flex; flex-wrap:wrap; gap:10px; font-size:11px; }
    .legend-item { display:inline-flex; align-items:center; gap:4px; font-weight:bold; }
    .dot { width:9px; height:9px; border-radius:2px; display:inline-block; }
    .range-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:8px 12px; margin-top:14px; }
    .range-btns { display:flex; gap:6px; flex-wrap:wrap; }
    .rbtn { padding:5px 10px; font-size:11px; border-radius:6px; border:1px solid #cbd5e1; background:#fff; cursor:pointer; font-weight:bold; font-family:inherit; }
    .rbtn.active { background:#0f172a; color:#fff; border-color:#0f172a; }
    .split { display:grid; grid-template-columns:1.8fr 1fr; gap:14px; margin-top:16px; }
    .two-col { display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-top:12px; }
    .loc-grid { display:grid; grid-template-columns:1.1fr 1fr; gap:14px; margin-top:14px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:12px; padding:14px; }
    @media (max-width:980px) { .split, .two-col, .loc-grid { grid-template-columns:1fr; } }
    table { width:100%; border-collapse:collapse; font-size:12px; margin-top:8px; }
    th,td { border:1px solid #e2e8f0; padding:7px 8px; text-align:right; vertical-align:top; }
    th { background:#f1f5f9; font-weight:bold; }
    .ev-list { max-height:300px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; margin-top:8px; }
    .ev { font-size:12px; padding:7px 10px; border-radius:8px; border:1px solid #e2e8f0; background:#f8fafc; display:flex; justify-content:space-between; gap:8px; }
    .ev-err { background:#fef2f2; border-color:#fecaca; color:#991b1b; }
    .ev-ok { background:#f0fdf4; border-color:#bbf7d0; color:#166534; }
    .ev-warn { background:#fffbeb; border-color:#fde68a; color:#92400e; }
    .phase-bar { display:flex; flex-wrap:wrap; align-items:center; gap:6px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:8px 12px; font-size:12px; }
    input, select { width:100%; padding:7px 9px; border:1px solid #cbd5e1; border-radius:8px; font-family:inherit; font-size:12px; background:#fff; }
    input[type="checkbox"] { width:auto; }
    .frow { display:grid; grid-template-columns:repeat(auto-fit,minmax(145px,1fr)); gap:8px; margin-bottom:8px; }
    label { display:block; font-size:11px; font-weight:bold; color:#334155; margin-bottom:3px; }
    code { font-family:monospace; background:#e2e8f0; padding:1px 5px; border-radius:4px; direction:ltr; display:inline-block; }
    .tooltip { position:fixed; z-index:99; pointer-events:none; background:#0f172a; color:#f8fafc; padding:7px 10px; border-radius:8px; font-size:11px; box-shadow:0 6px 18px rgba(0,0,0,0.2); display:none; }
    .err-msg { color:#b91c1c; background:#fee2e2; border:1px solid #fca5a5; padding:8px 10px; border-radius:8px; font-size:12px; margin-top:8px; display:none; }
    .day-chk { display:inline-flex; align-items:center; gap:3px; background:#fff; border:1px solid #cbd5e1; border-radius:6px; padding:3px 7px; font-size:11px; cursor:pointer; }
    .pill-info { background:#e0f2fe; color:#075985; padding:2px 6px; border-radius:4px; font-size:11px; font-family:monospace; display:inline-block; margin:1px; }
  </style>
</head>
<body>
<div class="wrap">
  <div id="auth-view" style="display:none">
    <div class="login-box">
      <h1 style="margin:0 0 6px;font-size:20px;font-weight:800;">ورود به پنل SilentSho Pro</h1>
      <p style="font-size:12px;color:#475569;margin:0 0 14px;">لطفاً نام کاربری و رمز عبور خود را وارد کنید.</p>
      <form id="login-form">
        <div style="margin-bottom:10px"><label>نام کاربری (Username)</label><input id="l-user" dir="ltr" required autocomplete="username" placeholder="username" /></div>
        <div style="margin-bottom:14px"><label>رمز عبور (Password)</label><input id="l-pass" type="password" dir="ltr" required autocomplete="current-password" /></div>
        <button class="btn darkbtn" type="submit" style="width:100%;padding:10px;font-size:14px;">ورود به پنل</button>
        <div id="login-err" class="err-msg"></div>
      </form>
    </div>
  </div>

  <div id="app-view" style="display:none">
    <div class="topbar">
      <div>
        <h1 class="title">پنل هوشمند کنترل باکس، سنسورها، زمان‌بند و مدیریت ماینرها (SilentSho Pro)</h1>
      </div>
      <div class="badges">
        <span id="user-badge" class="badge b-admin">...</span>
        <span id="mqtt-badge" class="badge b-warn">در حال بررسی MQTT...</span>
        <span id="sync-badge" class="badge b-info">بروزرسانی زنده</span>
        <button class="btn sec" type="button" id="guide-toggle-btn">📖 راهنمای کاربری</button>
        <button class="btn" type="button" id="logout-btn">خروج</button>
      </div>
    </div>

    <div id="user-guide-box" class="card" style="display:none;border:2px solid #0284c7;background:#f8fafc;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #cbd5e1;padding-bottom:8px;margin-bottom:10px;">
        <h2 style="margin:0;font-size:16px;color:#0f172a;">📖 آموزش کامل و ساده کار با بخش‌های مختلف پنل</h2>
        <button class="btn" type="button" id="guide-close-btn">بستن راهنما</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;font-size:12px;line-height:1.8;color:#1e293b;">
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#0f172a;">۱. حساب کاربری و تغییر رمز</b>
          <div>در بخش «تنظیمات حساب من» بالای صفحه می‌توانید رمز فعلی خود را بزنید و یک رمز شخصی جدید (حداقل ۴ کاراکتر) بگذارید تا فقط خودتان به باکس دسترسی داشته باشید.</div>
        </div>
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#0f172a;">۲. کنترل کنتاکتور و انتخاب فاز</b>
          <div>با دکمه‌های «روشن کردن کنتاکتور» و «خاموش کردن کنتاکتور» برق کل ماینرها را مستقیم قطع/وصل می‌کنید. بالای کارت هم مشخص می‌کنید باکس ۱فاز، ۲فاز یا ۳فاز است.</div>
        </div>
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#b91c1c;">۳. حفاظت دما (قفل دائمی امن)</b>
          <div>اگر دمای باکس از حد مجاز (مثلاً ۷۰ درجه) بالاتر برود، برق فوراً قطع می‌شود و <b>حتی بعد از خنک شدن هم خودکار روشن نمی‌شود</b>. اول باید تهویه/ایراد را بررسی کنید و سپس دکمه نارنجی «تایید رفع ایراد و باز کردن قفل دما» و «روشن کردن کنتاکتور» را بزنید.</div>
        </div>
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#0369a1;">۴. حفاظت ولتاژ + وصل خودکار</b>
          <div>اگر ولتاژ از بازه مجاز (مثلاً ۱۸۵ تا ۲۵۰ ولت) خارج شود یا فازی قطع/نامتعادل شود، رله قطع می‌شود. به‌محض برگشت ولتاژ به محدوده سالم و گذشتن «زمان پایداری ولتاژ» (مثلاً ۱۵ ثانیه)، کنتاکتور خودکار وصل می‌شود.</div>
        </div>
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#15803d;">۵. زمان‌بند و تقویم خودکار</b>
          <div>می‌توانید برنامه بگذارید که مثلاً هر روز از ساعت ۱۴ تا ۱۸ برق قطع شود و ساعت ۱۸ خودکار وصل گردد، یا فقط در روزهای خاصی از هفته یا تاریخ مشخصی از تقویم قطع/وصل انجام شود.</div>
        </div>
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#0f172a;">۶. اطلاعات ماینرها، پاور و تغییر استخر</b>
          <div>در جدول ماینرها هش‌ریت، دمای چیپ، دور فن، ولتاژ/آمپر/توان پاور و استخر فعال دیده می‌شود. با دکمه «جزئیات/استخر» تمام هش‌بردها، دماها و فرم تغییر استخر باز می‌شود و با دکمه‌های شروع/توقف/ریبوت دستگاه را کنترل می‌کنید.</div>
        </div>
        <div class="subcard" style="margin:0;background:#fff;">
          <b style="color:#4338ca;">۷. باز کردن صفحه وب خود ماینر از راه دور</b>
          <div>دکمه مشکی <b>«صفحه وب ماینر ↗»</b> دقیقاً همان صفحه‌ای را که داخل وای‌فای با زدن IP ماینر باز می‌کردید، از راه دور برایتان می‌آورد! در نوار بالای آن صفحه، رمز وب ماینر (معمولاً root/root یا admin/admin) را بزنید تا پنل اصلی ماینر بارگذاری شود.</div>
        </div>
      </div>
    </div>

    <div id="admin-tabs" class="tabs" style="display:none">
      <button class="tab-btn active" data-tab="devices">مانیتورینگ و کنترل تمام باکس‌ها و ماینرها</button>
      <button class="tab-btn" data-tab="users">مدیریت کاربران، حساب‌ها و مکان‌یابی</button>
    </div>

    <div id="account-bar" class="card" style="display:none;padding:12px 16px;"></div>
    <div id="fleet-location-bar" style="display:none"></div>
    <div id="root"></div>
    <div id="admin-users-panel" style="display:none"></div>
  </div>
</div>
<div id="chart-tip" class="tooltip"></div>

<script>
let selectedRangeMin = 0;
let activeAdminTab = 'devices';
let lastData = null;
let currentUser = null;
const expandedMiners = {};
const editingPoolMiner = {};
const dirtyFormCache = {};
const actionNoticeByDev = {};

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTime(ts) {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleTimeString('fa-IR', { hour:'2-digit', minute:'2-digit', second:'2-digit' });
  } catch (e) {
    return new Date(ts).toTimeString().slice(0, 8);
  }
}

function fmtDateTime(ts) {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString('fa-IR', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' });
  } catch (e) {
    return new Date(ts).toISOString().slice(0, 19);
  }
}

function fmtDurFa(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return sec + ' ثانیه';
  const min = Math.floor(sec / 60);
  const remS = sec % 60;
  if (min < 60) return min + ' دقیقه' + (remS > 0 ? (' و ' + remS + ' ثانیه') : '');
  const hr = Math.floor(min / 60);
  const remM = min % 60;
  return hr + ' ساعت' + (remM > 0 ? (' و ' + remM + ' دقیقه') : '');
}

function fmtMinOfDay(m) {
  const mm = Math.max(0, Math.min(1439, Number(m || 0)));
  const hh = String(Math.floor(mm / 60)).padStart(2, '0');
  const mn = String(mm % 60).padStart(2, '0');
  return hh + ':' + mn;
}

function parseTimeStrToMin(val) {
  const parts = String(val || '00:00').split(':');
  return Math.max(0, Math.min(1439, (Number(parts[0] || 0) * 60) + Number(parts[1] || 0)));
}

function agoText(ts, now) {
  if (!ts) return '-';
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 60) return sec + ' ثانیه پیش';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + ' دقیقه پیش';
  return Math.floor(min / 60) + ' ساعت پیش';
}

function copyTextSafe(text, btnEl, origLabel) {
  const done = () => {
    if (btnEl) {
      btnEl.textContent = 'کپی شد! ✅';
      setTimeout(() => { btnEl.textContent = origLabel; }, 2200);
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopyText(text, done));
  } else {
    fallbackCopyText(text, done);
  }
}

function fallbackCopyText(text, cb) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); cb(); } catch (e) {}
  document.body.removeChild(ta);
}

function filterHistory(arr, now) {
  if (!Array.isArray(arr) || !arr.length) return [];
  if (selectedRangeMin <= 0) return arr;
  const cutoff = now - selectedRangeMin * 60 * 1000;
  return arr.filter(p => p.ts >= cutoff);
}

function renderSvgChart(opts) {
  const pts = opts.points;
  const W = 520;
  const H = 190;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const pw = W - padL - padR;
  const ph = H - padT - padB;

  if (!pts || pts.length < 2) {
    return '<div style="height:170px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:12px;">در این بازه زمانی حداقل ۲ نقطه نیاز است (' + (pts ? pts.length : 0) + ' نقطه — برای دیدن همه نقاط «کل تاریخچه» را بزنید).</div>';
  }

  let yMin = opts.minY != null ? opts.minY : Infinity;
  let yMax = opts.maxY != null ? opts.maxY : -Infinity;
  for (const s of opts.series) {
    for (const p of pts) {
      const v = p[s.key];
      if (typeof v === 'number' && !isNaN(v)) {
        if (opts.minY == null && v < yMin) yMin = v;
        if (opts.maxY == null && v > yMax) yMax = v;
      }
    }
  }
  if (!isFinite(yMin)) yMin = 0;
  if (!isFinite(yMax)) yMax = 100;
  if (yMax - yMin < 5) { yMax = yMin + 10; }
  const spanY = yMax - yMin;

  const t0 = pts[0].ts;
  const t1 = pts[pts.length - 1].ts;
  const spanT = Math.max(1, t1 - t0);

  function px(ts) { return padL + ((ts - t0) / spanT) * pw; }
  function py(val) { return padT + ph - ((val - yMin) / spanY) * ph; }

  let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;display:block;direction:ltr;">';
  svg += '<rect x="' + padL + '" y="' + padT + '" width="' + pw + '" height="' + ph + '" fill="#ffffff" stroke="#e2e8f0" />';

  for (let g = 0; g <= 4; g++) {
    const gy = padT + (ph * g) / 4;
    const gval = Math.round((yMax - (spanY * g) / 4) * 10) / 10;
    svg += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="#f1f5f9" stroke-width="1" />';
    svg += '<text x="' + (padL - 4) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="9" fill="#64748b">' + gval + '</text>';
  }

  if (Array.isArray(opts.refs)) {
    for (const r of opts.refs) {
      if (r.val >= yMin && r.val <= yMax) {
        const ry = py(r.val).toFixed(1);
        svg += '<line x1="' + padL + '" y1="' + ry + '" x2="' + (W - padR) + '" y2="' + ry + '" stroke="' + r.color + '" stroke-dasharray="4 3" stroke-width="1" />';
        svg += '<text x="' + (padL + 4) + '" y="' + (Number(ry) - 3) + '" font-size="9" fill="' + r.color + '">' + esc(r.label) + '</text>';
      }
    }
  }

  for (const s of opts.series) {
    let dPath = '';
    let prevY = null;
    for (const p of pts) {
      const val = p[s.key];
      if (typeof val !== 'number' || isNaN(val)) continue;
      const x = px(p.ts);
      const y = py(Math.min(yMax, Math.max(yMin, val)));
      if (!dPath) {
        dPath += 'M ' + x.toFixed(1) + ' ' + y.toFixed(1);
      } else if (s.step) {
        dPath += ' L ' + x.toFixed(1) + ' ' + prevY.toFixed(1) + ' L ' + x.toFixed(1) + ' ' + y.toFixed(1);
      } else {
        dPath += ' L ' + x.toFixed(1) + ' ' + y.toFixed(1);
      }
      prevY = y;
    }
    if (dPath) {
      svg += '<path d="' + dPath + '" fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />';
    }
  }

  svg += '<text x="' + padL + '" y="' + (H - 8) + '" font-size="9" fill="#64748b">' + esc(fmtTime(t0)) + '</text>';
  svg += '<text x="' + (padL + pw / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="9" fill="#64748b">' + esc(fmtTime((t0 + t1) / 2)) + '</text>';
  svg += '<text x="' + (W - padR) + '" y="' + (H - 8) + '" text-anchor="end" font-size="9" fill="#64748b">' + esc(fmtTime(t1)) + '</text>';

  const sliceCount = Math.min(pts.length, 40);
  const sliceW = pw / sliceCount;
  for (let i = 0; i < sliceCount; i++) {
    const idx = Math.floor((i / sliceCount) * pts.length);
    const pt = pts[idx];
    const tipParts = [fmtTime(pt.ts)];
    for (const s of opts.series) {
      const val = pt[s.key];
      tipParts.push(s.label + ': ' + (val == null ? '-' : val) + (s.unit || ''));
    }
    const sx = padL + i * sliceW;
    svg += '<rect class="chart-slice" x="' + sx.toFixed(1) + '" y="' + padT + '" width="' + (sliceW + 0.5).toFixed(1) + '" height="' + ph + '" fill="transparent" data-tip="' + esc(tipParts.join(' | ')) + '" />';
  }

  svg += '</svg>';
  return svg;
}

function renderLegend(series, latestPt) {
  return '<div class="legend">' + series.map(s => {
    const val = latestPt && latestPt[s.key] != null ? latestPt[s.key] : '-';
    return '<span class="legend-item"><span class="dot" style="background:' + s.color + '"></span>' + esc(s.label) + ': <span dir="ltr">' + esc(val) + esc(s.unit || '') + '</span></span>';
  }).join('') + '</div>';
}

function pickBestCoords(loc) {
  if (!loc) return { lat: null, lon: null, source: 'ثبت نشده' };
  if (typeof loc.manualLat === 'number' && typeof loc.manualLon === 'number') {
    return { lat: loc.manualLat, lon: loc.manualLon, source: 'تثبیت دستی (دقت ۱۰۰٪)' };
  }
  if (typeof loc.browserLat === 'number' && typeof loc.browserLon === 'number') {
    return { lat: loc.browserLat, lon: loc.browserLon, source: 'GPS گوشی/مرورگر (دقیق)' };
  }
  if (typeof loc.wifiLat === 'number' && typeof loc.wifiLon === 'number') {
    return { lat: loc.wifiLat, lon: loc.wifiLon, source: 'مثلث‌بندی Wi-Fi (~' + (loc.wifiAccuracyM || 40) + ' متر)' };
  }
  if (typeof loc.ipLat === 'number' && typeof loc.ipLon === 'number') {
    return { lat: loc.ipLat, lon: loc.ipLon, source: 'IP اینترنت باکس (حد شهر/اپراتور)' };
  }
  if (typeof loc.customerLat === 'number' && typeof loc.customerLon === 'number') {
    return { lat: loc.customerLat, lon: loc.customerLon, source: 'IP مرورگر مشتری (حد شهر/اپراتور)' };
  }
  return { lat: null, lon: null, source: 'در انتظار Check-in از باکس/مشتری' };
}

function renderFleetLocationBar(ids, data) {
  const el = document.getElementById('fleet-location-bar');
  if (!currentUser || currentUser.role !== 'admin' || activeAdminTab !== 'devices' || !ids.length) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  const rows = ids.map(id => {
    const d = data.devices[id] || {};
    const loc = (data.locationsByDevice && data.locationsByDevice[id]) || {};
    const owners = (data.ownersByDevice && data.ownersByDevice[id]) || [];
    const best = pickBestCoords(loc);
    const hasCoords = best.lat != null && best.lon != null && !isNaN(best.lat) && !isNaN(best.lon);
    const cityLabel = [loc.regionName || loc.customerRegion, loc.city || loc.customerCity].filter(Boolean).join(' / ') || 'در انتظار داده';
    const ispLabel = loc.isp || loc.customerIsp || '-';
    const isFresh = Boolean(d.lastSeen && (data.serverTime - d.lastSeen < 18000));
    const isOnline = (d.status !== 'offline') && isFresh;
    return '<tr>' +
      '<td dir="ltr" style="font-family:monospace;font-weight:bold">' + esc(id) + '</td>' +
      '<td><span class="badge ' + (isOnline ? 'b-ok' : 'b-err') + '">' + (isOnline ? 'آنلاین' : 'آفلاین') + '</span></td>' +
      '<td>' + esc(owners.map(o => o.displayName + (o.phone ? (' (' + o.phone + ')') : '')).join('، ') || 'بدون مالک') + '</td>' +
      '<td>' + esc(cityLabel) + '<br/><span style="font-size:10px;color:#64748b">' + esc(ispLabel) + '</span></td>' +
      '<td dir="ltr" style="font-size:11px;font-family:monospace">' + esc(loc.publicIp || loc.customerIp || '-') + '<br/><span style="color:#64748b">' + esc(loc.routerSsid || '-') + ' (' + esc(loc.routerBssid || '-') + ')</span></td>' +
      '<td style="font-size:11px">' + esc(best.source) + '<br/><span style="color:#64748b">اولین ثبت: ' + esc(fmtTime(loc.firstSeenAt)) + '</span></td>' +
      '<td>' + (loc.relocatedAlert ? '<span class="badge b-err">⚠️ جابه‌جا شده!</span>' : '<span class="badge b-ok">ثابت</span>') + '</td>' +
      '<td>' + (hasCoords ? ('<a class="btn sec" href="https://maps.google.com/?q=' + best.lat.toFixed(6) + ',' + best.lon.toFixed(6) + '" target="_blank" rel="noopener">Google Maps</a>') : '<span style="color:#64748b;font-size:11px">منتظر Check-in</span>') + '</td>' +
    '</tr>';
  }).join('');

  el.innerHTML =
    '<div class="card">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">' +
        '<h2 style="margin:0;font-size:15px;">📍 جدول محرمانه ردیابی و پرونده حقوقی باکس‌ها (فقط مخصوص شما — مشتری نمی‌بیند)</h2>' +
        '<span style="font-size:11px;color:#475569;">نام کاربری پیش‌فرض هر باکس = کد یکتای باکس و رمز پیش‌فرض آن <code>silentsho</code> است (قابل تغییر توسط مدیر یا مشتری).</span>' +
      '</div>' +
      '<div style="overflow-x:auto"><table><thead><tr><th>باکس</th><th>وضعیت</th><th>مشتری / تلفن</th><th>شهر / اپراتور</th><th>IP و مودم</th><th>منبع و اولین ثبت</th><th>وضعیت حرکت</th><th>نقشه</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '</div>';
}

function renderLocationCard(id, loc, locHistory) {
  const best = pickBestCoords(loc);
  const lat = best.lat;
  const lon = best.lon;
  const hasCoords = lat != null && lon != null && !isNaN(lat) && !isNaN(lon);
  const osmUrl = hasCoords
    ? ('https://www.openstreetmap.org/export/embed.html?bbox=' + (lon - 0.03).toFixed(4) + ',' + (lat - 0.02).toFixed(4) + ',' + (lon + 0.03).toFixed(4) + ',' + (lat + 0.02).toFixed(4) + '&layer=mapnik&marker=' + lat.toFixed(5) + ',' + lon.toFixed(5))
    : '';
  const gmapsUrl = hasCoords ? ('https://maps.google.com/?q=' + lat.toFixed(6) + ',' + lon.toFixed(6)) : '';

  const cityStr = [loc && (loc.regionName || loc.customerRegion), loc && (loc.city || loc.customerCity)].filter(Boolean).join(' · ') || 'در انتظار Check-in از باکس';
  const alertBadge = loc && loc.relocatedAlert
    ? '<span class="badge b-err">⚠️ هشدار جابه‌جایی: ' + esc(loc.relocatedReason || 'تغییر محیط/مودم') + '</span>'
    : '<span class="badge b-ok">📍 ' + esc(best.source) + '</span>';

  const aps = (loc && Array.isArray(loc.nearbyAps)) ? loc.nearbyAps : [];
  const apSummary = aps.length
    ? aps.map(a => esc(a.ssid || 'Hidden') + ' (' + esc(a.mac) + ', ' + esc(a.rssi) + 'dBm)').join(' | ')
    : 'هنوز اسکن اثرانگشت وای‌فای نرسیده.';

  const lhRows = (Array.isArray(locHistory) ? locHistory : []).slice(0, 12).map(h =>
    '<div class="ev"><span><b>' + esc(h.source) + ':</b> ' + esc(h.details) + '</span><span style="opacity:.75;white-space:nowrap" dir="ltr">' + esc(fmtTime(h.ts)) + '</span></div>'
  ).join('');

  return '<div class="loc-grid">' +
    '<div>' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">' +
        '<h3 style="margin:0;font-size:14px;">🔒 پرونده مخفی موقعیت و سوابق حقوقی باکس (مشتری نمی‌بیند)</h3>' +
        alertBadge +
      '</div>' +
      '<div class="grid" style="margin:8px 0;">' +
        '<div class="stat"><div class="stat-k">شهر / استان (IP باکس یا مشتری)</div><div class="stat-v" style="font-size:13px;">' + esc(cityStr) + '</div><div class="stat-sub">اپراتور: ' + esc((loc && (loc.isp || loc.customerIsp)) || '-') + '</div></div>' +
        '<div class="stat"><div class="stat-k">IP عمومی و مودم نصب</div><div class="stat-v" style="font-size:12px;" dir="ltr">' + esc((loc && (loc.publicIp || loc.customerIp)) || '-') + '</div><div class="stat-sub">SSID: ' + esc((loc && loc.routerSsid) || '-') + ' (' + esc((loc && loc.routerBssid) || '-') + ')</div></div>' +
        '<div class="stat"><div class="stat-k">آدرس و زمان‌بندی ثبت</div><div class="stat-v" style="font-size:13px;">' + esc((loc && loc.addressNote) || 'ثبت نشده') + '</div><div class="stat-sub">اولین ثبت: ' + esc(fmtTime(loc && loc.firstSeenAt)) + ' | آخرین: ' + esc(fmtTime(loc && (loc.lastCheckinAt || loc.customerSeenAt))) + '</div></div>' +
      '</div>' +
      '<div style="font-size:11px;color:#475569;margin-bottom:8px;"><strong>وای‌فای‌های همسایه:</strong> <span dir="ltr">' + apSummary + '</span></div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;margin-top:8px;">' +
        '<div style="flex:1;min-width:160px"><label>آدرس متنی محل نصب</label><input id="loc-addr-' + esc(id) + '" value="' + esc((loc && loc.addressNote) || '') + '" placeholder="مثلاً: شهریار، سوله ۳" /></div>' +
        '<div style="width:110px"><label>عرض جغرافیایی</label><input id="loc-lat-' + esc(id) + '" dir="ltr" value="' + esc(hasCoords ? lat : '') + '" placeholder="35.6892" /></div>' +
        '<div style="width:110px"><label>طول جغرافیایی</label><input id="loc-lon-' + esc(id) + '" dir="ltr" value="' + esc(hasCoords ? lon : '') + '" placeholder="51.3890" /></div>' +
        '<button class="btn sec" type="button" data-act="saveloc" data-dev="' + esc(id) + '">ذخیره مکان</button>' +
        '<button class="btn" type="button" data-act="browsergps" data-dev="' + esc(id) + '">ثبت GPS گوشی من</button>' +
        '<button class="btn warnbtn" type="button" data-act="lockbase" data-dev="' + esc(id) + '">تثبیت مبدا</button>' +
        '<button class="btn darkbtn" type="button" data-act="copyloc" data-dev="' + esc(id) + '">کپی گزارش مستند مکان (حقوقی)</button>' +
      '</div>' +
      '<div id="gps-msg-' + esc(id) + '" style="font-size:11px;color:#0369a1;margin-top:4px;"></div>' +
      (lhRows ? ('<div style="margin-top:8px;"><div style="font-size:11px;font-weight:bold;color:#334155;margin-bottom:4px;">سابقه زمان‌دار موقعیت (محرمانه):</div><div class="ev-list" style="max-height:130px;">' + lhRows + '</div></div>') : '') +
    '</div>' +
    '<div>' +
      (hasCoords
        ? ('<iframe title="نقشه باکس" src="' + esc(osmUrl) + '" style="width:100%;height:240px;border:1px solid #cbd5e1;border-radius:10px;background:#e2e8f0;"></iframe>' +
           '<div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap;">' +
             '<a class="btn darkbtn" href="' + esc(gmapsUrl) + '" target="_blank" rel="noopener">باز کردن دقیق در Google Maps</a>' +
           '</div>')
        : '<div style="height:240px;display:flex;align-items:center;justify-content:center;text-align:center;color:#64748b;border:1px dashed #cbd5e1;border-radius:10px;padding:12px;font-size:12px;">بلافاصله پس از اولین اتصال باکس، نقشه و سوابق مخفی اینجا ثبت می‌شوند.</div>') +
    '</div>' +
  '</div>';
}

function renderCustomerAccountBar() {
  const el = document.getElementById('account-bar');
  if (!currentUser || currentUser.role === 'admin') {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  const defWarn = currentUser.isDefaultPassword
    ? '<div style="width:100%;font-size:11px;color:#92400e;background:#fef3c7;border:1px solid #fcd34d;padding:5px 8px;border-radius:6px;margin-bottom:6px;">توصیه امنیتی: شما هنوز با رمز پیش‌فرض وارد شده‌اید؛ برای امنیت بیشتر لطفاً رمز جدید تنظیم کنید.</div>'
    : '';
  el.innerHTML = defWarn +
    '<form id="my-account-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;">' +
      '<div style="font-weight:bold;font-size:13px;align-self:center;margin-left:8px;">تنظیمات حساب من (<code>' + esc(currentUser.username) + '</code>):</div>' +
      '<div style="width:160px"><label>نام نمایشی</label><input id="ma-name" value="' + esc(currentUser.displayName || '') + '" /></div>' +
      '<div style="width:150px"><label>رمز فعلی</label><input id="ma-cur" type="password" dir="ltr" required /></div>' +
      '<div style="width:150px"><label>رمز جدید</label><input id="ma-newpw" type="password" dir="ltr" placeholder="حداقل ۴ کاراکتر" /></div>' +
      '<button class="btn sec" type="submit">بروزرسانی حساب</button>' +
      '<span id="ma-msg" style="font-size:12px;"></span>' +
    '</form>';
}

function renderAdminUsersPanel() {
  const el = document.getElementById('admin-users-panel');
  if (!lastData || !currentUser || currentUser.role !== 'admin') {
    el.style.display = 'none';
    return;
  }
  const userList = lastData.users || [];
  const allDevIds = Object.keys(lastData.devices || {});
  const geoStatus = lastData.geoConfigStatus || {};

  const rows = userList.map(u => {
    const devs = (u.assignedDevices || []).join(', ');
    return '<tr>' +
      '<td dir="ltr" style="font-family:monospace;font-weight:bold">' + esc(u.username) + '</td>' +
      '<td>' + esc(u.displayName || '-') + (u.isDefaultPassword ? ' <span class="badge b-warn">رمز پیش‌فرض</span>' : '') + '</td>' +
      '<td>' + (u.role === 'admin' ? '<span class="badge b-admin">مدیر کل</span>' : '<span class="badge b-info">کاربر باکس</span>') + '</td>' +
      '<td dir="ltr">' + esc(u.phone || '-') + '</td>' +
      '<td dir="ltr" style="font-family:monospace">' + esc(u.role === 'admin' ? 'همه دستگاه‌ها' : (devs || 'ندارد')) + '</td>' +
      '<td>' +
        '<button class="btn sec" data-uact="openedit" data-user="' + esc(u.username) + '" data-name="' + esc(u.displayName || '') + '" data-phone="' + esc(u.phone || '') + '" data-devs="' + esc(devs) + '">ویرایش کامل</button> ' +
        (u.username !== currentUser.username
          ? '<button class="btn off" data-uact="deluser" data-user="' + esc(u.username) + '">حذف</button>'
          : '') +
      '</td>' +
    '</tr>';
  }).join('');

  el.innerHTML =
    '<div class="card">' +
      '<h2 style="margin:0 0 10px;font-size:16px;">۱. تغییر نام کاربری و رمز ورود مدیر کل (شما: <code dir="ltr">' + esc(currentUser.username) + '</code>)</h2>' +
      '<form id="my-account-form">' +
        '<div class="frow">' +
          '<div><label>نام کاربری جدید (برای ورود مدیر کل)</label><input id="ma-user" dir="ltr" value="' + esc(currentUser.username) + '" required /></div>' +
          '<div><label>نام نمایشی</label><input id="ma-name" value="' + esc(currentUser.displayName || '') + '" /></div>' +
          '<div><label>رمز عبور فعلی (اجباری برای تغییر)</label><input id="ma-cur" type="password" dir="ltr" required /></div>' +
          '<div><label>رمز عبور جدید (خالی = بدون تغییر)</label><input id="ma-newpw" type="password" dir="ltr" placeholder="حداقل ۴ کاراکتر" /></div>' +
        '</div>' +
        '<button class="btn darkbtn" type="submit">ذخیره نام کاربری و رمز جدید من</button>' +
        '<div id="ma-msg" style="font-size:12px;margin-top:8px;"></div>' +
      '</form>' +
    '</div>' +
    '<div class="card">' +
      '<h2 style="margin:0 0 8px;font-size:16px;">۲. ساخت اکانت مشتری جدید و تخصیص باکس</h2>' +
      '<p style="font-size:12px;color:#475569;margin:0 0 10px;">توجه: هر ماژول جدید به‌محض اتصال، خودکار یک حساب با نام کاربریِ «کد یکتای ماژول» و رمز پیش‌فرض <code>silentsho</code> دریافت می‌کند. از اینجا هم می‌توانید اکانت دلخواه بسازید یا حساب‌های موجود را ویرایش کنید.</p>' +
      '<form id="create-user-form">' +
        '<div class="frow">' +
          '<div><label>نام کاربری ورود مشتری (مثلاً کد ماژول)</label><input id="cu-user" dir="ltr" placeholder="silentsho-01" required /></div>' +
          '<div><label>رمز عبور (پیش‌فرض: silentsho)</label><input id="cu-pass" dir="ltr" value="silentsho" required /></div>' +
          '<div><label>نام و نام خانوادگی / نام فارم</label><input id="cu-name" placeholder="علی محمدی - فارم کرج" /></div>' +
          '<div><label>شماره تماس</label><input id="cu-phone" dir="ltr" placeholder="0912..." /></div>' +
          '<div><label>شناسه‌های باکس (با کاما جدا کنید)</label><input id="cu-devs" dir="ltr" value="' + esc(allDevIds[0] || 'silentsho-01') + '" placeholder="silentsho-01, silentsho-02" /></div>' +
        '</div>' +
        '<button class="btn on" type="submit">ساخت کاربر و فعال‌سازی داشبورد</button>' +
        '<div id="cu-msg" style="font-size:12px;margin-top:8px;"></div>' +
      '</form>' +
    '</div>' +
    '<div id="edit-user-card" class="card" style="display:none;border:2px solid #0284c7;background:#f0f9ff;">' +
      '<h2 style="margin:0 0 10px;font-size:15px;">ویرایش کاربر: <code id="eu-orig-label" dir="ltr"></code></h2>' +
      '<form id="edit-user-form">' +
        '<input type="hidden" id="eu-orig" />' +
        '<div class="frow">' +
          '<div><label>نام کاربری جدید</label><input id="eu-newuser" dir="ltr" required /></div>' +
          '<div><label>رمز جدید (خالی = بدون تغییر)</label><input id="eu-pass" dir="ltr" placeholder="حداقل ۴ کاراکتر" /></div>' +
          '<div><label>نام نمایشی</label><input id="eu-name" /></div>' +
          '<div><label>تلفن</label><input id="eu-phone" dir="ltr" /></div>' +
          '<div><label>باکس‌های مجاز (با کاما)</label><input id="eu-devs" dir="ltr" /></div>' +
        '</div>' +
        '<button class="btn sec" type="submit">ذخیره تغییرات کاربر</button> ' +
        '<button class="btn" type="button" id="eu-cancel">انصراف</button>' +
        '<div id="eu-msg" style="font-size:12px;margin-top:8px;"></div>' +
      '</form>' +
    '</div>' +
    '<div class="card">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">' +
        '<h2 style="margin:0;font-size:16px;">۳. لیست تمام کاربران و باکس‌ها (' + userList.length + ')</h2>' +
        '<div style="display:flex;gap:6px;align-items:center;">' +
          '<input id="new-dev-id" dir="ltr" placeholder="مثلاً silentsho-02" style="width:160px;padding:6px 8px;" />' +
          '<button class="btn darkbtn" type="button" id="add-dev-btn">پیش‌ثبت باکس + ساخت اکانت</button>' +
        '</div>' +
      '</div>' +
      '<div style="overflow-x:auto"><table><thead><tr><th>نام کاربری</th><th>نام مشتری</th><th>نقش</th><th>تلفن</th><th>باکس‌های مجاز</th><th>مدیریت</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '</div>' +
    '<div class="card">' +
      '<h2 style="margin:0 0 8px;font-size:15px;">۴. ارتقای مکان‌یابی باکس از «حد شهر» به «دقت ۲۰ متری» (بدون GPS)</h2>' +
      '<form id="geo-cfg-form">' +
        '<div class="frow">' +
          '<div><label>Google Geolocation API Key (' + (geoStatus.hasGoogleKey ? '✅ فعال' : 'ثبت نشده') + ')</label><input id="geo-gkey" dir="ltr" placeholder="AIzaSy... (اختیاری)" /></div>' +
          '<div><label>UnwiredLabs Free Token (' + (geoStatus.hasUnwiredToken ? '✅ فعال' : 'ثبت نشده') + ')</label><input id="geo-utok" dir="ltr" placeholder="pk.... (اختیاری)" /></div>' +
        '</div>' +
        '<button class="btn on" type="submit">ذخیره کلید مثلث‌بندی وای‌فای</button>' +
        '<div id="geo-cfg-msg" style="font-size:12px;margin-top:8px;"></div>' +
      '</form>' +
    '</div>';
}

function renderSchedulePanel(id, d, rules) {
  const dayNames = ['یکشنبه','دوشنبه','سه‌شنبه','چهارشنبه','پنج‌شنبه','جمعه','شنبه'];
  const listHtml = (rules || []).map((r, idx) => {
    let timeDesc = '';
    if (r.kind === 'date_range') {
      timeDesc = 'از ' + fmtDateTime(r.startEpoch * 1000) + ' تا ' + fmtDateTime(r.endEpoch * 1000);
    } else if (r.kind === 'weekly') {
      const ds = [];
      for (let b = 0; b < 7; b++) { if ((Number(r.daysMask || 0) >> b) & 1) ds.push(dayNames[b]); }
      timeDesc = 'روزهای (' + ds.join('، ') + ') از ' + fmtMinOfDay(r.startMin) + ' تا ' + fmtMinOfDay(r.endMin);
    } else {
      timeDesc = 'هر روز از ' + fmtMinOfDay(r.startMin) + ' تا ' + fmtMinOfDay(r.endMin);
    }
    const actBadge = r.action === 'run_window'
      ? '<span class="badge b-ok">فقط روشن در بازه</span>'
      : '<span class="badge b-err">قطع برق در بازه</span>';
    return '<tr>' +
      '<td>' + esc(r.name || ('برنامه #' + (idx + 1))) + '</td>' +
      '<td>' + actBadge + '</td>' +
      '<td>' + esc(timeDesc) + '</td>' +
      '<td><span class="badge ' + (r.enabled !== false ? 'b-ok' : 'b-warn') + '">' + (r.enabled !== false ? 'فعال' : 'موقتا غیرفعال') + '</span></td>' +
      '<td>' +
        '<button class="btn" type="button" data-act="togglesched" data-dev="' + esc(id) + '" data-idx="' + idx + '">' + (r.enabled !== false ? 'غیرفعال' : 'فعال') + '</button> ' +
        '<button class="btn off" type="button" data-act="delsched" data-dev="' + esc(id) + '" data-idx="' + idx + '">حذف</button>' +
      '</td>' +
    '</tr>';
  }).join('');

  const clockStr = d.deviceEpoch ? fmtDateTime(d.deviceEpoch * 1000) : 'در حال همگام‌سازی ساعت...';

  return '<div class="subcard">' +
    '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">' +
      '<h3 style="margin:0;font-size:14px;">🗓️ زمان‌بند و تقویم خودکار قطع/وصل باکس</h3>' +
      '<span style="font-size:11px;color:#334155;">ساعت همگام‌شده باکس: <b>' + esc(clockStr) + '</b></span>' +
    '</div>' +
    '<div style="overflow-x:auto"><table><thead><tr><th>عنوان</th><th>عملکرد</th><th>زمان‌بندی</th><th>وضعیت</th><th>عملیات</th></tr></thead>' +
    '<tbody>' + (listHtml || '<tr><td colspan="5" style="text-align:center;color:#64748b">هنوز زمان‌بندی تعریف نشده است.</td></tr>') + '</tbody></table></div>' +
    '<form class="sched-add-form" data-dev="' + esc(id) + '" style="margin-top:10px;border-top:1px solid #cbd5e1;padding-top:10px;">' +
      '<div class="frow">' +
        '<div><label>عنوان دلخواه</label><input id="sc-name-' + esc(id) + '" placeholder="مثلاً قطع اوج مصرف" /></div>' +
        '<div><label>نوع تکرار / تقویم</label><select id="sc-kind-' + esc(id) + '" data-act="schedkind" data-dev="' + esc(id) + '"><option value="daily">هر روز (ساعت مشخص)</option><option value="weekly">روزهای خاص هفته</option><option value="date_range">تاریخ و ساعت مشخص (تقویم)</option></select></div>' +
        '<div><label>دستور</label><select id="sc-act-' + esc(id) + '"><option value="cut_window">قطع برق در این بازه (و وصل پس از پایان)</option><option value="run_window">فقط در این بازه روشن باشد</option></select></div>' +
        '<div id="sc-time-box-' + esc(id) + '" style="display:flex;gap:6px;">' +
          '<div style="flex:1"><label>از ساعت</label><input id="sc-smin-' + esc(id) + '" type="time" dir="ltr" value="14:00" /></div>' +
          '<div style="flex:1"><label>تا ساعت</label><input id="sc-emin-' + esc(id) + '" type="time" dir="ltr" value="18:00" /></div>' +
        '</div>' +
      '</div>' +
      '<div id="sc-days-box-' + esc(id) + '" style="display:none;margin-bottom:8px;flex-wrap:wrap;gap:6px;">' +
        '<label class="day-chk"><input type="checkbox" value="6" checked /> شنبه</label>' +
        '<label class="day-chk"><input type="checkbox" value="0" checked /> یکشنبه</label>' +
        '<label class="day-chk"><input type="checkbox" value="1" checked /> دوشنبه</label>' +
        '<label class="day-chk"><input type="checkbox" value="2" checked /> سه‌شنبه</label>' +
        '<label class="day-chk"><input type="checkbox" value="3" checked /> چهارشنبه</label>' +
        '<label class="day-chk"><input type="checkbox" value="4" /> پنج‌شنبه</label>' +
        '<label class="day-chk"><input type="checkbox" value="5" /> جمعه</label>' +
      '</div>' +
      '<div id="sc-date-box-' + esc(id) + '" style="display:none;margin-bottom:8px;" class="frow">' +
        '<div><label>تاریخ و ساعت شروع قطع/وصل</label><input id="sc-sdt-' + esc(id) + '" type="datetime-local" dir="ltr" /></div>' +
        '<div><label>تاریخ و ساعت پایان</label><input id="sc-edt-' + esc(id) + '" type="datetime-local" dir="ltr" /></div>' +
      '</div>' +
      '<button class="btn sec" type="submit">افزودن و اعمال زمان‌بند روی ESP32</button>' +
      '<span id="sc-msg-' + esc(id) + '" style="font-size:11px;margin-right:8px;color:#166534;"></span>' +
    '</form>' +
  '</div>';
}

function renderProtectionForm(id, d) {
  const p = d.prot || {};
  const df = dirtyFormCache[id] || {};
  const vTprot = df['pr-tprot-' + id] !== undefined ? df['pr-tprot-' + id] : (p.tProt !== false ? '1' : '0');
  const vTlim = df['pr-tlim-' + id] !== undefined ? df['pr-tlim-' + id] : (p.tLim ?? 70);
  const vToff = df['pr-toff-' + id] !== undefined ? df['pr-toff-' + id] : (p.tOff ?? 0);
  const vVprot = df['pr-vprot-' + id] !== undefined ? df['pr-vprot-' + id] : (p.vProt !== false ? '1' : '0');
  const vVmin = df['pr-vmin-' + id] !== undefined ? df['pr-vmin-' + id] : (p.vMin ?? 185);
  const vVmax = df['pr-vmax-' + id] !== undefined ? df['pr-vmax-' + id] : (p.vMax ?? 250);
  const vVrest = df['pr-vrest-' + id] !== undefined ? df['pr-vrest-' + id] : (p.vRest ?? 15);
  const vPmode = df['pr-pmode-' + id] !== undefined ? df['pr-pmode-' + id] : String(Number(d.powerMode ?? 0));
  const vPdel = df['pr-pdel-' + id] !== undefined ? df['pr-pdel-' + id] : (p.pwrDelay ?? 5);
  const vRelLogic = df['pr-rellogic-' + id] !== undefined ? df['pr-rellogic-' + id] : String(Number(d.relayLogicMode ?? 0));
  const vMinU = df['pr-minu-' + id] !== undefined ? df['pr-minu-' + id] : (p.minUser || 'root');

  return '<div class="subcard">' +
    '<h3 style="margin:0 0 8px;font-size:14px;">🛡️ تنظیمات حفاظت دما، بازه ولتاژ و منطق رله</h3>' +
    '<form class="prot-cfg-form" data-dev="' + esc(id) + '">' +
      '<div class="frow">' +
        '<div><label>حفاظت دما (قفل دائمی)</label><select id="pr-tprot-' + esc(id) + '"><option value="1" ' + (vTprot === '1' ? 'selected' : '') + '>فعال (پیشنهادی)</option><option value="0" ' + (vTprot === '0' ? 'selected' : '') + '>غیرفعال</option></select></div>' +
        '<div><label>حد قطع دمای باکس (°C)</label><input id="pr-tlim-' + esc(id) + '" type="number" step="0.5" dir="ltr" value="' + esc(vTlim) + '" /></div>' +
        '<div><label>کالیبراسیون سنسور دما (°C)</label><input id="pr-toff-' + esc(id) + '" type="number" step="0.5" dir="ltr" value="' + esc(vToff) + '" /></div>' +
        '<div><label>حفاظت ولتاژ</label><select id="pr-vprot-' + esc(id) + '"><option value="1" ' + (vVprot === '1' ? 'selected' : '') + '>فعال (پیشنهادی)</option><option value="0" ' + (vVprot === '0' ? 'selected' : '') + '>غیرفعال</option></select></div>' +
        '<div><label>حداقل ولتاژ مجاز (V)</label><input id="pr-vmin-' + esc(id) + '" type="number" step="1" dir="ltr" value="' + esc(vVmin) + '" /></div>' +
        '<div><label>حداکثر ولتاژ مجاز (V)</label><input id="pr-vmax-' + esc(id) + '" type="number" step="1" dir="ltr" value="' + esc(vVmax) + '" /></div>' +
        '<div><label>زمان پایداری ولتاژ قبل از وصل (ثانیه)</label><input id="pr-vrest-' + esc(id) + '" type="number" min="3" max="1800" dir="ltr" value="' + esc(vVrest) + '" /></div>' +
      '</div>' +
      '<div class="frow">' +
        '<div><label>حالت تحریک رله (GPIO23)</label><select id="pr-rellogic-' + esc(id) + '"><option value="0" ' + (vRelLogic === '0' ? 'selected' : '') + '>Open-Drain Hi-Z (پیش‌فرض ماژول 2TY)</option><option value="1" ' + (vRelLogic === '1' ? 'selected' : '') + '>Active-LOW (خروجی 0/3.3V)</option><option value="2" ' + (vRelLogic === '2' ? 'selected' : '') + '>Active-HIGH (رله 3.3V مثبت)</option></select></div>' +
        '<div><label>رفتار رله پس از قطع/وصل برق</label><select id="pr-pmode-' + esc(id) + '"><option value="0" ' + (vPmode === '0' ? 'selected' : '') + '>خاموش بماند</option><option value="1" ' + (vPmode === '1' ? 'selected' : '') + '>روشن خودکار</option><option value="2" ' + (vPmode === '2' ? 'selected' : '') + '>مطابق آخرین وضعیت (حافظه‌دار)</option></select></div>' +
        '<div><label>تاخیر استارتاپ اولیه (ثانیه)</label><input id="pr-pdel-' + esc(id) + '" type="number" min="0" max="600" dir="ltr" value="' + esc(vPdel) + '" /></div>' +
        '<div><label>نام کاربری پیش‌فرض ماینرها</label><input id="pr-minu-' + esc(id) + '" dir="ltr" value="' + esc(vMinU) + '" /></div>' +
        '<div><label>رمز پیش‌فرض ماینرها (اختیاری)</label><input id="pr-minp-' + esc(id) + '" type="password" dir="ltr" placeholder="پیش‌فرض root" /></div>' +
      '</div>' +
      '<button class="btn on" type="submit">ذخیره و ارسال تنظیمات حفاظت روی باکس</button>' +
      '<span id="pr-msg-' + esc(id) + '" style="font-size:11px;margin-right:8px;color:#166534;"></span>' +
    '</form>' +
  '</div>';
}

function renderMinerDetailRow(devId, m) {
  const key = devId + '|' + m.ip;
  const psu = m.psu || {};
  const fans = Array.isArray(m.fans) ? m.fans : (m.fan ? [m.fan] : []);
  const boards = Array.isArray(m.boards) ? m.boards : [];
  const pools = Array.isArray(m.pools) ? m.pools : [];
  const showPoolEdit = Boolean(editingPoolMiner[key]);

  const boardHtml = boards.length
    ? boards.map(b => '<span class="pill-info">Board #' + esc(b.idx) + ': ' + esc(b.th || 0) + ' TH · Chip ' + esc(b.chip || 0) + '°C · PCB ' + esc(b.pcb || 0) + '°C</span>').join(' ')
    : '<span style="color:#64748b;font-size:11px;">اطلاعات تفکیکی هش‌برد دریافت نشده</span>';

  const poolsHtml = pools.length
    ? pools.map((pl, i) => '<div style="font-size:11px;direction:ltr;">P' + (i + 1) + ' [' + esc(pl.status || '-') + ']: ' + esc(pl.url || '-') + ' | Worker: ' + esc(pl.user || '-') + '</div>').join('')
    : '<div style="font-size:11px;direction:ltr;">Pool: ' + esc(m.pool || '-') + ' (' + esc(m.poolUser || '-') + ')</div>';

  const vinVal = Number(psu.vin || m.vin || 0);
  const iinVal = Number(psu.iin || m.iin || 0);
  const wattVal = Number(psu.watt || m.watt || 0);
  const voutVal = Number(psu.vout || 0);
  const wattPct = Math.min(100, Math.round((wattVal / 4000) * 100));
  const accVal = Number(m.acc || 0);
  const rejVal = Number(m.rej || 0);
  const hwVal = Number(m.hw || 0);
  const upMins = Math.round(Number(m.up || 0) / 60);
  const shareSum = Math.max(1, accVal + rejVal);
  const accPct = Math.round((accVal / shareSum) * 100);

  const metricsPanel =
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-top:8px;">' +
      '<div style="background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;">' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;font-weight:bold;color:#0f172a;"><span>پاور دستگاه (PSU)</span><span dir="ltr">' + esc(wattVal) + ' W</span></div>' +
        '<svg viewBox="0 0 200 10" style="width:100%;height:10px;margin:5px 0;display:block;"><rect x="0" y="0" width="200" height="10" rx="5" fill="#e2e8f0"/><rect x="0" y="0" width="' + (wattPct * 2) + '" height="10" rx="5" fill="' + (wattPct > 88 ? '#dc2626' : '#0284c7') + '"/></svg>' +
        '<div style="font-size:11px;color:#334155;" dir="ltr">Vin: <b>' + esc(vinVal) + 'V</b> · Iin: <b>' + esc(iinVal) + 'A</b> · Vout: <b>' + esc(voutVal) + 'V</b></div>' +
      '</div>' +
      '<div style="background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;">' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;font-weight:bold;color:#0f172a;"><span>سلامت استخر و آپ‌تایم</span><span dir="ltr">' + esc(upMins) + ' min</span></div>' +
        '<svg viewBox="0 0 200 10" style="width:100%;height:10px;margin:5px 0;display:block;"><rect x="0" y="0" width="200" height="10" rx="5" fill="#fee2e2"/><rect x="0" y="0" width="' + (accPct * 2) + '" height="10" rx="5" fill="#16a34a"/></svg>' +
        '<div style="font-size:11px;" dir="ltr">Acc: <b style="color:#15803d">' + esc(accVal) + '</b> · Rej: <b style="color:' + (rejVal > 0 ? '#dc2626' : '#334155') + '">' + esc(rejVal) + '</b> · HW: <b style="color:' + (hwVal > 0 ? '#dc2626' : '#334155') + '">' + esc(hwVal) + '</b></div>' +
      '</div>' +
    '</div>';

  const poolFormHtml = showPoolEdit
    ? '<form class="miner-pool-form" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '" style="margin-top:8px;padding:8px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;">' +
        '<div style="font-weight:bold;font-size:12px;margin-bottom:6px;">تغییر یا جایگزینی استخر ماینر <code dir="ltr">' + esc(m.ip) + '</code>:</div>' +
        '<div class="frow">' +
          '<div><label>آدرس استخر ۱ (Pool 1 URL)</label><input id="mp-u1-' + esc(m.ip) + '" dir="ltr" value="' + esc((pools[0] && pools[0].url) || (m.pool && m.pool !== '-' ? m.pool : '')) + '" placeholder="stratum+tcp://..." required /></div>' +
          '<div><label>نام ورکر ۱ (Worker 1)</label><input id="mp-w1-' + esc(m.ip) + '" dir="ltr" value="' + esc((pools[0] && pools[0].user) || m.poolUser || '') + '" required /></div>' +
          '<div><label>رمز استخر ۱</label><input id="mp-p1-' + esc(m.ip) + '" dir="ltr" value="x" /></div>' +
        '</div>' +
        '<div class="frow">' +
          '<div><label>استخر ۲ (Backup URL - اختیاری)</label><input id="mp-u2-' + esc(m.ip) + '" dir="ltr" value="' + esc((pools[1] && pools[1].url) || '') + '" /></div>' +
          '<div><label>ورکر ۲</label><input id="mp-w2-' + esc(m.ip) + '" dir="ltr" value="' + esc((pools[1] && pools[1].user) || '') + '" /></div>' +
          '<div><label>رمز ۲</label><input id="mp-p2-' + esc(m.ip) + '" dir="ltr" value="x" /></div>' +
        '</div>' +
        '<button class="btn on" type="submit">ارسال تنظیمات جدید استخر</button> ' +
        '<button class="btn" type="button" data-act="closepool" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '">بستن</button>' +
      '</form>'
    : '';

  return '<tr style="background:#f8fafc;">' +
    '<td colspan="8">' +
      '<div style="display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:flex-start;">' +
        '<div style="flex:1;min-width:240px;">' +
          '<div style="font-size:11px;"><strong>هش‌بردها و دمای چیپ/برد:</strong> ' + boardHtml + '</div>' +
          '<div style="font-size:11px;margin-top:4px;"><strong>تمام فن‌ها (RPM):</strong> <span dir="ltr">' + esc(fans.join(' / ') || '-') + '</span> · <strong>فریمور:</strong> <span dir="ltr">' + esc(m.fw || '-') + '</span> · <strong>MAC:</strong> <span dir="ltr">' + esc(m.mac || '-') + '</span></div>' +
          metricsPanel +
          '<div style="margin-top:6px;"><strong>استخرها:</strong> ' + poolsHtml + '</div>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
          '<button class="btn sec" type="button" data-act="openpool" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '">تغییر استخر</button>' +
          '<button class="btn warnbtn" type="button" data-act="miner" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '" data-cmd="locate">چشمک LED</button>' +
          '<button class="btn" type="button" data-act="minermode" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '" data-mode="low">کم‌مصرف</button>' +
          '<button class="btn" type="button" data-act="minermode" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '" data-mode="normal">نرمال</button>' +
          '<button class="btn darkbtn" type="button" data-act="minerraw" data-dev="' + esc(devId) + '" data-ip="' + esc(m.ip) + '">ارسال دستور Raw</button>' +
        '</div>' +
      '</div>' +
      poolFormHtml +
    '</td>' +
  '</tr>';
}

function renderApp() {
  const data = lastData;
  if (!data || !currentUser) return;
  const isAdmin = currentUser.role === 'admin';

  document.getElementById('user-badge').textContent = (isAdmin ? 'مدیر کل: ' : 'کاربر: ') + (currentUser.displayName || currentUser.username);
  document.getElementById('admin-tabs').style.display = isAdmin ? 'flex' : 'none';

  const mqttBadge = document.getElementById('mqtt-badge');
  const syncBadge = document.getElementById('sync-badge');

  if (data.mqttConnected) {
    mqttBadge.className = 'badge b-ok';
    mqttBadge.textContent = 'بروکر سرور آنلاین ✅ (وضعیت باکس‌ها زیر هر کارت)';
  } else {
    mqttBadge.className = 'badge b-err';
    mqttBadge.textContent = 'عدم ارتباط سرور با بروکر MQTT';
  }
  syncBadge.textContent = 'آخرین بررسی: ' + fmtTime(data.serverTime);

  const root = document.getElementById('root');
  const usersPanel = document.getElementById('admin-users-panel');
  const ids = Object.keys(data.devices || {});

  renderCustomerAccountBar();
  renderFleetLocationBar(ids, data);

  if (isAdmin && activeAdminTab === 'users') {
    root.style.display = 'none';
    usersPanel.style.display = 'block';
    renderAdminUsersPanel();
    return;
  }
  root.style.display = 'block';
  usersPanel.style.display = 'none';

  if (!ids.length) {
    root.innerHTML =
      '<div class="card">' +
        '<h2 style="margin-top:0;font-size:16px;">هیچ باکسی در پنل شما ثبت نشده است یا هنوز متصل نشده</h2>' +
        '<p style="font-size:13px;color:#334155;">' + (isAdmin ? 'به‌محض اتصال اولین ESP32، کارت کنترل و حساب پیش‌فرض آن خودکار ساخته می‌شود.' : 'هنوز دستگاهی به حساب کاربری شما متصل نشده است.') + '</p>' +
      '</div>';
    return;
  }

  root.innerHTML = ids.map(id => {
    const d = data.devices[id] || {};
    const miners = data.minersByDevice[id] || [];
    const rules = (data.schedulesByDevice && data.schedulesByDevice[id]) || [];
    const fullHist = data.historyByDevice[id] || [];
    const hist = filterHistory(fullHist, data.serverTime);
    const events = data.eventsByDevice[id] || [];
    const connHist = (data.connHistoryByDevice && data.connHistoryByDevice[id]) || [];
    const loc = (isAdmin && data.locationsByDevice && data.locationsByDevice[id]) || {};
    const locHistory = (isAdmin && data.locationHistoryByDevice && data.locationHistoryByDevice[id]) || [];
    const owners = (isAdmin && data.ownersByDevice && data.ownersByDevice[id]) || [];
    const latestPt = hist.length ? hist[hist.length - 1] : null;
    const isFresh = Boolean(d.lastSeen && (data.serverTime - d.lastSeen < 18000));
    const isOnline = (d.status !== 'offline') && isFresh;
    const pCnt = Number(d.phaseCount || 3);

    const totalTH = miners.reduce((acc, m) => acc + Number(m.th || 0), 0);
    const totalWatts = miners.reduce((acc, m) => acc + Number((m.psu && m.psu.watt) || m.watt || 0), 0);
    const totalAmps = miners.reduce((acc, m) => acc + Number((m.psu && m.psu.iin) || m.iin || 0), 0);

    const pCfg = d.prot || {};
    const tLimVal = Number(pCfg.tLim ?? 70);
    const vMinVal = Number(pCfg.vMin ?? 185);
    const vMaxVal = Number(pCfg.vMax ?? 250);

    const voltSeries = [
      { key:'v1', label:'فاز L1', color:'#4f46e5', unit:'V' },
      ...(pCnt >= 2 ? [{ key:'v2', label:'فاز L2', color:'#0d9488', unit:'V' }] : []),
      ...(pCnt >= 3 ? [{ key:'v3', label:'فاز L3', color:'#d97706', unit:'V' }] : []),
    ];
    const tempSeries = [
      { key:'temp', label:'دمای باکس (DS18B20)', color:'#e11d48', unit:'°C' },
      { key:'minerMaxTemp', label:'دمای ماکزیمم ماینرها', color:'#ea580c', unit:'°C' },
    ];
    const powerSeries = [
      { key:'totalTH', label:'مجموع هش‌ریت (TH/s)', color:'#0284c7', unit:' TH' },
      { key:'relayScaled', label:'رله کنتاکتور (روشن=100)', color:'#16a34a', unit:'', step:true },
      { key:'lockScaled', label:'قفل ایمنی (فعال=80)', color:'#dc2626', unit:'', step:true },
    ];

    const scaledHist = hist.map(p => ({
      ts: p.ts,
      totalTH: p.totalTH || 0,
      relayScaled: p.relay ? 100 : 0,
      lockScaled: (p.thermalLock || p.voltLock) ? 80 : 0
    }));
    const latestPower = scaledHist.length ? scaledHist[scaledHist.length - 1] : null;

    const locks = [];
    if (d.thermalLock) locks.push('<span class="badge b-err">🔥 قفل دما فعال (ایراد را رفع و سپس روشن کنید)</span>');
    if (d.voltLock) locks.push('<span class="badge b-err">⚡ قفل ولتاژ: ' + esc(d.voltReason || 'خطا') + (d.voltStableRem ? (' · بازگشت خودکار در ' + esc(d.voltStableRem) + 'ثانیه') : '') + '</span>');
    if (d.schedOff) locks.push('<span class="badge b-warn">🗓️ قطع طبق زمان‌بند: ' + esc(d.schedLabel || '') + '</span>');
    if (!d.thermalLock && !d.voltLock && !d.schedOff) locks.push('<span class="badge b-ok">ایمنی مدار نرمال</span>');
    if (isAdmin && owners.length) {
      locks.push('<span class="badge b-info">مالک: ' + esc(owners.map(o => o.displayName).join('، ')) + '</span>');
    }

    const minerRows = miners.map(m => {
      const key = id + '|' + m.ip;
      const psu = m.psu || {};
      const watt = psu.watt || m.watt || 0;
      const vin = psu.vin || m.vin || 0;
      const iin = psu.iin || m.iin || 0;
      const chipT = m.chipTemp || m.temp || 0;
      const isExp = Boolean(expandedMiners[key]);
      return '<tr>' +
        '<td dir="ltr" style="font-family:monospace;font-weight:bold;">' + esc(m.ip) + '</td>' +
        '<td>' + esc((m.brand ? (m.brand + ' · ') : '') + (m.model || 'ASIC')) + '</td>' +
        '<td dir="ltr"><b>' + esc(m.th || 0) + '</b> TH/s</td>' +
        '<td dir="ltr">Chip: <b>' + esc(chipT) + '</b>°C<br/><span style="font-size:10px;color:#64748b">Max: ' + esc(m.temp || 0) + '°C</span></td>' +
        '<td dir="ltr">' + esc(m.fan || 0) + ' RPM</td>' +
        '<td dir="ltr">' + esc(vin) + 'V / ' + esc(iin) + 'A<br/><span style="font-size:10px;color:#64748b">' + esc(watt) + ' W</span></td>' +
        '<td dir="ltr" style="font-size:11px;">' + esc(m.pool || '-') + '</td>' +
        '<td>' +
          '<div style="display:flex;flex-wrap:wrap;gap:4px;">' +
            '<a class="btn darkbtn" href="/miner-viewer/' + encodeURIComponent(id) + '/' + encodeURIComponent(m.ip) + '" target="_blank" rel="noopener">صفحه وب ماینر ↗</a>' +
            '<button class="btn sec" data-act="toggleminer" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '">' + (isExp ? 'بستن جزئیات' : 'جزئیات/استخر') + '</button>' +
            '<button class="btn on" data-act="miner" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" data-cmd="wake">شروع</button>' +
            '<button class="btn off" data-act="miner" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" data-cmd="sleep">توقف</button>' +
            '<button class="btn" data-act="miner" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" data-cmd="reboot">ریبوت</button>' +
          '</div>' +
        '</td>' +
      '</tr>' + (isExp ? renderMinerDetailRow(id, m) : '');
    }).join('');

    const evHtml = events.slice(0, 40).map(ev => {
      const cls = ev.kind === 'err' ? 'ev ev-err' : ev.kind === 'ok' ? 'ev ev-ok' : ev.kind === 'warn' ? 'ev ev-warn' : 'ev';
      return '<div class="' + cls + '"><span>' + esc(ev.text) + '</span><span style="opacity:.75;white-space:nowrap" dir="ltr">' + esc(fmtDateTime(ev.ts)) + '</span></div>';
    }).join('');

    const connHtml = connHist.slice(0, 30).map(ch => {
      const isOff = ch.state === 'offline';
      return '<div class="ev ' + (isOff ? 'ev-err' : 'ev-ok') + '">' +
        '<span><b>' + (isOff ? '🔴 قطع ارتباط' : '🟢 اتصال مجدد') + '</b> — ' + esc(ch.reason || '-') + (ch.durMs ? (' (مدت قطعی: ' + esc(fmtDurFa(ch.durMs)) + ')') : '') + '</span>' +
        '<span style="opacity:.85;white-space:nowrap;font-family:monospace" dir="ltr">' + esc(fmtDateTime(ch.ts)) + '</span>' +
      '</div>';
    }).join('');

    const v1Text = Number(d.v1 || 0) < 8 ? (Number(d.v1 || 0) + ' V (بدون AC)') : (d.v1 + ' V');
    const tempText = d.sensorOk ? (d.temp + ' °C') : 'سنسور وصل نیست';

    const otaInfo = (data.otaStatusByDevice && data.otaStatusByDevice[id]) || null;
    const validLanIp = d.ip && /^(\\d{1,3}\\.){3}\\d{1,3}$/.test(String(d.ip));
    const lanLinkHtml = validLanIp
      ? ('<a href="http://' + esc(d.ip) + '/" target="_blank" rel="noopener" style="color:#0369a1;font-family:monospace;font-weight:bold;text-decoration:underline" dir="ltr">http://' + esc(d.ip) + '</a> · <a href="http://' + esc(id) + '.local/" target="_blank" rel="noopener" style="color:#0369a1;font-family:monospace" dir="ltr">http://' + esc(id) + '.local</a>')
      : '<code dir="ltr">-</code>';

    const notice = actionNoticeByDev[id] && (Date.now() - actionNoticeByDev[id].ts < 14000) ? actionNoticeByDev[id] : null;
    const offBannerHtml = !isOnline
      ? ('<div style="background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;padding:9px 12px;border-radius:10px;font-size:12px;margin-bottom:10px;font-weight:bold;">' +
          '🔴 ارتباط این باکس با سرور در حال حاضر قطع است! ' +
          'زمان دقیق قطعی: <span dir="ltr">' + esc(fmtDateTime(d.disconnectedAt || d.lastSeen)) + '</span>' +
          (d.disconnectedAt ? (' (مدت قطعی فعلی: ' + esc(fmtDurFa(Math.max(0, data.serverTime - d.disconnectedAt))) + ')') : '') +
          ' · علت: ' + esc(d.lastDisconnectReason || 'عدم دریافت تله‌متری') +
          '<div style="font-weight:normal;font-size:11px;margin-top:3px;color:#7f1d1d;">تا زمانی که باکس آنلاین نشود، فرمان‌های روشن/خاموش به آن نمی‌رسد. اگر به تازگی کد را آپلود کرده‌اید، یکی‌بودن رمز MQTT داخل کد ESP32 با رمز سرور (<code>/opt/silentsho-server/creds.json</code>) را در صفحه <code>/tech</code> چک کنید.</div>' +
        '</div>')
      : '';

    return '<div class="card">' +
      '<div class="card-head">' +
        '<div>' +
          '<h2 style="margin:0;font-size:16px;">باکس: <code dir="ltr">' + esc(id) + '</code> ' +
            '<span class="badge ' + (isOnline ? 'b-ok' : 'b-err') + '">' + (isOnline ? '🟢 آنلاین و متصل به سرور' : '🔴 ارتباط با سرور قطع است!') + '</span> ' +
            locks.join(' ') +
          '</h2>' +
          '<div style="font-size:11px;color:#475569;margin-top:5px;">' +
            'پنل محلی باکس: ' + lanLinkHtml +
            ' · آنتن: <span dir="ltr">' + esc(d.rssi ?? '-') + ' dBm</span>' +
            ' · آخرین پیام زنده: <b>' + esc(fmtDateTime(d.lastSeen)) + '</b> (' + esc(agoText(d.lastSeen, data.serverTime)) + ')' +
            (d.disconnectedAt ? (' · آخرین قطعی: <b style="color:#b91c1c">' + esc(fmtDateTime(d.disconnectedAt)) + '</b>') : '') +
            ' · دفعات قطعی: <b>' + esc(d.disconnectCount || 0) + '</b>' +
            (d.drops ? (' (گزارش برد: ' + esc(d.drops) + ')') : '') +
          '</div>' +
        '</div>' +
        '<div class="phase-bar">' +
          '<span>تعداد فاز فعال:</span>' +
          '<button class="rbtn ' + (pCnt === 1 ? 'active' : '') + '" data-act="phase" data-dev="' + esc(id) + '" data-val="1">۱ فاز (G34)</button>' +
          '<button class="rbtn ' + (pCnt === 2 ? 'active' : '') + '" data-act="phase" data-dev="' + esc(id) + '" data-val="2">۲ فاز</button>' +
          '<button class="rbtn ' + (pCnt === 3 ? 'active' : '') + '" data-act="phase" data-dev="' + esc(id) + '" data-val="3">۳ فاز</button>' +
        '</div>' +
      '</div>' +

      offBannerHtml +

      '<div class="grid">' +
        '<div class="stat"><div class="stat-k">رله / کنتاکتور</div><div class="stat-v" style="color:' + (d.relay ? '#15803d' : '#dc2626') + '">' + (d.relay ? 'روشن ⚡' : 'خاموش ⛔') + '</div><div class="stat-sub">GPIO23 (مد ' + esc(d.relayLogicMode ?? 0) + ')</div></div>' +
        '<div class="stat"><div class="stat-k">دمای باکس (DS18B20)</div><div class="stat-v">' + esc(tempText) + '</div><div class="stat-sub">حد قطع: ' + esc(tLimVal) + '°C (قفل دائمی)</div></div>' +
        '<div class="stat"><div class="stat-k">ولتاژ فاز ۱ (L1)</div><div class="stat-v" dir="ltr">' + esc(v1Text) + '</div><div class="stat-sub">بازه مجاز: ' + esc(vMinVal) + '–' + esc(vMaxVal) + 'V</div></div>' +
        (pCnt >= 2 ? '<div class="stat"><div class="stat-k">ولتاژ فاز ۲ (L2)</div><div class="stat-v" dir="ltr">' + esc(d.v2 ?? 0) + ' V</div><div class="stat-sub">G35 · خام: ' + esc(d.mv2 ?? '-') + ' mV</div></div>' : '') +
        (pCnt >= 3 ? '<div class="stat"><div class="stat-k">ولتاژ فاز ۳ (L3)</div><div class="stat-v" dir="ltr">' + esc(d.v3 ?? 0) + ' V</div><div class="stat-sub">G32 · خام: ' + esc(d.mv3 ?? '-') + ' mV</div></div>' : '') +
        '<div class="stat"><div class="stat-k">ماینرها / توان کل پاورها</div><div class="stat-v">' + miners.length + ' دستگاه · ' + Math.round(totalTH * 10) / 10 + ' TH/s</div><div class="stat-sub" dir="ltr">' + Math.round(totalWatts) + ' W · ' + (Math.round(totalAmps * 10) / 10) + ' A</div></div>' +
      '</div>' +

      '<div class="actions">' +
        '<button class="btn on" data-act="relay" data-dev="' + esc(id) + '" data-val="1">روشن کردن کنتاکتور</button>' +
        '<button class="btn off" data-act="relay" data-dev="' + esc(id) + '" data-val="0">خاموش کردن کنتاکتور</button>' +
        '<button class="btn warnbtn" data-act="relaytest" data-dev="' + esc(id) + '">تست رله ۶۰ ثانیه (بدون برق شهر)</button>' +
        '<button class="btn warnbtn" data-act="unlock" data-dev="' + esc(id) + '">تایید رفع ایراد و باز کردن قفل دما</button>' +
        '<button class="btn sec" data-act="scan" data-dev="' + esc(id) + '">اسکن مجدد تمام ماینرها</button>' +
        '<button class="btn" data-act="reboot" data-dev="' + esc(id) + '">ریبوت ESP32</button>' +
        '<button class="btn darkbtn" data-act="copyreport" data-dev="' + esc(id) + '">کپی گزارش کامل (لاگ + وضعیت)</button>' +
      '</div>' +
      (notice
        ? ('<div style="padding:8px 12px;border-radius:8px;font-size:12px;font-weight:bold;margin-bottom:10px;border:1px solid ' + (notice.ok ? '#86efac' : '#fca5a5') + ';background:' + (notice.ok ? '#dcfce7' : '#fee2e2') + ';color:' + (notice.ok ? '#166534' : '#991b1b') + ';">' + esc(notice.text) + '</div>')
        : '') +

      '<div class="two-col">' +
        renderProtectionForm(id, d) +
        renderSchedulePanel(id, d, rules) +
      '</div>' +

      '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;margin-bottom:12px;">' +
        '<div style="font-size:12px;font-weight:bold;align-self:center;min-width:170px;">تنظیم هات‌اسپات باکس (<span dir="ltr">' + esc(d.apSsid || 'SilentSho-Pro-Setup') + '</span>):</div>' +
        '<div style="width:170px"><label>نام جدید هات‌اسپات</label><input id="ap-ssid-' + esc(id) + '" dir="ltr" value="' + esc(d.apSsid || 'SilentSho-Pro-Setup') + '" /></div>' +
        '<div style="width:190px"><label>رمز جدید (خالی=بدون رمز | ≥۸ کاراکتر)</label><input id="ap-pass-' + esc(id) + '" dir="ltr" placeholder="' + (d.apProtected ? 'رمز تنظیم شده (تغییر؟)' : 'بدون رمز') + '" /></div>' +
        '<button class="btn sec" type="button" data-act="sethotspot" data-dev="' + esc(id) + '">اعمال نام و رمز هات‌اسپات</button>' +
        '<span id="ap-msg-' + esc(id) + '" style="font-size:11px;color:#0369a1;"></span>' +
      '</div>' +

      (isAdmin
        ? ('<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:#eff6ff;border:1px solid #93c5fd;border-radius:10px;padding:10px 12px;margin-bottom:12px;">' +
            '<div style="font-size:12px;font-weight:bold;color:#1e3a8a;">🔄 آپدیت فریمور ESP32 از راه دور از طریق سرور (Remote Server OTA):</div>' +
            '<input id="ota-file-' + esc(id) + '" type="file" accept=".bin" style="max-width:260px;background:#fff;" />' +
            '<button class="btn darkbtn" type="button" data-act="otaup" data-dev="' + esc(id) + '">آپلود فایل .bin و ارسال به باکس</button>' +
            '<span id="ota-msg-' + esc(id) + '" style="font-size:11px;font-weight:bold;color:#0369a1;">' +
              (otaInfo ? (esc(otaInfo.msg || otaInfo.state) + (otaInfo.pct != null ? (' — ' + esc(otaInfo.pct) + '%') : '')) : 'آماده برای آپدیت بی‌سیم') +
            '</span>' +
          '</div>')
        : '') +

      (isAdmin ? renderLocationCard(id, loc, locHistory) : '') +

      '<div class="range-bar">' +
        '<span style="font-size:12px;font-weight:bold;">نمودارهای تاریخچه (History) — تعداد نقاط: ' + fullHist.length + '</span>' +
        '<div class="range-btns">' +
          '<button class="rbtn ' + (selectedRangeMin === 15 ? 'active' : '') + '" data-act="range" data-val="15">۱۵ دقیقه اخیر</button>' +
          '<button class="rbtn ' + (selectedRangeMin === 60 ? 'active' : '') + '" data-act="range" data-val="60">۱ ساعت اخیر</button>' +
          '<button class="rbtn ' + (selectedRangeMin === 360 ? 'active' : '') + '" data-act="range" data-val="360">۶ ساعت اخیر</button>' +
          '<button class="rbtn ' + (selectedRangeMin === 0 ? 'active' : '') + '" data-act="range" data-val="0">کل تاریخچه</button>' +
        '</div>' +
      '</div>' +

      '<div class="charts-grid">' +
        '<div class="chart-box">' +
          '<div class="chart-head"><span class="chart-title">تاریخچه ولتاژ فازها (ولت AC)</span>' + renderLegend(voltSeries, latestPt) + '</div>' +
          renderSvgChart({ points: hist, minY: 0, maxY: 270, series: voltSeries, refs: [{ val: vMinVal, label: 'حداقل ' + vMinVal + 'V', color: '#dc2626' }, { val: vMaxVal, label: 'حداکثر ' + vMaxVal + 'V', color: '#dc2626' }] }) +
        '</div>' +
        '<div class="chart-box">' +
          '<div class="chart-head"><span class="chart-title">تاریخچه دما (باکس و ماینرها)</span>' + renderLegend(tempSeries, latestPt) + '</div>' +
          renderSvgChart({ points: hist, minY: 0, maxY: 95, series: tempSeries, refs: [{ val: tLimVal, label: 'حد قطع ' + tLimVal + '°C', color: '#dc2626' }] }) +
        '</div>' +
        '<div class="chart-box">' +
          '<div class="chart-head"><span class="chart-title">تاریخچه رله، قفل‌ها و هش‌ریت کل</span>' + renderLegend(powerSeries, latestPower) + '</div>' +
          renderSvgChart({ points: scaledHist, minY: 0, series: powerSeries }) +
        '</div>' +
      '</div>' +

      '<div class="split">' +
        '<div style="overflow-x:auto;">' +
          '<h3 style="margin:0 0 6px;font-size:14px;">ماینرهای شبکه محلی (' + miners.length + ') — کنترل کامل، پاور، استخر و دسترسی مستقیم صفحه وب</h3>' +
          '<table><thead><tr><th>IP</th><th>برند و مدل</th><th>هش‌ریت</th><th>دمای چیپ</th><th>فن ماکزیمم</th><th>پاور (V / A / W)</th><th>استخر فعال</th><th>کنترل کامل</th></tr></thead>' +
          '<tbody>' + (minerRows || '<tr><td colspan="8" style="text-align:center;color:#64748b">ماینری روی شبکه پیدا نشد یا در حال اسکن خودکار است...</td></tr>') + '</tbody></table>' +
          '<div style="margin-top:14px;">' +
            '<h3 style="margin:0 0 6px;font-size:14px;">🔌 تاریخچه دقیق قطع و وصل ارتباط با سرور (' + connHist.length + ')</h3>' +
            '<div class="ev-list" style="max-height:200px;">' + (connHtml || '<div class="ev">هنوز قطعی یا تغییر وضعیت ارتباطی ثبت نشده است.</div>') + '</div>' +
          '</div>' +
        '</div>' +
        '<div>' +
          '<h3 style="margin:0 0 6px;font-size:14px;">تاریخچه رخدادها و خطاها (' + events.length + ')</h3>' +
          '<div class="ev-list">' + (evHtml || '<div class="ev">هنوز رخدادی ثبت نشده است.</div>') + '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');
}

async function postJson(url, body, method, noticeDevId) {
  const res = await fetch(url, {
    method: method || 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  let j = null;
  try { j = await res.json(); } catch (e) {}
  if (noticeDevId && j) {
    if (j.offlineWarning || j.voltLockWarning) {
      actionNoticeByDev[noticeDevId] = { ok: false, text: j.warning, ts: Date.now() };
    } else if (j.ok) {
      actionNoticeByDev[noticeDevId] = { ok: true, text: '✅ دستور با موفقیت به باکس آنلاین ارسال شد.', ts: Date.now() };
    }
    renderApp();
  }
  setTimeout(load, 350);
  return res;
}

document.getElementById('login-form').addEventListener('submit', async function(e) {
  e.preventDefault();
  const errEl = document.getElementById('login-err');
  errEl.style.display = 'none';
  const username = document.getElementById('l-user').value.trim();
  const password = document.getElementById('l-pass').value;
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const j = await res.json();
    if (!res.ok) {
      errEl.textContent = j.error || 'خطا در ورود';
      errEl.style.display = 'block';
      return;
    }
    currentUser = j.user;
    document.getElementById('auth-view').style.display = 'none';
    document.getElementById('app-view').style.display = 'block';
    load();
  } catch (err) {
    errEl.textContent = 'عدم دسترسی به سرور';
    errEl.style.display = 'block';
  }
});

document.getElementById('guide-toggle-btn').addEventListener('click', function() {
  const g = document.getElementById('user-guide-box');
  g.style.display = g.style.display === 'none' ? 'block' : 'none';
});
document.getElementById('guide-close-btn').addEventListener('click', function() {
  document.getElementById('user-guide-box').style.display = 'none';
});

document.getElementById('logout-btn').addEventListener('click', async function() {
  await fetch('/api/logout', { method: 'POST' });
  currentUser = null;
  lastData = null;
  document.getElementById('app-view').style.display = 'none';
  document.getElementById('auth-view').style.display = 'block';
});

document.getElementById('admin-tabs').addEventListener('click', function(e) {
  const btn = e.target.closest('button[data-tab]');
  if (!btn) return;
  activeAdminTab = btn.getAttribute('data-tab');
  for (const b of document.querySelectorAll('#admin-tabs .tab-btn')) {
    b.classList.toggle('active', b === btn);
  }
  renderApp();
});

document.getElementById('root').addEventListener('input', function(e) {
  const form = e.target && e.target.closest('.prot-cfg-form');
  if (form && e.target.id) {
    const dev = form.getAttribute('data-dev');
    if (dev) {
      if (!dirtyFormCache[dev]) dirtyFormCache[dev] = {};
      dirtyFormCache[dev][e.target.id] = e.target.value;
    }
  }
});

document.getElementById('root').addEventListener('change', function(e) {
  const form = e.target && e.target.closest('.prot-cfg-form');
  if (form && e.target.id) {
    const dev = form.getAttribute('data-dev');
    if (dev) {
      if (!dirtyFormCache[dev]) dirtyFormCache[dev] = {};
      dirtyFormCache[dev][e.target.id] = e.target.value;
    }
  }
  const sel = e.target.closest('select[data-act="schedkind"]');
  if (!sel) return;
  const dev = sel.getAttribute('data-dev');
  const val = sel.value;
  const timeBox = document.getElementById('sc-time-box-' + dev);
  const daysBox = document.getElementById('sc-days-box-' + dev);
  const dateBox = document.getElementById('sc-date-box-' + dev);
  if (timeBox) timeBox.style.display = val === 'date_range' ? 'none' : 'flex';
  if (daysBox) daysBox.style.display = val === 'weekly' ? 'flex' : 'none';
  if (dateBox) dateBox.style.display = val === 'date_range' ? 'grid' : 'none';
});

document.getElementById('root').addEventListener('click', async function(e) {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.getAttribute('data-act');
  const dev = btn.getAttribute('data-dev');
  if (act === 'range') {
    selectedRangeMin = Number(btn.getAttribute('data-val') || 0);
    renderApp();
  } else if (act === 'relay') {
    postJson('/api/relay', { deviceId: dev, state: btn.getAttribute('data-val') === '1' }, 'POST', dev);
  } else if (act === 'relaytest') {
    postJson('/api/relay', { deviceId: dev, mode: 'test_60s' }, 'POST', dev);
  } else if (act === 'otaup') {
    const fi = document.getElementById('ota-file-' + dev);
    const msgEl = document.getElementById('ota-msg-' + dev);
    if (!fi || !fi.files || !fi.files[0]) {
      if (msgEl) msgEl.textContent = 'لطفاً ابتدا فایل .bin را انتخاب کنید';
      return;
    }
    const file = fi.files[0];
    if (msgEl) msgEl.textContent = 'در حال آپلود فایل (' + Math.round(file.size / 1024) + ' KB) به سرور...';
    try {
      const upRes = await fetch('/api/ota/upload?deviceId=' + encodeURIComponent(dev), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-OTA-Dev-Id': dev },
        body: file
      });
      const uj = await upRes.json();
      if (!upRes.ok) {
        if (msgEl) { msgEl.style.color = '#b91c1c'; msgEl.textContent = uj.error || 'خطا در آپلود OTA'; }
      } else {
        if (msgEl) { msgEl.style.color = '#15803d'; msgEl.textContent = 'فایل به باکس ارسال شد! منتظر دانلود ESP32...'; }
        setTimeout(load, 800);
      }
    } catch (err) {
      if (msgEl) { msgEl.style.color = '#b91c1c'; msgEl.textContent = 'خطای شبکه هنگام آپلود'; }
    }
  } else if (act === 'phase') {
    const val = Number(btn.getAttribute('data-val'));
    if (lastData && lastData.devices && lastData.devices[dev]) {
      lastData.devices[dev].phaseCount = val;
      renderApp();
    }
    postJson('/api/config', { deviceId: dev, config: { phaseCount: val } });
  } else if (act === 'scan') {
    postJson('/api/miner', { deviceId: dev, action: 'scan' });
  } else if (act === 'unlock') {
    postJson('/api/config', { deviceId: dev, config: { unlock: true } });
  } else if (act === 'reboot') {
    postJson('/api/config', { deviceId: dev, config: { reboot: true } });
  } else if (act === 'miner') {
    postJson('/api/miner', { deviceId: dev, ip: btn.getAttribute('data-ip'), action: btn.getAttribute('data-cmd') });
  } else if (act === 'minermode') {
    postJson('/api/miner', { deviceId: dev, ip: btn.getAttribute('data-ip'), action: 'power_mode', mode: btn.getAttribute('data-mode') });
  } else if (act === 'minerraw') {
    const mip = btn.getAttribute('data-ip');
    const rawCmd = window.prompt('دستور JSON پورت 4028 را وارد کنید:', '{"command":"summary"}');
    if (rawCmd) postJson('/api/miner', { deviceId: dev, ip: mip, action: 'raw', cmd: rawCmd });
  } else if (act === 'toggleminer') {
    const key = dev + '|' + btn.getAttribute('data-ip');
    expandedMiners[key] = !expandedMiners[key];
    renderApp();
  } else if (act === 'openpool') {
    const key = dev + '|' + btn.getAttribute('data-ip');
    editingPoolMiner[key] = true;
    expandedMiners[key] = true;
    renderApp();
  } else if (act === 'closepool') {
    const key = dev + '|' + btn.getAttribute('data-ip');
    editingPoolMiner[key] = false;
    renderApp();
  } else if (act === 'togglesched' || act === 'delsched') {
    const idx = Number(btn.getAttribute('data-idx'));
    const list = ((lastData && lastData.schedulesByDevice && lastData.schedulesByDevice[dev]) || []).slice();
    if (act === 'delsched') list.splice(idx, 1);
    else if (list[idx]) list[idx].enabled = list[idx].enabled === false;
    await postJson('/api/schedule', { deviceId: dev, schedules: list });
  } else if (act === 'sethotspot') {
    const s = document.getElementById('ap-ssid-' + dev).value.trim();
    const p = document.getElementById('ap-pass-' + dev).value;
    const msgEl = document.getElementById('ap-msg-' + dev);
    if (!s) { msgEl.textContent = 'نام هات‌اسپات خالی نباشد'; return; }
    if (p.length > 0 && p.length < 8) { msgEl.textContent = 'رمز هات‌اسپات یا خالی باشد یا حداقل ۸ کاراکتر!'; return; }
    postJson('/api/config', { deviceId: dev, config: { apSsid: s, apPass: p } });
    msgEl.textContent = 'ارسال شد به باکس ✅';
  } else if (act === 'saveloc') {
    const addr = document.getElementById('loc-addr-' + dev).value;
    const lat = document.getElementById('loc-lat-' + dev).value;
    const lon = document.getElementById('loc-lon-' + dev).value;
    postJson('/api/device-location', { deviceId: dev, addressNote: addr, manualLat: lat, manualLon: lon });
  } else if (act === 'browsergps') {
    const gEl = document.getElementById('gps-msg-' + dev);
    if (!navigator.geolocation) {
      gEl.textContent = 'مرورگر از GPS پشتیبانی نمی‌کند.';
      return;
    }
    gEl.textContent = 'در حال خواندن موقعیت دقیق گوشی/مرورگر...';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        postJson('/api/device-location', {
          deviceId: dev,
          browserLat: pos.coords.latitude,
          browserLon: pos.coords.longitude
        });
        gEl.textContent = 'موقعیت دقیق ثبت شد ✅';
      },
      () => {
        gEl.textContent = 'برای خواندن GPS مستقیم گوشی، آدرس سایت باید HTTPS باشد؛ روی HTTP مختصات را از گوگل‌مپ وارد کنید.';
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  } else if (act === 'lockbase') {
    postJson('/api/device-location', { deviceId: dev, lockBaseline: true });
  } else if (act === 'copyloc') {
    if (!currentUser || currentUser.role !== 'admin') return;
    const loc = (lastData && lastData.locationsByDevice && lastData.locationsByDevice[dev]) || {};
    const lh = (lastData && lastData.locationHistoryByDevice && lastData.locationHistoryByDevice[dev]) || [];
    const owners = (lastData && lastData.ownersByDevice && lastData.ownersByDevice[dev]) || [];
    const best = pickBestCoords(loc);
    const gmaps = (best.lat != null && best.lon != null) ? ('https://maps.google.com/?q=' + best.lat.toFixed(6) + ',' + best.lon.toFixed(6)) : '-';
    const aps = Array.isArray(loc.nearbyAps) ? loc.nearbyAps.map(a => (a.ssid || 'Hidden') + ' (' + a.mac + ', ' + a.rssi + 'dBm)').join(' ; ') : '-';
    const dossier = [
      '=== CONFIDENTIAL LOCATION DOSSIER: ' + dev + ' ===',
      'Owners: ' + (owners.map(o => o.displayName + (o.phone ? (' [' + o.phone + ']') : '')).join(', ') || 'Unassigned'),
      'First Seen: ' + (loc.firstSeenAt ? new Date(loc.firstSeenAt).toISOString() : '-'),
      'Last Check-in: ' + (loc.lastCheckinAt ? new Date(loc.lastCheckinAt).toISOString() : '-'),
      'Device Public IP: ' + (loc.publicIp || '-') + ' | Customer Browser IP: ' + (loc.customerIp || '-'),
      'City/Region/ISP: ' + [loc.country, loc.regionName || loc.customerRegion, loc.city || loc.customerCity].filter(Boolean).join(' / ') + ' | ISP: ' + (loc.isp || loc.customerIsp || '-'),
      'Router SSID/BSSID: ' + (loc.routerSsid || '-') + ' / ' + (loc.routerBssid || '-') + ' | Chip MAC: ' + (loc.chipMac || '-'),
      'Nearby APs: ' + aps,
      'Address Note: ' + (loc.addressNote || '-'),
      'Best Coords (' + best.source + '): ' + gmaps,
      'Relocation Alert: ' + (loc.relocatedAlert ? ('YES: ' + loc.relocatedReason) : 'NO'),
      '--- Location History Log ---',
      ...lh.map(x => '[' + new Date(x.ts).toISOString() + '] ' + x.source + ': ' + x.details)
    ].join('\\n');
    copyTextSafe(dossier, btn, 'کپی گزارش مستند مکان (حقوقی)');
  } else if (act === 'copyreport') {
    const isAdmin = currentUser && currentUser.role === 'admin';
    const d = (lastData && lastData.devices && lastData.devices[dev]) || {};
    const evs = (lastData && lastData.eventsByDevice && lastData.eventsByDevice[dev]) || [];
    const chs = (lastData && lastData.connHistoryByDevice && lastData.connHistoryByDevice[dev]) || [];
    const loc = (isAdmin && lastData && lastData.locationsByDevice && lastData.locationsByDevice[dev]) || {};
    const lines = [
      '=== SilentSho Pro Report (' + dev + ') ===',
      'Status: ' + (d.status || '-') + ' | LastLiveSeen: ' + fmtDateTime(d.lastSeen) + ' | DisconnectedAt: ' + fmtDateTime(d.disconnectedAt) + ' | Disconnects: ' + (d.disconnectCount || 0) + ' (ESP32 Drops: ' + (d.drops || 0) + ')',
      'LocalIP: ' + (d.ip || '-') + ' | RSSI: ' + (d.rssi ?? '-') + 'dBm | LastCmdNote: ' + (d.cmdNote || '-'),
      'Phases: ' + (d.phaseCount || 3) + ' | V1=' + d.v1 + 'V (raw=' + (d.mv1 ?? '-') + 'mV) | V2=' + d.v2 + 'V (raw=' + (d.mv2 ?? '-') + 'mV) | V3=' + d.v3 + 'V (raw=' + (d.mv3 ?? '-') + 'mV)',
      'DS18B20: ' + (d.sensorOk ? (d.temp + 'C') : 'DISCONNECTED') + ' | Relay: ' + (d.relay ? 'ON' : 'OFF') + ' | VoltLock: ' + (d.voltLock ? d.voltReason : 'NONE') + ' | ThermalLock: ' + Boolean(d.thermalLock),
      ...(isAdmin ? ['Location: ' + (loc.city || loc.customerCity || '-') + ' (' + (loc.isp || loc.customerIsp || '-') + ') | PublicIP: ' + (loc.publicIp || loc.customerIp || '-') + ' | BSSID: ' + (loc.routerBssid || '-')] : []),
      '--- Connection Drops & Reconnects ---',
      ...chs.slice(0, 15).map(x => '[' + fmtDateTime(x.ts) + '] ' + x.state.toUpperCase() + ' - ' + x.reason + (x.durMs ? (' (' + fmtDurFa(x.durMs) + ')') : '')),
      '--- Recent Events ---',
      ...evs.slice(0, 30).map(x => '[' + fmtDateTime(x.ts) + '] ' + x.text)
    ];
    copyTextSafe(lines.join('\\n'), btn, 'کپی گزارش کامل (لاگ + وضعیت)');
  }
});

document.getElementById('app-view').addEventListener('submit', async function(e) {
  if (e.target && e.target.classList.contains('prot-cfg-form')) {
    e.preventDefault();
    const dev = e.target.getAttribute('data-dev');
    const cfgPayload = {
      tempProtEnabled: document.getElementById('pr-tprot-' + dev).value === '1',
      tempLimit: Number(document.getElementById('pr-tlim-' + dev).value || 70),
      tempOffset: Number(document.getElementById('pr-toff-' + dev).value || 0),
      voltProtEnabled: document.getElementById('pr-vprot-' + dev).value === '1',
      voltMin: Number(document.getElementById('pr-vmin-' + dev).value || 185),
      voltMax: Number(document.getElementById('pr-vmax-' + dev).value || 250),
      voltRestoreSec: Number(document.getElementById('pr-vrest-' + dev).value || 15),
      relayLogicMode: Number(document.getElementById('pr-rellogic-' + dev).value || 0),
      powerMode: Number(document.getElementById('pr-pmode-' + dev).value || 0),
      powerOnDelaySec: Number(document.getElementById('pr-pdel-' + dev).value || 5),
      minerUser: document.getElementById('pr-minu-' + dev).value.trim()
    };
    const mPass = document.getElementById('pr-minp-' + dev).value;
    if (mPass) cfgPayload.minerPass = mPass;
    delete dirtyFormCache[dev];
    if (lastData && lastData.devices && lastData.devices[dev]) {
      const ld = lastData.devices[dev];
      ld.relayLogicMode = cfgPayload.relayLogicMode;
      ld.powerMode = cfgPayload.powerMode;
      if (!ld.prot) ld.prot = {};
      ld.prot.tProt = cfgPayload.tempProtEnabled;
      ld.prot.tLim = cfgPayload.tempLimit;
      ld.prot.tOff = cfgPayload.tempOffset;
      ld.prot.vProt = cfgPayload.voltProtEnabled;
      ld.prot.vMin = cfgPayload.voltMin;
      ld.prot.vMax = cfgPayload.voltMax;
      ld.prot.vRest = cfgPayload.voltRestoreSec;
      ld.prot.pwrDelay = cfgPayload.powerOnDelaySec;
      ld.prot.minUser = cfgPayload.minerUser;
    }
    await postJson('/api/config', { deviceId: dev, config: cfgPayload });
    const msg = document.getElementById('pr-msg-' + dev);
    if (msg) msg.textContent = 'تنظیمات با موفقیت روی سرور و باکس ذخیره شد ✅';
    return;
  }
  if (e.target && e.target.classList.contains('sched-add-form')) {
    e.preventDefault();
    const dev = e.target.getAttribute('data-dev');
    const kind = document.getElementById('sc-kind-' + dev).value;
    const action = document.getElementById('sc-act-' + dev).value;
    const name = document.getElementById('sc-name-' + dev).value.trim();
    const rule = { id: String(Date.now()).slice(-6), enabled: true, name, kind, action, daysMask: 127, startMin: 0, endMin: 0, startEpoch: 0, endEpoch: 0 };
    if (kind === 'date_range') {
      const sVal = document.getElementById('sc-sdt-' + dev).value;
      const eVal = document.getElementById('sc-edt-' + dev).value;
      if (!sVal || !eVal) return;
      rule.startEpoch = Math.floor(new Date(sVal).getTime() / 1000);
      rule.endEpoch = Math.floor(new Date(eVal).getTime() / 1000);
    } else {
      rule.startMin = parseTimeStrToMin(document.getElementById('sc-smin-' + dev).value);
      rule.endMin = parseTimeStrToMin(document.getElementById('sc-emin-' + dev).value);
      if (kind === 'weekly') {
        let mask = 0;
        for (const cb of document.querySelectorAll('#sc-days-box-' + dev + ' input[type="checkbox"]:checked')) {
          mask |= (1 << Number(cb.value));
        }
        rule.daysMask = mask;
      }
    }
    const curList = ((lastData && lastData.schedulesByDevice && lastData.schedulesByDevice[dev]) || []).slice();
    curList.push(rule);
    await postJson('/api/schedule', { deviceId: dev, schedules: curList });
    const msg = document.getElementById('sc-msg-' + dev);
    if (msg) msg.textContent = 'زمان‌بند ذخیره و روی ESP32 فعال شد ✅';
    return;
  }
  if (e.target && e.target.classList.contains('miner-pool-form')) {
    e.preventDefault();
    const dev = e.target.getAttribute('data-dev');
    const mip = e.target.getAttribute('data-ip');
    await postJson('/api/miner', {
      deviceId: dev,
      ip: mip,
      action: 'set_pools',
      p1u: document.getElementById('mp-u1-' + mip).value.trim(),
      p1w: document.getElementById('mp-w1-' + mip).value.trim(),
      p1p: document.getElementById('mp-p1-' + mip).value,
      p2u: document.getElementById('mp-u2-' + mip).value.trim(),
      p2w: document.getElementById('mp-w2-' + mip).value.trim(),
      p2p: document.getElementById('mp-p2-' + mip).value
    });
    editingPoolMiner[dev + '|' + mip] = false;
    renderApp();
    return;
  }
  if (e.target && e.target.id === 'my-account-form') {
    e.preventDefault();
    const payload = {
      currentPassword: document.getElementById('ma-cur').value,
      displayName: document.getElementById('ma-name') ? document.getElementById('ma-name').value.trim() : '',
      newPassword: document.getElementById('ma-newpw').value
    };
    const userEl = document.getElementById('ma-user');
    if (userEl) payload.newUsername = userEl.value.trim();
    const res = await fetch('/api/account', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const j = await res.json();
    const msg = document.getElementById('ma-msg');
    if (res.ok) {
      currentUser = j.user;
      msg.style.color = '#166534';
      msg.textContent = 'تغییرات حساب با موفقیت ذخیره شد ✅';
      setTimeout(load, 400);
    } else {
      msg.style.color = '#b91c1c';
      msg.textContent = j.error || 'خطا در تغییر اطلاعات حساب';
    }
    return;
  }
  if (e.target && e.target.id === 'create-user-form') {
    e.preventDefault();
    const body = {
      username: document.getElementById('cu-user').value.trim(),
      password: document.getElementById('cu-pass').value,
      displayName: document.getElementById('cu-name').value.trim(),
      phone: document.getElementById('cu-phone').value.trim(),
      assignedDevices: document.getElementById('cu-devs').value
    };
    const res = await fetch('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const j = await res.json();
    const msg = document.getElementById('cu-msg');
    if (res.ok) {
      msg.style.color = '#166534';
      msg.textContent = 'کاربر با موفقیت ساخته شد ✅';
      setTimeout(load, 400);
    } else {
      msg.style.color = '#b91c1c';
      msg.textContent = j.error || 'خطا در ساخت کاربر';
    }
  } else if (e.target && e.target.id === 'edit-user-form') {
    e.preventDefault();
    const orig = document.getElementById('eu-orig').value;
    const body = {
      newUsername: document.getElementById('eu-newuser').value.trim(),
      password: document.getElementById('eu-pass').value,
      displayName: document.getElementById('eu-name').value.trim(),
      phone: document.getElementById('eu-phone').value.trim(),
      assignedDevices: document.getElementById('eu-devs').value
    };
    const res = await fetch('/api/admin/users/' + encodeURIComponent(orig), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const j = await res.json();
    const msg = document.getElementById('eu-msg');
    if (res.ok) {
      msg.style.color = '#166534';
      msg.textContent = 'تغییرات کاربر ذخیره شد ✅';
      setTimeout(load, 400);
    } else {
      msg.style.color = '#b91c1c';
      msg.textContent = j.error || 'خطا در ویرایش کاربر';
    }
  } else if (e.target && e.target.id === 'geo-cfg-form') {
    e.preventDefault();
    const body = {
      googleApiKey: document.getElementById('geo-gkey').value.trim(),
      unwiredToken: document.getElementById('geo-utok').value.trim()
    };
    const res = await fetch('/api/admin/geo-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const msg = document.getElementById('geo-cfg-msg');
    if (res.ok) {
      msg.style.color = '#166534';
      msg.textContent = 'کلید مثلث‌بندی Wi-Fi ذخیره شد ✅';
      setTimeout(load, 400);
    }
  }
});

document.getElementById('admin-users-panel').addEventListener('click', async function(e) {
  if (e.target && e.target.id === 'add-dev-btn') {
    const devId = document.getElementById('new-dev-id').value.trim();
    if (!devId) return;
    await postJson('/api/admin/devices', { deviceId: devId });
    return;
  }
  if (e.target && e.target.id === 'eu-cancel') {
    document.getElementById('edit-user-card').style.display = 'none';
    return;
  }
  const btn = e.target.closest('button[data-uact]');
  if (!btn) return;
  const uact = btn.getAttribute('data-uact');
  const uname = btn.getAttribute('data-user');
  if (uact === 'openedit') {
    const card = document.getElementById('edit-user-card');
    card.style.display = 'block';
    document.getElementById('eu-orig').value = uname;
    document.getElementById('eu-orig-label').textContent = uname;
    document.getElementById('eu-newuser').value = uname;
    document.getElementById('eu-pass').value = '';
    document.getElementById('eu-name').value = btn.getAttribute('data-name') || '';
    document.getElementById('eu-phone').value = btn.getAttribute('data-phone') || '';
    document.getElementById('eu-devs').value = btn.getAttribute('data-devs') || '';
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (uact === 'deluser') {
    await fetch('/api/admin/users/' + encodeURIComponent(uname), { method: 'DELETE' });
    setTimeout(load, 300);
  }
});

const tipEl = document.getElementById('chart-tip');
document.getElementById('root').addEventListener('mousemove', function(e) {
  const slice = e.target.closest('.chart-slice');
  if (!slice) {
    tipEl.style.display = 'none';
    return;
  }
  tipEl.textContent = slice.getAttribute('data-tip') || '';
  tipEl.style.display = 'block';
  tipEl.style.left = Math.min(window.innerWidth - 260, e.clientX + 12) + 'px';
  tipEl.style.top = Math.max(10, e.clientY - 34) + 'px';
});
document.getElementById('root').addEventListener('mouseleave', function() {
  tipEl.style.display = 'none';
});

function hasFocusedInputInside(containerId) {
  const active = document.activeElement;
  if (!active) return false;
  const tag = (active.tagName || '').toLowerCase();
  if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return false;
  const box = document.getElementById(containerId);
  return Boolean(box && box.contains(active));
}

async function load() {
  try {
    const res = await fetch('/api/state');
    if (res.status === 401) {
      currentUser = null;
      document.getElementById('app-view').style.display = 'none';
      document.getElementById('auth-view').style.display = 'block';
      return;
    }
    const json = await res.json();
    lastData = json;
    currentUser = json.user;
    document.getElementById('auth-view').style.display = 'none';
    document.getElementById('app-view').style.display = 'block';
    if (!hasFocusedInputInside('app-view')) {
      renderApp();
    }
  } catch (err) {
    if (document.getElementById('mqtt-badge')) {
      document.getElementById('mqtt-badge').className = 'badge b-err';
      document.getElementById('mqtt-badge').textContent = 'عدم دسترسی موقت به API سرور';
    }
  }
}

load();
setInterval(load, 3000);
</script>
</body>
</html>`;
}

export function generateDashboardUpdateScript(cfg: ServerSetupConfig): string {
  const ip = (cfg.serverIp || '185.43.33.11').trim();
  const mqttPort = cfg.mqttPort || 1883;
  const webPort = cfg.webPort || 3000;
  const fallbackUser = (cfg.mqttUser || 'silentsho_admin').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const fallbackPass = (cfg.mqttPass || '').trim().replace(/['"\\$`]/g, '');
  const serverJs = buildServerJsCode(webPort, mqttPort);
  const indexHtml = buildDashboardHtml();

  return `cat << 'UPD_EOF' > /root/update-silentsho-ui.sh
#!/usr/bin/env bash
set -e

mkdir -p /opt/silentsho-server/public
cd /opt/silentsho-server

# حفظ خودکار نام کاربری و رمز قبلی MQTT سرور (اگر از قبل نصب شده باشد)
USE_USER="${fallbackUser}"
USE_PASS="${fallbackPass}"
if [ -f /opt/silentsho-server/creds.json ]; then
  U1=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('/opt/silentsho-server/creds.json','utf8'));if(c.user)process.stdout.write(c.user)}catch{}" 2>/dev/null || true)
  P1=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('/opt/silentsho-server/creds.json','utf8'));if(c.pass)process.stdout.write(c.pass)}catch{}" 2>/dev/null || true)
  [ -n "$U1" ] && USE_USER="$U1"
  [ -n "$P1" ] && USE_PASS="$P1"
elif [ -f /opt/silentsho-server/server.js ]; then
  U2=$(node -e "try{const s=require('fs').readFileSync('/opt/silentsho-server/server.js','utf8');const m=s.match(/username:\\s*'([^']+)'/);if(m)process.stdout.write(m[1])}catch{}" 2>/dev/null || true)
  P2=$(node -e "try{const s=require('fs').readFileSync('/opt/silentsho-server/server.js','utf8');const m=s.match(/password:\\s*'([^']+)'/);if(m)process.stdout.write(m[1])}catch{}" 2>/dev/null || true)
  [ -n "$U2" ] && USE_USER="$U2"
  [ -n "$P2" ] && USE_PASS="$P2"
fi

node -e "require('fs').writeFileSync('/opt/silentsho-server/creds.json', JSON.stringify({user: process.argv[1], pass: process.argv[2]}, null, 2))" "$USE_USER" "$USE_PASS"

cat << 'SRV_EOF' > /opt/silentsho-server/server.js
${serverJs}
SRV_EOF

cat << 'HTML_EOF' > /opt/silentsho-server/public/index.html
${indexHtml}
HTML_EOF

pm2 restart silentsho-server || pm2 start /opt/silentsho-server/server.js --name silentsho-server
pm2 save

echo ""
echo "=================================================="
echo "  پنل جامع v8 (تست ۶۰ ثانیه رله، آپدیت سرور OTA، منطق Hi-Z رله و کش حفاظت پایدار) نصب شد!"
echo "  آدرس ورود به پنل وب: http://${ip}:${webPort}"
echo "  ورود مدیر کل (شما) -> نام کاربری: admin"
echo "  رمز عبور مدیر کل (و MQTT):        $USE_PASS"
echo "  ورود مشتری -> نام کاربری: کد یکتای باکس | رمز پیش‌فرض: silentsho"
echo "=================================================="
UPD_EOF
bash /root/update-silentsho-ui.sh`;
}

export function generateServerInstallerScript(cfg: ServerSetupConfig): string {
  const ip = (cfg.serverIp || '185.43.33.11').trim();
  const mqttPort = cfg.mqttPort || 1883;
  const webPort = cfg.webPort || 3000;
  const user = (cfg.mqttUser || 'silentsho_admin').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const pass = (cfg.mqttPass || '').trim().replace(/['"\\$`]/g, '');
  const serverJs = buildServerJsCode(webPort, mqttPort);
  const indexHtml = buildDashboardHtml();

  return `cat << 'INSTALL_EOF' > /root/install-silentsho.sh
#!/usr/bin/env bash
set -e

echo "=================================================="
echo "  نصب خودکار سرور تجاری چندکاربره SilentSho Pro v8 + MQTT + OTA"
echo "  Ubuntu 22.04 LTS | Server IP: ${ip}"
echo "=================================================="

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg ufw mosquitto mosquitto-clients

# ۱) تنظیم فایروال ایمن (اول پورت 22 باز می‌شود تا ارتباط PuTTY قطع نشود!)
ufw allow 22/tcp
ufw allow ${mqttPort}/tcp
ufw allow ${webPort}/tcp
ufw --force enable

# ۲) تنظیم رمز عبور و کانفیگ بروکر MQTT (Mosquitto)
touch /etc/mosquitto/passwd
mosquitto_passwd -b /etc/mosquitto/passwd "${user}" "${pass}"

cat << 'MOSQ_CONF' > /etc/mosquitto/conf.d/silentsho.conf
listener ${mqttPort} 0.0.0.0
allow_anonymous false
password_file /etc/mosquitto/passwd
MOSQ_CONF

systemctl enable mosquitto
systemctl restart mosquitto

# ۳) نصب Node.js 20 LTS و PM2 برای پنل مدیریت تجاری
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

# ۴) ساخت اپلیکیشن سرور مرکزی و داشبورد چندکاربره
mkdir -p /opt/silentsho-server/public
cd /opt/silentsho-server

cat << 'PKG_EOF' > package.json
{
  "name": "silentsho-pro-server",
  "version": "8.0.0",
  "private": true,
  "dependencies": {
    "express": "^4.21.2",
    "mqtt": "^5.10.1"
  }
}
PKG_EOF

npm install --omit=dev

node -e "require('fs').writeFileSync('/opt/silentsho-server/creds.json', JSON.stringify({user: process.argv[1], pass: process.argv[2]}, null, 2))" "${user}" "${pass}"

cat << 'SRV_EOF' > server.js
${serverJs}
SRV_EOF

cat << 'HTML_EOF' > public/index.html
${indexHtml}
HTML_EOF

pm2 delete silentsho-server >/dev/null 2>&1 || true
pm2 start server.js --name silentsho-server
pm2 save
pm2 startup systemd -u root --hp /root | tail -n 1 | bash || true

echo ""
echo "=================================================="
echo "  نصب با موفقیت کامل شد!"
echo "  آدرس ورود به پنل وب: http://${ip}:${webPort}"
echo "  نام کاربری مدیر کل (شما): admin"
echo "  رمز عبور مدیر کل و MQTT:   ${pass}"
echo "  نام کاربری MQTT بردها:     ${user}"
echo "  ورود مشتریان -> نام کاربری: کد یکتای باکس | رمز پیش‌فرض: silentsho"
echo "=================================================="
INSTALL_EOF
bash /root/install-silentsho.sh`;
}
