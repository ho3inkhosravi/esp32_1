export interface ServerSetupConfig {
  serverIp: string;
  mqttPort: number;
  webPort: number;
  mqttUser: string;
  mqttPass: string;
}

export const FIXED_MQTT_USER = 'silentsho_admin';

export function generateRandomMqttPassword(length = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    const idx = Math.floor(Math.random() * chars.length);
    result += chars[idx];
  }
  return result;
}

function buildServerJsCode(webPort: number, mqttPort: number, serverIp = '185.43.33.11'): string {
  const safePublicIp = String(serverIp || '185.43.33.11').trim().replace(/[^a-zA-Z0-9.:-]/g, '');
  return `const express = require('express');
const mqtt = require('mqtt');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const https = require('https');
const zlib = require('zlib');

const PORT = ${webPort};
const DEFAULT_PUBLIC_IP = '${safePublicIp}';
const MQTT_URL = 'mqtt://127.0.0.1:${mqttPort}';
const TUNNEL_PORT = Number(process.env.TUNNEL_PORT || 1884);
const CREDS_FILE = path.join(__dirname, 'creds.json');
const DB_FILE = path.join(__dirname, 'state.json');
const SESSIONS_FILE = path.join(__dirname, 'sessions.json');
const OTA_DIR = path.join(__dirname, 'ota_bins');
const FW_ARCHIVE_DIR = path.join(__dirname, 'firmware_archive');
try { fs.mkdirSync(OTA_DIR, { recursive: true }); } catch (e) {}
try { fs.mkdirSync(FW_ARCHIVE_DIR, { recursive: true }); } catch (e) {}
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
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
const minerMetaByDevice = {};
const richMinersUpdatedAt = {};
const schedulesByDevice = {};
const historyByDevice = {};
const eventsByDevice = {};
const connHistoryByDevice = {};
const locationsByDevice = {};
const locationHistoryByDevice = {};
const otaStatusByDevice = {};
const fwHistoryByDevice = {};
const lastScanInfoByDevice = {};
const poolStabilityByDevice = {};
let fwArchive = [];
let otaBinLibrary = [];
let otaConfig = { publicBaseUrl: '', usePlainFwPath: false };
const boxConfigLockUntil = {};
const users = {};
let geoConfig = { googleApiKey: '', unwiredToken: '' };
const sessions = new Map();
const minerAuthBySid = new Map();
const pendingProxyReqs = new Map();
const ipGeoCache = new Map();

function loadSessions() {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    if (raw && typeof raw === 'object') {
      for (const [sid, s] of Object.entries(raw)) {
        if (!sid || !s || !s.username) continue;
        const createdAt = Number(s.createdAt || 0);
        if (createdAt > 0 && (now - createdAt) < SESSION_TTL_MS) {
          sessions.set(sid, { username: String(s.username), createdAt });
        }
      }
    }
  } catch (e) {}
}

function saveSessionsNow() {
  try {
    const obj = {};
    const now = Date.now();
    for (const [sid, s] of sessions.entries()) {
      if (s && s.username && (now - Number(s.createdAt || 0)) < SESSION_TTL_MS) {
        obj[sid] = s;
      }
    }
    const tmp = SESSIONS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch (e) {}
}
loadSessions();

const lastHistorySavedAt = {};
const prevRuntime = {};

let mqttConnected = false;
let mqttLastError = '';

// ================= تونل معکوس باینری TCP (بدون MQTT و بدون Base64) =================
const TUNNEL_DEVICE_RE = /^[a-zA-Z0-9_.-]{1,40}$/;
const TUNNEL_MAX_CONCURRENT = 2;
const TUNNEL_MAX_QUEUE = 30;
const TUNNEL_QUEUE_WAIT_MS = 18000;
const TUNNEL_HANDSHAKE_MS = 6000;
const TUNNEL_IDLE_MS = 22000;
const TUNNEL_MAX_HEADER_LINE = 256;
const TUNNEL_MAX_REWRITE_BYTES = 2 * 1024 * 1024;
const TUNNEL_MAX_RESP_HEADERS = 32 * 1024;

const tunnelCtlByDevice = new Map();
const pendingTunnelStreams = new Map();
const tunnelQueues = new Map();

function safeCredEq(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isTunnelConnected(devId) {
  const entry = tunnelCtlByDevice.get(devId);
  if (!entry || !entry.socket || entry.socket.destroyed) return false;
  return (Date.now() - entry.lastSeen) < 45000;
}

function getTunnelQueue(devId) {
  let q = tunnelQueues.get(devId);
  if (!q) {
    q = { active: 0, waiters: [] };
    tunnelQueues.set(devId, q);
  }
  return q;
}

function drainTunnelQueue(devId) {
  const q = tunnelQueues.get(devId);
  if (!q) return;
  while (q.active < TUNNEL_MAX_CONCURRENT && q.waiters.length > 0) {
    const w = q.waiters.shift();
    if (w.cancelled) continue;
    clearTimeout(w.timer);
    q.active++;
    w.resolve(() => {
      q.active = Math.max(0, q.active - 1);
      setImmediate(() => drainTunnelQueue(devId));
    });
  }
}

function acquireTunnelSlot(devId, abortSignalObj) {
  return new Promise((resolve, reject) => {
    const q = getTunnelQueue(devId);
    if (q.active < TUNNEL_MAX_CONCURRENT && q.waiters.length === 0) {
      q.active++;
      return resolve(() => {
        q.active = Math.max(0, q.active - 1);
        setImmediate(() => drainTunnelQueue(devId));
      });
    }
    if (q.waiters.length >= TUNNEL_MAX_QUEUE) {
      return reject(new Error('TUNNEL_QUEUE_FULL'));
    }
    const waiter = { cancelled: false, resolve, timer: null };
    waiter.timer = setTimeout(() => {
      waiter.cancelled = true;
      reject(new Error('TUNNEL_QUEUE_TIMEOUT'));
    }, TUNNEL_QUEUE_WAIT_MS);
    if (abortSignalObj) {
      abortSignalObj.cancelQueue = () => {
        if (!waiter.cancelled) {
          waiter.cancelled = true;
          clearTimeout(waiter.timer);
          reject(new Error('CLIENT_ABORTED'));
        }
      };
    }
    q.waiters.push(waiter);
  });
}

function openTunnelStream(devId, minerIp) {
  return new Promise((resolve, reject) => {
    const entry = tunnelCtlByDevice.get(devId);
    if (!entry || !entry.socket || entry.socket.destroyed) {
      return reject(new Error('TUNNEL_OFFLINE'));
    }
    const reqId = crypto.randomBytes(6).toString('hex');
    const timer = setTimeout(() => {
      if (pendingTunnelStreams.has(reqId)) {
        pendingTunnelStreams.delete(reqId);
        reject(new Error('TUNNEL_OPEN_TIMEOUT'));
      }
    }, TUNNEL_HANDSHAKE_MS);
    pendingTunnelStreams.set(reqId, { devId, resolve, reject, timer });
    try {
      entry.socket.write('OPEN ' + reqId + ' ' + minerIp + ' 80\\n');
    } catch (err) {
      clearTimeout(timer);
      pendingTunnelStreams.delete(reqId);
      reject(err);
    }
  });
}

const tunnelServer = net.createServer((sock) => {
  sock.setNoDelay(true);
  sock.setKeepAlive(true, 10000);
  let headerDone = false;
  let role = '';
  let boundDevId = '';
  let headBuf = Buffer.alloc(0);

  const hsTimer = setTimeout(() => {
    if (!headerDone) sock.destroy();
  }, TUNNEL_HANDSHAKE_MS);

  function onInitialData(chunk) {
    if (headerDone) return;
    headBuf = Buffer.concat([headBuf, chunk]);
    const nlIdx = headBuf.indexOf(10); // '\\n'
    if (nlIdx < 0) {
      if (headBuf.length > TUNNEL_MAX_HEADER_LINE) {
        clearTimeout(hsTimer);
        sock.destroy();
      }
      return;
    }
    headerDone = true;
    clearTimeout(hsTimer);
    sock.removeListener('data', onInitialData);

    const line = headBuf.slice(0, nlIdx).toString('utf8').replace(/\\r$/, '').trim();
    const leftover = headBuf.slice(nlIdx + 1);
    headBuf = Buffer.alloc(0);
    const parts = line.split(/\\s+/);
    const cmd = parts[0] || '';

    if (cmd === 'CTL' && parts.length >= 4) {
      const devId = parts[1];
      const u = parts[2];
      const p = parts[3];
      if (!TUNNEL_DEVICE_RE.test(devId) || !safeCredEq(u, creds.user) || !safeCredEq(p, creds.pass)) {
        return sock.destroy();
      }
      role = 'CTL';
      boundDevId = devId;
      const prev = tunnelCtlByDevice.get(devId);
      if (prev && prev.socket && prev.socket !== sock && !prev.socket.destroyed) {
        try { prev.socket.destroy(); } catch (e) {}
      }
      tunnelCtlByDevice.set(devId, { socket: sock, lastSeen: Date.now(), connectedAt: Date.now() });
      if (!devices[devId]) {
        devices[devId] = { deviceId: devId, status: 'online', lastSeen: Date.now() };
        pushEvent(devId, 'ok', '🔌 باکس جدید از طریق تونل TCP 1884 به‌طور خودکار شناسایی و ثبت شد');
      }
      ensureBoxUserAccount(devId);
      if (typeof maybeAutoResendOta === 'function') maybeAutoResendOta(devId);
      scheduleSaveState();
      console.log('[tunnel] CTL connected:', devId);

      let pingBuf = leftover.toString('utf8');
      sock.on('data', (c) => {
        const cur = tunnelCtlByDevice.get(devId);
        if (cur && cur.socket === sock) cur.lastSeen = Date.now();
        pingBuf += c.toString('utf8');
        if (pingBuf.length > 512) pingBuf = pingBuf.slice(-128);
        if (pingBuf.includes('PING')) pingBuf = '';
      });
      sock.setTimeout(50000, () => sock.destroy());
      sock.on('close', () => {
        const cur = tunnelCtlByDevice.get(devId);
        if (cur && cur.socket === sock) {
          tunnelCtlByDevice.delete(devId);
          console.log('[tunnel] CTL closed:', devId);
        }
      });
      sock.on('error', () => {});
      return;
    }

    if (cmd === 'DATA' && parts.length >= 5) {
      const devId = parts[1];
      const u = parts[2];
      const p = parts[3];
      const reqId = parts[4];
      if (!TUNNEL_DEVICE_RE.test(devId) || !safeCredEq(u, creds.user) || !safeCredEq(p, creds.pass)) {
        return sock.destroy();
      }
      const pending = pendingTunnelStreams.get(reqId);
      if (!pending || pending.devId !== devId) {
        return sock.destroy();
      }
      pendingTunnelStreams.delete(reqId);
      clearTimeout(pending.timer);
      role = 'DATA';
      boundDevId = devId;
      pending.resolve({ socket: sock, leftover });
      return;
    }

    if (cmd === 'FAIL' && parts.length >= 5) {
      const devId = parts[1];
      const u = parts[2];
      const p = parts[3];
      const reqId = parts[4];
      const reason = parts[5] || 'CONNECT_FAIL';
      if (!TUNNEL_DEVICE_RE.test(devId) || !safeCredEq(u, creds.user) || !safeCredEq(p, creds.pass)) {
        return sock.destroy();
      }
      const pending = pendingTunnelStreams.get(reqId);
      if (pending && pending.devId === devId) {
        pendingTunnelStreams.delete(reqId);
        clearTimeout(pending.timer);
        pending.reject(new Error(reason));
      }
      return sock.destroy();
    }

    sock.destroy();
  }

  sock.on('data', onInitialData);
  sock.on('error', () => {
    clearTimeout(hsTimer);
    if (role === 'CTL' && boundDevId) {
      const cur = tunnelCtlByDevice.get(boundDevId);
      if (cur && cur.socket === sock) tunnelCtlByDevice.delete(boundDevId);
    }
  });
  sock.on('close', () => clearTimeout(hsTimer));
});

tunnelServer.on('error', (err) => {
  console.error('[tunnel] server error:', err && err.message ? err.message : err);
});

tunnelServer.listen(TUNNEL_PORT, '0.0.0.0', () => {
  console.log('[tunnel] Direct binary TCP tunnel listening on 0.0.0.0:' + TUNNEL_PORT);
});

function md5Hex(s) {
  return crypto.createHash('md5').update(String(s || ''), 'utf8').digest('hex');
}

function parseDigestChallenge(wwwAuth) {
  const raw = String(wwwAuth || '');
  if (!/digest\\s+/i.test(raw)) return null;
  const out = {};
  const re = /([a-zA-Z0-9_-]+)\\s*=\\s*(?:"([^"]*)"|([^,\\s]*))/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : (m[3] || '');
  }
  return out.realm && out.nonce ? out : null;
}

function buildDigestHeaderServer(ch, user, pass, method, uri) {
  const alg = String(ch.algorithm || 'MD5').toUpperCase();
  const cnonce = crypto.randomBytes(6).toString('hex');
  const nc = '00000001';
  let ha1 = md5Hex(user + ':' + ch.realm + ':' + pass);
  if (alg === 'MD5-SESS') ha1 = md5Hex(ha1 + ':' + ch.nonce + ':' + cnonce);
  const ha2 = md5Hex(method + ':' + uri);
  const qopRaw = String(ch.qop || '');
  const useQop = qopRaw.split(',').map((s) => s.trim().toLowerCase()).includes('auth') ? 'auth' : '';
  const resp = useQop
    ? md5Hex(ha1 + ':' + ch.nonce + ':' + nc + ':' + cnonce + ':' + useQop + ':' + ha2)
    : md5Hex(ha1 + ':' + ch.nonce + ':' + ha2);
  let hdr = 'Digest username="' + String(user).replace(/"/g, '') + '", realm="' + ch.realm +
    '", nonce="' + ch.nonce + '", uri="' + uri + '", response="' + resp + '"';
  if (ch.algorithm) hdr += ', algorithm=' + ch.algorithm;
  if (ch.opaque) hdr += ', opaque="' + ch.opaque + '"';
  if (useQop) hdr += ', qop=' + useQop + ', nc=' + nc + ', cnonce="' + cnonce + '"';
  return hdr;
}

function decodeChunkedBody(buf) {
  const chunks = [];
  let pos = 0;
  while (pos < buf.length) {
    const crlf = buf.indexOf('\\r\\n', pos);
    if (crlf < 0) break;
    const sizeLine = buf.slice(pos, crlf).toString('ascii').split(';')[0].trim();
    const sz = parseInt(sizeLine, 16);
    if (!Number.isFinite(sz) || sz < 0) break;
    if (sz === 0) break;
    pos = crlf + 2;
    if (pos + sz > buf.length) {
      chunks.push(buf.slice(pos));
      break;
    }
    chunks.push(buf.slice(pos, pos + sz));
    pos += sz + 2;
  }
  return Buffer.concat(chunks);
}

function createChunkedStreamDecoder(onData, onEnd) {
  let rem = Buffer.alloc(0);
  let need = -1; // -1 = reading chunk size line, >=0 = reading chunk bytes + CRLF
  let done = false;
  function process() {
    while (!done) {
      if (need === -1) {
        const idx = rem.indexOf('\\r\\n');
        if (idx < 0) return;
        const sizeHex = rem.slice(0, idx).toString('ascii').split(';')[0].trim();
        const sz = parseInt(sizeHex, 16);
        rem = rem.slice(idx + 2);
        if (!Number.isFinite(sz) || sz <= 0) {
          done = true;
          onEnd();
          return;
        }
        need = sz;
      } else {
        if (rem.length === 0) return;
        if (need === 0) {
          if (rem.length < 2) return;
          rem = rem.slice(2);
          need = -1;
          continue;
        }
        const take = Math.min(need, rem.length);
        onData(rem.slice(0, take));
        rem = rem.slice(take);
        need -= take;
        if (need === 0) {
          if (rem.length >= 2) {
            rem = rem.slice(2);
            need = -1;
          } else {
            return;
          }
        }
      }
    }
  }
  return {
    push(buf) {
      if (done || !buf || !buf.length) return;
      rem = Buffer.concat([rem, buf]);
      process();
    },
    end() {
      if (!done) {
        done = true;
        onEnd();
      }
    }
  };
}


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
    Object.assign(minerMetaByDevice, saved.minerMetaByDevice || {});
    Object.assign(schedulesByDevice, saved.schedulesByDevice || {});
    Object.assign(historyByDevice, saved.historyByDevice || {});
    Object.assign(eventsByDevice, saved.eventsByDevice || {});
    Object.assign(connHistoryByDevice, saved.connHistoryByDevice || {});
    Object.assign(locationsByDevice, saved.locationsByDevice || {});
    Object.assign(locationHistoryByDevice, saved.locationHistoryByDevice || {});
    Object.assign(fwHistoryByDevice, saved.fwHistoryByDevice || {});
    Object.assign(lastScanInfoByDevice, saved.lastScanInfoByDevice || {});
    Object.assign(poolStabilityByDevice, saved.poolStabilityByDevice || {});
    Object.assign(otaStatusByDevice, saved.otaStatusByDevice || {});
    if (Array.isArray(saved.fwArchive)) fwArchive = saved.fwArchive.slice(0, 60);
    if (Array.isArray(saved.otaBinLibrary)) otaBinLibrary = saved.otaBinLibrary.slice(0, 40);
    if (saved.otaConfig && typeof saved.otaConfig === 'object') {
      otaConfig = {
        publicBaseUrl: String(saved.otaConfig.publicBaseUrl || '').trim(),
        usePlainFwPath: Boolean(saved.otaConfig.usePlainFwPath)
      };
    }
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
          minerMetaByDevice,
          schedulesByDevice,
          historyByDevice,
          eventsByDevice,
          connHistoryByDevice,
          locationsByDevice,
          locationHistoryByDevice,
          fwHistoryByDevice,
          lastScanInfoByDevice,
          poolStabilityByDevice,
          otaStatusByDevice,
          fwArchive,
          otaBinLibrary,
          otaConfig,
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

function normalizeDevId(raw) {
  const clean = String(raw || '').trim();
  if (!clean || !TUNNEL_DEVICE_RE.test(clean)) return '';
  if (clean.toLowerCase() === 'admin') return '';
  return clean;
}

function findUserKey(rawName) {
  const name = String(rawName || '').trim();
  if (!name) return '';
  if (users[name]) return name;
  const low = name.toLowerCase();
  for (const k of Object.keys(users)) {
    if (k.toLowerCase() === low) return k;
  }
  return '';
}

// ساخت خودکار حساب کاربری با نام کاربری = کد یکتای ماژول و رمز پیش‌فرض silentsho
function ensureBoxUserAccount(devId) {
  const cleanId = normalizeDevId(devId);
  if (!cleanId) return false;
  if (findUserKey(cleanId)) return false;
  const lowId = cleanId.toLowerCase();
  const alreadyAssigned = Object.values(users).some(
    u => u && u.role === 'user' && Array.isArray(u.assignedDevices) &&
      u.assignedDevices.some(x => String(x || '').toLowerCase() === lowId)
  );
  if (alreadyAssigned) return false;
  users[cleanId] = {
    username: cleanId,
    role: 'user',
    displayName: 'باکس ' + cleanId,
    phone: '',
    assignedDevices: [cleanId],
    disabled: false,
    isDefaultPassword: true,
    passwordHash: hashPassword(DEFAULT_BOX_USER_PASS),
    createdAt: Date.now()
  };
  pushEvent(cleanId, 'info', 'حساب کاربری پیش‌فرض برای باکس ساخته شد (' + cleanId + ' / رمز: ' + DEFAULT_BOX_USER_PASS + ')');
  scheduleSaveState();
  return true;
}

// تکمیل خودکار حساب‌های کاربری برای تمام دستگاه‌های موجود پس از راه‌اندازی سرور
let backfilledUsers = false;
for (const devId of Object.keys(devices)) {
  if (ensureBoxUserAccount(devId)) backfilledUsers = true;
}
if (backfilledUsers) scheduleSaveState();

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
  const devId = normalizeDevId(parts[1]);
  if (!devId) return;
  const kind = parts[2];
  const str = message.toString();

  if (!devices[devId]) {
    devices[devId] = { deviceId: devId };
    pushEvent(devId, 'ok', '✨ باکس جدید به‌طور خودکار شناسایی و ثبت شد (' + devId + ')');
    scheduleSaveState();
  }
  ensureBoxUserAccount(devId);

  if (kind === 'status') {
    if (str === 'online') {
      markDeviceOnline(devId, 'اعلام اتصال آنلاین از ESP32 (MQTT)');
      if (typeof maybeAutoResendOta === 'function') maybeAutoResendOta(devId);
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
      if (typeof maybeAutoResendOta === 'function') maybeAutoResendOta(devId);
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

      // ثبت تاریخچه تغییر نسخه فریمور و آمار آخرین اسکن شبکه محلی
      if (cur.fwVer) {
        if (!Array.isArray(fwHistoryByDevice[devId])) fwHistoryByDevice[devId] = [];
        const lastFw = fwHistoryByDevice[devId][0];
        if (!lastFw || String(lastFw.fwVer) !== String(cur.fwVer)) {
          fwHistoryByDevice[devId].unshift({
            fwVer: String(cur.fwVer),
            protoVer: Number(cur.protoVer || 1),
            ts: Date.now()
          });
          if (fwHistoryByDevice[devId].length > 20) fwHistoryByDevice[devId].length = 20;
        }
      }
      if (payload.scanSub || payload.scanHits !== undefined || payload.scanMs !== undefined || payload.scanRunning !== undefined || payload.scanOpenIps !== undefined || payload.scanErr !== undefined) {
        const prevScan = lastScanInfoByDevice[devId] || {};
        lastScanInfoByDevice[devId] = Object.assign({}, prevScan, {
          subnet: payload.scanSub ? String(payload.scanSub) : (prevScan.subnet || ''),
          hits: payload.scanHits !== undefined ? Number(payload.scanHits || 0) : Number(prevScan.hits || 0),
          ms: payload.scanMs !== undefined ? Number(payload.scanMs || 0) : Number(prevScan.ms || 0),
          minersCount: payload.minersCount !== undefined ? Number(payload.minersCount || 0) : Number(prevScan.minersCount || 0),
          running: payload.scanRunning !== undefined ? Boolean(payload.scanRunning) : Boolean(prevScan.running && (Date.now() - Number(prevScan.requestedAt || 0) < 45000)),
          pct: payload.scanPct !== undefined ? Number(payload.scanPct || 0) : Number(prevScan.pct || 0),
          targets: payload.scanTargets !== undefined ? Number(payload.scanTargets || 0) : Number(prevScan.targets || 0),
          openIps: payload.scanOpenIps !== undefined ? String(payload.scanOpenIps || '') : String(prevScan.openIps || ''),
          postCode: payload.scanPostCode !== undefined ? Number(payload.scanPostCode || 0) : Number(prevScan.postCode || 0),
          err: payload.scanErr !== undefined ? String(payload.scanErr || '') : String(prevScan.err || ''),
          ts: Date.now()
        });
      }
      if (typeof payload.minTargets === 'string') {
        if (!cur.prot) cur.prot = {};
        cur.prot.minTargets = payload.minTargets;
      }
      if (payload.gw) cur.gw = String(payload.gw);
      if (payload.mask) cur.mask = String(payload.mask);

      // تکمیل خودکار وضعیت OTA پس از ریبوت و آنلاین‌شدن مجدد ESP32
      const otaRec = otaStatusByDevice[devId];
      if (otaRec && (otaRec.state === 'queued' || otaRec.state === 'downloading' || otaRec.state === 'flashing' || otaRec.state === 'rebooting')) {
        const startedAt = Number(otaRec.startedAt || otaRec.ts || 0);
        const elapsedMs = Date.now() - startedAt;
        const fwChanged = Boolean(otaRec.prevFwVer && cur.fwVer && String(cur.fwVer) !== String(otaRec.prevFwVer));
        const uptimeReset = typeof otaRec.prevUptimeSec === 'number' && typeof cur.uptimeSec === 'number' && cur.uptimeSec < otaRec.prevUptimeSec;
        const wasRebooting = otaRec.state === 'rebooting' || otaRec.stage === 'rebooting';
        if (elapsedMs > 4000 && (fwChanged || uptimeReset || wasRebooting)) {
          const verStr = cur.fwVer ? ('v' + cur.fwVer) : 'جدید';
          otaStatusByDevice[devId] = Object.assign({}, otaRec, {
            state: 'done',
            stage: 'done',
            pct: 100,
            finishedAt: Date.now(),
            ts: Date.now(),
            msg: 'آپدیت تکمیل شد و باکس با نسخه ' + verStr + ' آنلاین است ✅'
          });
          pushEvent(devId, 'ok', 'آپدیت OTA تکمیل شد — نسخه فعال: ' + verStr + ' (آنلاین ✅)');
        }
      }
    } catch (e) {}
  } else if (kind === 'miners') {
    devices[devId].lastSeen = Date.now();
    if (typeof maybeAutoResendOta === 'function') maybeAutoResendOta(devId);
    try {
      const parsed = JSON.parse(str);
      const list = Array.isArray(parsed.miners) ? parsed.miners : [];
      const prevList = minersByDevice[devId] || [];
      const scanComplete = parsed.scanComplete === true;
      const shouldGuardEmpty = list.length === 0 && prevList.length > 0 && !scanComplete;
      const richRecent = (Date.now() - (richMinersUpdatedAt[devId] || 0)) < 45000;
      if (!shouldGuardEmpty && (!richRecent || list.length !== prevList.length)) {
        const merged = list.map(m => {
          const prevM = prevList.find(x => x.ip === m.ip) || {};
          return Object.assign({}, prevM, m);
        });
        minersByDevice[devId] = merged;
      }
      if (parsed.scanSub || parsed.scanHits !== undefined || parsed.scanMs !== undefined || parsed.openIps !== undefined || parsed.scanErr !== undefined) {
        const prevScan = lastScanInfoByDevice[devId] || {};
        lastScanInfoByDevice[devId] = Object.assign({}, prevScan, {
          subnet: parsed.scanSub ? String(parsed.scanSub) : (prevScan.subnet || ''),
          hits: parsed.scanHits !== undefined ? Number(parsed.scanHits || 0) : Number(prevScan.hits || 0),
          ms: parsed.scanMs !== undefined ? Number(parsed.scanMs || 0) : Number(prevScan.ms || 0),
          targets: parsed.scanTargets !== undefined ? Number(parsed.scanTargets || 0) : Number(prevScan.targets || 0),
          openIps: parsed.openIps !== undefined ? String(parsed.openIps || '') : String(prevScan.openIps || ''),
          postCode: parsed.postCode !== undefined ? Number(parsed.postCode || 0) : Number(prevScan.postCode || 0),
          err: parsed.scanErr !== undefined ? String(parsed.scanErr || '') : String(prevScan.err || ''),
          minersCount: (minersByDevice[devId] || []).length,
          running: false,
          pct: 100,
          scanComplete,
          ts: Date.now()
        });
      }
      updatePoolStability(devId, minersByDevice[devId] || []);
      if (!shouldGuardEmpty && prevList.length !== list.length) {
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
      const prevOta = otaStatusByDevice[devId] || {};
      const stageStr = String(ota.stage || ota.state || '').toLowerCase();
      let normState = ota.state || stageStr || prevOta.state || 'downloading';
      let normMsg = ota.msg || '';
      if (stageStr === 'rebooting') {
        normState = 'rebooting';
        if (!normMsg) normMsg = 'فایل روی حافظه نوشته شد؛ در حال ریستارت ESP32...';
      } else if (stageStr === 'success' || normState === 'success') {
        normState = 'rebooting';
        if (!normMsg) normMsg = 'آپدیت با موفقیت نوشته شد؛ منتظر آنلاین شدن مجدد باکس...';
      }
      otaStatusByDevice[devId] = Object.assign({}, prevOta, ota, {
        state: normState,
        stage: stageStr || normState,
        msg: normMsg || prevOta.msg || normState,
        ts: Date.now()
      });
      if (normState === 'done' || normState === 'error' || normState === 'downloading' || normState === 'rebooting') {
        pushEvent(
          devId,
          normState === 'error' ? 'err' : (normState === 'done' ? 'ok' : 'info'),
          'آپدیت OTA: ' + (otaStatusByDevice[devId].msg || normState) + (ota.pct != null ? (' (' + ota.pct + '%)') : '')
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
app.use(express.json({ limit: '8mb' }));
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
  if (Date.now() - Number(sess.createdAt || 0) >= SESSION_TTL_MS) {
    sessions.delete(sid);
    saveSessionsNow();
    return null;
  }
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

function updatePoolStability(devId, minersList) {
  if (!devId || !Array.isArray(minersList)) return;
  if (!poolStabilityByDevice[devId]) poolStabilityByDevice[devId] = {};
  const map = poolStabilityByDevice[devId];
  const now = Date.now();
  const seenIps = new Set();
  for (const m of minersList) {
    if (!m || !m.ip) continue;
    const ip = String(m.ip);
    seenIps.add(ip);
    const rej = Number(m.rej || 0);
    const up = Number(m.up || 0);
    const pool = String((Array.isArray(m.pools) && m.pools[0] && m.pools[0].url) || m.pool || '').trim();
    const errStr = String(m.err || '').trim();
    const poolAlive = !Array.isArray(m.pools) || !m.pools.length || m.pools.some(p => {
      const s = String((p && p.status) || '').toLowerCase();
      return !s || s === 'alive' || s === 'active' || s === 'running';
    });

    if (!map[ip]) {
      map[ip] = {
        connSinceMs: now,
        cleanSinceMs: now,
        lastSeenMs: now,
        lastRej: rej,
        lastUp: up,
        lastPool: pool,
        bestCleanSec: 0,
        lastResetReason: 'start',
        lastErr: '',
        errHistory: []
      };
    }
    const st = map[ip];
    const gapMs = now - Number(st.lastSeenMs || now);
    const wasRejIncrease = rej > Number(st.lastRej || 0);
    const wasReboot = up > 0 && Number(st.lastUp || 0) > 0 && up + 10 < Number(st.lastUp || 0);
    const wasPoolSwitch = pool && st.lastPool && pool !== st.lastPool;
    const wasDisconnect = gapMs > 90000 || !poolAlive;

    // ذخیره بهترین رکورد قبلی قبل از ریست
    const curCleanSec = Math.max(0, Math.floor((now - Number(st.cleanSinceMs || now)) / 1000));
    if (curCleanSec > Number(st.bestCleanSec || 0)) st.bestCleanSec = curCleanSec;

    if (wasDisconnect) {
      st.connSinceMs = now;
      st.cleanSinceMs = now;
      st.lastResetReason = 'disconnect';
    } else if (wasReboot) {
      st.connSinceMs = now;
      st.cleanSinceMs = now;
      st.lastResetReason = 'reboot';
    } else if (wasPoolSwitch) {
      st.connSinceMs = now;
      st.cleanSinceMs = now;
      st.lastResetReason = 'pool_switch';
    } else if (wasRejIncrease) {
      st.cleanSinceMs = now;
      st.lastResetReason = 'reject';
      st.lastRejDelta = rej - Number(st.lastRej || 0);
    }

    if (errStr && errStr !== st.lastErr) {
      if (!Array.isArray(st.errHistory)) st.errHistory = [];
      st.errHistory.unshift({ ts: now, code: errStr, ip });
      if (st.errHistory.length > 15) st.errHistory.length = 15;
    }
    st.lastErr = errStr;
    st.lastSeenMs = now;
    st.lastRej = rej;
    if (up > 0) st.lastUp = up;
    if (pool) st.lastPool = pool;
  }
}

function decorateMinersWithStability(devId, minersList) {
  const map = poolStabilityByDevice[devId] || {};
  const now = Date.now();
  return (Array.isArray(minersList) ? minersList : []).map(m => {
    if (!m || !m.ip) return m;
    const st = map[m.ip];
    if (!st) return m;
    const isStale = (now - Number(st.lastSeenMs || 0)) > 90000;
    const poolConnSec = isStale ? 0 : Math.max(0, Math.floor((now - Number(st.connSinceMs || now)) / 1000));
    const poolCleanSec = isStale ? 0 : Math.max(0, Math.floor((now - Number(st.cleanSinceMs || now)) / 1000));
    const poolBestCleanSec = Math.max(Number(st.bestCleanSec || 0), poolCleanSec);
    return Object.assign({}, m, {
      poolConnSec,
      poolCleanSec,
      poolBestCleanSec,
      poolCleanResetReason: st.lastResetReason || 'start',
      poolLastRejDelta: Number(st.lastRejDelta || 0),
      errHistory: Array.isArray(st.errHistory) ? st.errHistory.slice(0, 12) : []
    });
  });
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
    const incoming = body.miners.slice(0, 64);
    const prevList = minersByDevice[devId] || [];
    const scanComplete = body.scanComplete === true;
    const guardEmpty = incoming.length === 0 && prevList.length > 0 && !scanComplete;
    if (!guardEmpty) {
      minersByDevice[devId] = incoming;
      richMinersUpdatedAt[devId] = Date.now();
    }
    if (body.scanSub || body.scanHits !== undefined || body.scanMs !== undefined || body.openIps !== undefined || body.targets !== undefined) {
      const prevScan = lastScanInfoByDevice[devId] || {};
      lastScanInfoByDevice[devId] = Object.assign({}, prevScan, {
        subnet: body.scanSub ? String(body.scanSub) : (prevScan.subnet || ''),
        hits: body.scanHits !== undefined ? Number(body.scanHits || 0) : Number(prevScan.hits || 0),
        ms: body.scanMs !== undefined ? Number(body.scanMs || 0) : Number(prevScan.ms || 0),
        targets: body.targets !== undefined ? Number(body.targets || 0) : Number(prevScan.targets || 0),
        openIps: body.openIps !== undefined ? String(body.openIps || '') : String(prevScan.openIps || ''),
        postCode: 200,
        err: (incoming.length === 0 && Number(body.scanHits || 0) === 0) ? 'NO_OPEN_HOSTS' : (incoming.length === 0 ? 'OPEN_HOSTS_UNID' : ''),
        minersCount: (minersByDevice[devId] || []).length,
        running: false,
        pct: 100,
        scanComplete,
        ts: Date.now()
      });
    }
    updatePoolStability(devId, minersByDevice[devId] || []);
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
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  res.json({ user: sanitizeUser(u) });
});

app.post('/api/login', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { username, password } = req.body || {};
  const uname = String(username || '').trim();
  const matchedKey = findUserKey(uname);
  const u = matchedKey ? users[matchedKey] : null;
  if (!u || u.disabled || !verifyPassword(String(password || ''), u.passwordHash)) {
    return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است' });
  }
  const sid = crypto.randomBytes(32).toString('hex');
  sessions.set(sid, { username: u.username, createdAt: Date.now() });
  saveSessionsNow();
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
    saveSessionsNow();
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
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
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
  const outMinerMeta = {};
  const outSchedules = {};
  const outHistory = {};
  const outEvents = {};
  const outConnHistory = {};
  const outLocations = {};
  const outLocHistory = {};

  const allIds = new Set([
    ...Object.keys(devices),
    ...(isAdmin ? Array.from(tunnelCtlByDevice.keys()) : []),
    ...(isAdmin ? Object.keys(locationsByDevice) : (u.assignedDevices || []))
  ]);

  for (const id of allIds) {
    if (!canAccessDevice(u, id)) continue;
    outDevices[id] = devices[id] || { deviceId: id, status: 'offline' };
    outMiners[id] = decorateMinersWithStability(id, minersByDevice[id] || []);
    outMinerMeta[id] = minerMetaByDevice[id] || {};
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

  const tunnelOnline = {};
  for (const id of Object.keys(outDevices)) {
    tunnelOnline[id] = isTunnelConnected(id);
  }

  res.json({
    user: sanitizeUser(u),
    mqttConnected,
    mqttLastError,
    tunnelPort: TUNNEL_PORT,
    tunnelOnline,
    serverTime: Date.now(),
    devices: outDevices,
    minersByDevice: outMiners,
    minerMetaByDevice: outMinerMeta,
    schedulesByDevice: outSchedules,
    historyByDevice: outHistory,
    eventsByDevice: outEvents,
    connHistoryByDevice: outConnHistory,
    otaStatusByDevice,
    otaBinLibrary: isAdmin ? otaBinLibrary : undefined,
    otaConfig: isAdmin ? Object.assign({}, otaConfig, { defaultPublicIp: DEFAULT_PUBLIC_IP, webPort: PORT }) : undefined,
    lastScanInfoByDevice,
    fwHistoryByDevice: isAdmin ? fwHistoryByDevice : undefined,
    fwArchive: isAdmin ? fwArchive : undefined,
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
  if (typeof config.minerTargets === 'string') dev.prot.minTargets = config.minerTargets.trim().slice(0, 215);
  boxConfigLockUntil[deviceId] = Date.now() + 15000;

  const online = isDeviceOnline(deviceId);
  const outConfig = Object.assign({}, config);
  if (outConfig.reboot === true && outConfig.otaHold === undefined) {
    outConfig.otaHold = true;
    outConfig.otaHoldSec = 300;
  }
  client.publish('silentsho/' + deviceId + '/cmd/config', JSON.stringify(outConfig));
  pushEvent(deviceId, 'info', 'تنظیمات جدید به ESP32 ارسال و قفل همگام‌سازی فعال شد (' + req.user.username + ')');
  scheduleSaveState();
  res.json({
    ok: true,
    offlineWarning: !online,
    warning: online ? '' : '⚠️ تنظیمات روی سرور ذخیره شد اما چون باکس آفلاین است، تا اتصال مجدد روی ESP32 اعمال نمی‌شود.'
  });
});

app.post('/api/miner-meta', requireAuth, (req, res) => {
  const { deviceId, ip, phase, manualWatt } = req.body || {};
  if (!deviceId || !ip) return res.status(400).json({ error: 'deviceId و ip الزامی است' });
  if (!canAccessDevice(req.user, deviceId)) return res.status(403).json({ error: 'forbidden' });
  const cleanIp = String(ip).trim();
  if (!isValidLanMinerIp(cleanIp)) return res.status(400).json({ error: 'IP ماینر نامعتبر است' });

  const allowedPhases = ['L1', 'L2', 'L3', 'none'];
  if (!minerMetaByDevice[deviceId]) minerMetaByDevice[deviceId] = {};
  const prev = minerMetaByDevice[deviceId][cleanIp] || { phase: 'none', manualWatt: 0 };
  const nextPhase = allowedPhases.includes(phase) ? phase : prev.phase;
  let nextWatt = prev.manualWatt;
  if (manualWatt !== undefined && manualWatt !== null && manualWatt !== '') {
    const parsedW = Number(manualWatt);
    if (!Number.isFinite(parsedW) || parsedW < 0 || parsedW > 15000) {
      return res.status(400).json({ error: 'توان دستی باید عددی بین ۰ تا ۱۵۰۰۰ وات باشد' });
    }
    nextWatt = Math.round(parsedW);
  }
  minerMetaByDevice[deviceId][cleanIp] = {
    phase: nextPhase,
    manualWatt: nextWatt,
    updatedAt: Date.now()
  };
  pushEvent(deviceId, 'info', 'تخصیص فاز/توان ماینر ' + cleanIp + ': ' + (nextPhase === 'none' ? 'نامشخص' : ('فاز ' + nextPhase)) + (nextWatt > 0 ? (' · توان دستی ' + nextWatt + 'W') : ''));
  scheduleSaveState();
  res.json({ ok: true, meta: minerMetaByDevice[deviceId][cleanIp] });
});

// ================= آپدیت دائمی از راه دور فریمور ESP32 از طریق سرور (Universal Server Pull OTA + 308 Bypass) =================
const OTA_TOKEN_RE = /^(fw_[a-zA-Z0-9_.-]+_\\d+|lib_\\d+_[a-f0-9]{6,12})(\\.bin)?$/;

function stripBinExt(fname) {
  return String(fname || '').replace(/\\.bin$/i, '');
}

function formatOtaPath(fname, usePlainFwPath) {
  if (usePlainFwPath) {
    return '/fw/' + stripBinExt(fname);
  }
  return '/api/device-ota/' + fname;
}

function getDirectPublicBase() {
  if (DEFAULT_PUBLIC_IP && !/^(127\\.|0\\.0\\.0\\.0|localhost)/i.test(DEFAULT_PUBLIC_IP)) {
    return 'http://' + DEFAULT_PUBLIC_IP + ':' + PORT;
  }
  return 'http://127.0.0.1:' + PORT;
}

function buildOtaDownloadUrl(req, fname, explicitBase, usePlainFwPath) {
  const pathPart = formatOtaPath(fname, usePlainFwPath);
  const cleanBase = String(explicitBase || otaConfig.publicBaseUrl || '').trim().replace(/\\/+$/, '');
  if (/^https?:\\/\\//i.test(cleanBase)) {
    return cleanBase + pathPart;
  }
  const hostHeader = String((req && req.headers && req.headers.host) || ('127.0.0.1:' + PORT));
  return 'http://' + hostHeader + pathPart;
}

function probeOtaUrl(targetUrl, timeoutMs) {
  return new Promise(resolve => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch (e) {
      return resolve({ url: targetUrl, ok: false, status: 0, location: '', contentLength: 0, magicOk: false, error: 'URL نامعتبر است' });
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = out => {
      if (settled) return;
      settled = true;
      resolve(Object.assign({ url: targetUrl, ok: false, status: 0, location: '', contentLength: 0, magicOk: false, error: '' }, out));
    };
    const req = mod.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      timeout: timeoutMs || 4500,
      headers: {
        'Connection': 'close',
        'Cache-Control': 'no-cache',
        'User-Agent': 'SilentSho-OTA-Probe/9.13'
      }
    }, resp => {
      const status = Number(resp.statusCode || 0);
      const location = String(resp.headers.location || '');
      const contentLength = Number(resp.headers['content-length'] || 0);
      let firstByte = null;
      resp.on('data', chunk => {
        if (firstByte === null && chunk && chunk.length > 0) {
          firstByte = chunk[0];
          try { req.destroy(); } catch (e) {}
          const magicOk = firstByte === 0xE9;
          finish({ ok: status === 200 && magicOk, status, location, contentLength, magicOk, error: status === 200 && !magicOk ? ('هدر باینری ESP32 نیست (byte=0x' + firstByte.toString(16) + ')') : '' });
        }
      });
      resp.on('end', () => {
        const magicOk = firstByte === 0xE9;
        finish({ ok: status === 200 && magicOk, status, location, contentLength, magicOk, error: status !== 200 ? ('HTTP ' + status + (location ? (' -> ' + location) : '')) : '' });
      });
      resp.on('error', err => {
        finish({ ok: status === 200 && firstByte === 0xE9, status, location, contentLength, magicOk: firstByte === 0xE9, error: String(err && err.message || err) });
      });
    });
    req.on('timeout', () => {
      try { req.destroy(); } catch (e) {}
      finish({ error: 'timeout' });
    });
    req.on('error', err => {
      finish({ error: String(err && err.message || err) });
    });
    req.end();
  });
}

async function resolveBestOtaUrl(req, fname, explicitBase, preferPlainFwPath) {
  const cleanExplicit = String(explicitBase || '').trim().replace(/\\/+$/, '');
  const cleanCfg = String(otaConfig.publicBaseUrl || '').trim().replace(/\\/+$/, '');
  const hostHeader = String((req && req.headers && req.headers.host) || ('127.0.0.1:' + PORT));
  const reqBase = 'http://' + hostHeader;
  const directBase = getDirectPublicBase();
  const candidates = [];
  const addCand = (url, label) => {
    if (!url || candidates.some(c => c.url === url)) return;
    candidates.push({ url, label });
  };

  const firstPaths = preferPlainFwPath ? [true, false] : [false, true];
  if (/^https?:\\/\\//i.test(cleanExplicit)) {
    for (const p of firstPaths) addCand(cleanExplicit + formatOtaPath(fname, p), p ? 'explicit-fw' : 'explicit-api');
  } else if (/^https?:\\/\\//i.test(cleanCfg)) {
    for (const p of firstPaths) addCand(cleanCfg + formatOtaPath(fname, p), p ? 'saved-fw' : 'saved-api');
  }
  for (const p of firstPaths) addCand(reqBase + formatOtaPath(fname, p), p ? 'req-host-fw' : 'req-host-api');
  for (const p of firstPaths) addCand(directBase + formatOtaPath(fname, p), p ? 'direct-ip-fw' : 'direct-ip-api');

  const results = [];
  let chosen = null;
  for (const c of candidates) {
    // Only follow plain HTTP automatically on ESP32 v9.5..v9.10
    const r = await probeOtaUrl(c.url, 3800);
    results.push(Object.assign({ label: c.label }, r));
    if (r.ok && /^http:\\/\\//i.test(c.url)) {
      chosen = r;
      break;
    }
    // If a redirect points to another plain HTTP URL, test that too once
    if ([301, 302, 303, 307, 308].includes(r.status) && /^http:\\/\\//i.test(r.location)) {
      const rLoc = await probeOtaUrl(r.location, 3800);
      results.push(Object.assign({ label: c.label + '-redirect' }, rLoc));
      if (rLoc.ok) {
        chosen = rLoc;
        break;
      }
    }
  }

  const fallbackUrl = chosen ? chosen.url : (candidates[0] ? candidates[0].url : buildOtaDownloadUrl(req, fname, explicitBase, preferPlainFwPath));
  const primary = results[0] || {};
  return {
    url: fallbackUrl,
    diag: {
      testedAt: Date.now(),
      chosenUrl: fallbackUrl,
      ok: Boolean(chosen && chosen.ok),
      status: chosen ? chosen.status : (primary.status || 0),
      location: chosen ? '' : (primary.location || ''),
      contentLength: chosen ? chosen.contentLength : (primary.contentLength || 0),
      magicOk: chosen ? chosen.magicOk : Boolean(primary.magicOk),
      fallbackUsed: Boolean(chosen && primary.url && chosen.url !== primary.url),
      error: chosen ? '' : (primary.error || ''),
      candidates: results
    }
  };
}

function publishOtaCommand(devId, rec) {
  if (!rec || !rec.url) return;
  const payload = rec.legacyPlain
    ? { url: rec.url }
    : {
        url: rec.url,
        md5: rec.md5 || '',
        size: Number(rec.size || 0),
        otaHold: true,
        otaHoldSec: 300
      };
  client.publish('silentsho/' + devId + '/cmd/ota', JSON.stringify(payload));
  rec.lastSentAt = Date.now();
  rec.sendCount = Number(rec.sendCount || 0) + 1;
}

function maybeAutoResendOta(devId) {
  const rec = otaStatusByDevice[devId];
  if (!rec || rec.state !== 'queued' || rec.autoResend === false || !rec.url) return;
  const lastSent = Number(rec.lastSentAt || 0);
  if (Date.now() - lastSent < 30000) return;
  publishOtaCommand(devId, rec);
  pushEvent(devId, 'info', 'ارسال مجدد خودکار دستور OTA به باکس (' + (rec.fileName || '') + ' · تلاش #' + rec.sendCount + ')');
  scheduleSaveState();
}

function upsertOtaBinLibrary(buf, rawFileName, fwHint, notes) {
  const md5 = crypto.createHash('md5').update(buf).digest('hex');
  const existing = otaBinLibrary.find(x => x && x.md5 === md5 && x.storedName && fs.existsSync(path.join(OTA_DIR, x.storedName)));
  if (existing) {
    if (fwHint) existing.fwHint = String(fwHint).slice(0, 32);
    if (notes) existing.notes = String(notes).slice(0, 120);
    return existing;
  }
  const storedName = 'lib_' + Date.now() + '_' + md5.slice(0, 8) + '.bin';
  fs.writeFileSync(path.join(OTA_DIR, storedName), buf);
  const item = {
    id: 'lib_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    fileName: rawFileName || storedName,
    storedName,
    size: buf.length,
    md5,
    fwHint: String(fwHint || '').slice(0, 32),
    notes: String(notes || '').slice(0, 120),
    uploadedAt: Date.now()
  };
  otaBinLibrary.unshift(item);
  while (otaBinLibrary.length > 40) {
    otaBinLibrary.pop();
  }
  return item;
}

function resolveOtaTargets(rawDeviceId, rawDeviceIds, rawTarget) {
  const targetStr = String(rawTarget || '').trim().toUpperCase();
  if (targetStr === 'ALL' || String(rawDeviceId || '').trim().toUpperCase() === 'ALL') {
    return Object.keys(devices).sort();
  }
  const out = [];
  const seen = new Set();
  const pushId = v => {
    const clean = normalizeDevId(String(v || '').trim());
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  };
  if (Array.isArray(rawDeviceIds)) {
    rawDeviceIds.forEach(pushId);
  } else if (typeof rawDeviceIds === 'string' && rawDeviceIds.trim()) {
    rawDeviceIds.split(',').forEach(pushId);
  }
  if (rawDeviceId && String(rawDeviceId).trim().toUpperCase() !== 'ALL') {
    pushId(rawDeviceId);
  }
  return out;
}

async function queueOtaForDevices(req, targets, libItem, opts) {
  const skipFreeCheck = Boolean(opts && opts.skipFreeCheck);
  const autoResend = opts && opts.autoResend === false ? false : true;
  const legacyPlain = Boolean(opts && opts.legacyPlain);
  const explicitBase = opts && opts.baseUrl ? String(opts.baseUrl) : '';
  const usePlainFwPath = (opts && typeof opts.usePlainFwPath === 'boolean') ? opts.usePlainFwPath : Boolean(otaConfig.usePlainFwPath);
  const resolved = await resolveBestOtaUrl(req, libItem.storedName, explicitBase, usePlainFwPath);
  const downloadUrl = resolved.url;
  const diag = resolved.diag;
  const results = [];
  let queuedCount = 0;
  let skippedCount = 0;

  for (const devId of targets) {
    const curDev = devices[devId] || {};
    const otaFreeKB = Number(curDev.otaFreeKB || 0);
    if (!skipFreeCheck && otaFreeKB > 0 && libItem.size > otaFreeKB * 1024) {
      skippedCount++;
      results.push({
        deviceId: devId,
        ok: false,
        error: 'حجم فایل (' + Math.round(libItem.size / 1024) + ' KB) از فضای آزاد OTA باکس (' + otaFreeKB + ' KB) بیشتر است'
      });
      continue;
    }
    const online = isDeviceOnline(devId);
    const diagNote = diag.fallbackUsed
      ? ' [دور زدن ریدایرکت ۳۰۸/خطا با لینک مستقیم ✅]'
      : (!diag.ok && diag.status ? (' [هشدار لینک: HTTP ' + diag.status + (diag.location ? (' -> ' + diag.location) : '') + ']') : '');
    const rec = {
      state: 'queued',
      stage: 'queued',
      pct: 0,
      size: libItem.size,
      md5: libItem.md5,
      fileName: libItem.fileName,
      storedName: libItem.storedName,
      libraryId: libItem.id,
      url: downloadUrl,
      diag,
      autoResend,
      legacyPlain,
      sendCount: 0,
      lastSentAt: 0,
      prevFwVer: curDev.fwVer ? String(curDev.fwVer) : '',
      prevUptimeSec: typeof curDev.uptimeSec === 'number' ? curDev.uptimeSec : null,
      offlineAtSend: !online,
      startedAt: Date.now(),
      msg: online
        ? ('فایل آماده شد؛ دستور دانلود برای ESP32 ارسال گردید' + (legacyPlain ? ' [حالت سازگاری قدیمی]' : '') + diagNote)
        : ('⚠️ باکس فعلاً آفلاین است؛ در صف ماند و به‌محض آنلاین شدن خودکار ارسال می‌شود' + diagNote),
      ts: Date.now()
    };
    otaStatusByDevice[devId] = rec;
    publishOtaCommand(devId, rec);
    pushEvent(
      devId,
      diag.ok ? (online ? 'info' : 'warn') : 'warn',
      'دستور آپدیت OTA از سرور (' + libItem.fileName + ' · ' + Math.round(libItem.size / 1024) + ' KB · ' + downloadUrl + (diag.ok ? ' [تست 200 OK]' : (' [هشدار تست: ' + (diag.status || diag.error) + ']')) + ') ارسال شد'
    );
    queuedCount++;
    results.push({ deviceId: devId, ok: true, online, url: downloadUrl });
  }
  scheduleSaveState();
  return { results, queuedCount, skippedCount, url: downloadUrl, diag };
}

function serveOtaBinary(req, res, rawToken) {
  const cleaned = String(rawToken || '').trim();
  const m = cleaned.match(OTA_TOKEN_RE);
  if (!m) {
    return res.status(400).send('Invalid firmware token');
  }
  const fname = m[1] + '.bin';
  const fullPath = path.resolve(OTA_DIR, fname);
  if (!fullPath.startsWith(path.resolve(OTA_DIR) + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).send('Firmware file not found');
  }
  let stat;
  try { stat = fs.statSync(fullPath); } catch (e) { return res.status(404).send('Firmware file missing'); }
  res.status(200);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, no-transform');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Accept-Ranges', 'none');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Connection', 'close');
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(fullPath);
  stream.on('error', () => {
    try { res.destroy(); } catch (e) {}
  });
  stream.pipe(res);
}

app.get('/api/ota/library', requireAdmin, (req, res) => {
  res.json({ ok: true, items: otaBinLibrary, otaConfig });
});

app.post('/api/ota/config', requireAdmin, (req, res) => {
  const { publicBaseUrl, usePlainFwPath } = req.body || {};
  if (publicBaseUrl !== undefined) {
    const clean = String(publicBaseUrl || '').trim().replace(/\\/+$/, '');
    if (clean && !/^https?:\\/\\//i.test(clean)) {
      return res.status(400).json({ error: 'Base URL باید با http:// یا https:// شروع شود (مثلاً http://185.43.33.11:3000)' });
    }
    otaConfig.publicBaseUrl = clean;
  }
  if (usePlainFwPath !== undefined) {
    otaConfig.usePlainFwPath = Boolean(usePlainFwPath);
  }
  scheduleSaveState();
  res.json({ ok: true, otaConfig: Object.assign({}, otaConfig, { defaultPublicIp: DEFAULT_PUBLIC_IP, webPort: PORT }) });
});

async function handleOtaDiagnose(req, res) {
  const libItem = otaBinLibrary[0];
  const sampleFname = libItem && libItem.storedName ? libItem.storedName : '';
  if (!sampleFname || !fs.existsSync(path.join(OTA_DIR, sampleFname))) {
    return res.json({
      ok: false,
      error: 'هنوز فایل .ino.bin در کتابخانه سرور ذخیره نشده است تا تست دانلود انجام شود.',
      defaultPublicIp: DEFAULT_PUBLIC_IP,
      webPort: PORT,
      reqHost: String((req.headers && req.headers.host) || ''),
      forwardedProto: String((req.headers && req.headers['x-forwarded-proto']) || ''),
      candidates: []
    });
  }
  const reqHost = String((req.headers && req.headers.host) || ('127.0.0.1:' + PORT));
  const explicitBase = String((req.query && req.query.baseUrl) || (req.body && req.body.baseUrl) || otaConfig.publicBaseUrl || '').trim().replace(/\\/+$/, '');
  const list = [];
  const add = (url, label) => { if (url && !list.some(x => x.url === url)) list.push({ url, label }); };
  add('http://127.0.0.1:' + PORT + '/api/device-ota/' + sampleFname, 'local-node-api');
  if (explicitBase) {
    add(explicitBase + '/api/device-ota/' + sampleFname, 'custom-base-api');
    add(explicitBase + '/fw/' + stripBinExt(sampleFname), 'custom-base-fw');
  }
  add('http://' + reqHost + '/api/device-ota/' + sampleFname, 'panel-host-api');
  add('http://' + reqHost + '/fw/' + stripBinExt(sampleFname), 'panel-host-fw');
  add(getDirectPublicBase() + '/api/device-ota/' + sampleFname, 'direct-ip-api');
  add(getDirectPublicBase() + '/fw/' + stripBinExt(sampleFname), 'direct-ip-fw');

  const candidates = [];
  for (const item of list) {
    const pr = await probeOtaUrl(item.url, 4000);
    candidates.push(Object.assign({ label: item.label }, pr));
  }
  const best = candidates.find(c => c.ok && c.label !== 'local-node-api' && /^http:\\/\\//i.test(c.url));
  const localOk = Boolean(candidates.find(c => c.label === 'local-node-api' && c.ok));
  const redirectFound = candidates.find(c => [301, 302, 303, 307, 308].includes(c.status));
  let summary = '';
  if (best) {
    summary = 'لینک سالم پیدا شد ✅: ' + best.url + (redirectFound ? (' (مسیر ' + redirectFound.label + ' ریدایرکت ' + redirectFound.status + ' می‌دهد!)') : '');
  } else if (localOk && redirectFound) {
    summary = 'خود سرور Node.js سالم است (200 OK)، اما مسیر ' + redirectFound.label + ' خطای ریدایرکت ' + redirectFound.status + ' به ' + (redirectFound.location || '?') + ' برمی‌گرداند! (علت: پروکسی/Nginx/Caddy یا فایروال شبکه)';
  } else if (localOk) {
    summary = 'خود سرور Node.js فایل را سالم سرو می‌کند (200 OK)، اما از آدرس عمومی پاسخی دریافت نشد (فایروال یا NAT پورت ' + PORT + ' را بررسی کنید).';
  } else {
    summary = 'خطا در سرو فایل حتی روی localhost — وضعیت فایل‌های پوشه ota_bins را بررسی کنید.';
  }
  res.json({
    ok: Boolean(best),
    localOk,
    bestUrl: best ? best.url : '',
    summary,
    fileName: libItem.fileName,
    defaultPublicIp: DEFAULT_PUBLIC_IP,
    webPort: PORT,
    reqHost,
    forwardedProto: String((req.headers && req.headers['x-forwarded-proto']) || ''),
    candidates
  });
}

app.get('/api/ota/diagnose', requireAdmin, handleOtaDiagnose);
app.post('/api/ota/diagnose', requireAdmin, handleOtaDiagnose);

app.delete('/api/ota/library/:id', requireAdmin, (req, res) => {
  const id = String(req.params.id || '').trim();
  const idx = otaBinLibrary.findIndex(x => x && x.id === id);
  if (idx < 0) return res.status(404).json({ error: 'فایل در کتابخانه پیدا نشد' });
  const [removed] = otaBinLibrary.splice(idx, 1);
  if (removed && removed.storedName && /^lib_\\d+_[a-f0-9]{6,12}\\.bin$/.test(removed.storedName)) {
    const full = path.resolve(OTA_DIR, removed.storedName);
    if (full.startsWith(path.resolve(OTA_DIR) + path.sep) && fs.existsSync(full)) {
      try { fs.unlinkSync(full); } catch (e) {}
    }
  }
  scheduleSaveState();
  res.json({ ok: true, items: otaBinLibrary });
});

app.post('/api/ota/upload', requireAdmin, async (req, res) => {
  const targets = resolveOtaTargets(
    req.query.deviceId || req.headers['x-ota-dev-id'],
    req.query.deviceIds || req.headers['x-ota-dev-ids'],
    req.query.target
  );
  if (!targets.length) return res.status(400).json({ error: 'حداقل یک باکس هدف (یا ALL) را انتخاب کنید' });

  let rawFileName = '';
  try {
    rawFileName = decodeURIComponent(String(req.headers['x-ota-filename'] || req.query.filename || '')).trim();
  } catch (e) {
    rawFileName = String(req.headers['x-ota-filename'] || '').trim();
  }
  if (rawFileName && /(merged|bootloader|partitions|boot_app0|_flashed)/i.test(rawFileName)) {
    return res.status(400).json({
      error: 'فایل اشتباه انتخاب شده (' + rawFileName + ')! فقط فایل اصلی برنامه مثل sketch_nov16a.ino.bin مجاز است (هرگز merged.bin / bootloader / partitions / _flashed ندهید).'
    });
  }
  if (!Buffer.isBuffer(req.body) || req.body.length < 100000) {
    return res.status(400).json({ error: 'فایل فریمور (.bin) معتبر نیست یا حجم آن کمتر از ۱۰۰ کیلوبایت است' });
  }
  if (req.body.length > 2000000) {
    return res.status(400).json({
      error: 'حجم فایل (' + Math.round(req.body.length / 1024) + ' KB) بیش از حد مجاز OTA است! احتمالاً merged.bin (۴MB) را انتخاب کرده‌اید — فقط فایل اصلی .ino.bin را آپلود کنید.'
    });
  }
  if (req.body[0] !== 0xE9) {
    return res.status(400).json({ error: 'این فایل باینری ESP32 نیست (هدر 0xE9 ندارد)' });
  }

  let fwHint = '';
  let notes = '';
  try { fwHint = decodeURIComponent(String(req.query.fwHint || req.headers['x-ota-fwhint'] || '')); } catch (e) {}
  try { notes = decodeURIComponent(String(req.query.notes || req.headers['x-ota-notes'] || '')); } catch (e) {}
  const skipFreeCheck = String(req.query.skipFreeCheck || req.headers['x-ota-skip-free'] || '') === '1';
  const autoResend = String(req.query.autoResend || req.headers['x-ota-auto-resend'] || '1') !== '0';
  const legacyPlain = String(req.query.legacyPlain || req.headers['x-ota-legacy'] || '') === '1';
  const usePlainFwPath = req.query.plainFw !== undefined ? String(req.query.plainFw) === '1' : Boolean(otaConfig.usePlainFwPath);
  const baseUrl = String(req.query.baseUrl || req.headers['x-ota-base-url'] || '');

  const libItem = upsertOtaBinLibrary(req.body, rawFileName, fwHint, notes);
  const out = await queueOtaForDevices(req, targets, libItem, { skipFreeCheck, autoResend, legacyPlain, baseUrl, usePlainFwPath });
  const firstFail = out.results.find(r => !r.ok);
  if (targets.length === 1 && out.queuedCount === 0 && firstFail) {
    return res.status(400).json({ error: firstFail.error, libraryItem: libItem, results: out.results, diag: out.diag });
  }
  const singleRes = targets.length === 1 ? out.results[0] : null;
  res.json({
    ok: true,
    size: libItem.size,
    md5: libItem.md5,
    url: out.url,
    diag: out.diag,
    libraryItem: libItem,
    queuedCount: out.queuedCount,
    skippedCount: out.skippedCount,
    results: out.results,
    offlineWarning: singleRes ? !singleRes.online : false,
    warning: singleRes && !singleRes.online ? '⚠️ باکس فعلاً آفلاین است؛ در صف ماند و به‌محض آنلاین شدن خودکار دانلود می‌شود.' : ''
  });
});

app.post('/api/ota/push', requireAdmin, async (req, res) => {
  const { libraryId, deviceId, deviceIds, target, skipFreeCheck, autoResend, legacyPlain, baseUrl, usePlainFwPath } = req.body || {};
  const libItem = otaBinLibrary.find(x => x && x.id === String(libraryId || ''));
  if (!libItem || !fs.existsSync(path.join(OTA_DIR, libItem.storedName))) {
    return res.status(404).json({ error: 'فایل انتخاب‌شده در کتابخانه سرور وجود ندارد' });
  }
  const targets = resolveOtaTargets(deviceId, deviceIds, target);
  if (!targets.length) return res.status(400).json({ error: 'حداقل یک باکس هدف (یا ALL) را انتخاب کنید' });
  const out = await queueOtaForDevices(req, targets, libItem, { skipFreeCheck, autoResend, legacyPlain, baseUrl, usePlainFwPath });
  res.json({
    ok: true,
    url: out.url,
    diag: out.diag,
    libraryItem: libItem,
    queuedCount: out.queuedCount,
    skippedCount: out.skippedCount,
    results: out.results
  });
});

app.post('/api/ota/resend', requireAdmin, async (req, res) => {
  const { deviceId, allQueued, usePlainFwPath, baseUrl } = req.body || {};
  let resent = 0;
  let lastUrl = '';
  if (allQueued) {
    for (const devId of Object.keys(otaStatusByDevice)) {
      const rec = otaStatusByDevice[devId];
      if (rec && rec.state === 'queued' && rec.storedName) {
        const resolved = await resolveBestOtaUrl(req, rec.storedName, baseUrl, usePlainFwPath !== undefined ? Boolean(usePlainFwPath) : Boolean(otaConfig.usePlainFwPath));
        rec.url = resolved.url;
        rec.diag = resolved.diag;
        lastUrl = rec.url;
        publishOtaCommand(devId, rec);
        pushEvent(devId, 'info', 'ارسال مجدد دستی دستور OTA (' + (rec.fileName || '') + ' · ' + rec.url + ' · تلاش #' + rec.sendCount + ')');
        resent++;
      }
    }
  } else {
    const cleanId = normalizeDevId(String(deviceId || '').trim());
    const rec = otaStatusByDevice[cleanId];
    if (!rec || (!rec.url && !rec.storedName)) return res.status(404).json({ error: 'برای این باکس هیچ فایل OTA در صف ثبت نشده است' });
    if (rec.storedName && fs.existsSync(path.join(OTA_DIR, rec.storedName))) {
      const resolved = await resolveBestOtaUrl(req, rec.storedName, baseUrl, usePlainFwPath !== undefined ? Boolean(usePlainFwPath) : Boolean(otaConfig.usePlainFwPath));
      rec.url = resolved.url;
      rec.diag = resolved.diag;
    }
    lastUrl = rec.url;
    rec.state = 'queued';
    rec.stage = 'queued';
    rec.pct = 0;
    rec.msg = 'ارسال مجدد انجام شد (' + rec.url + ') — منتظر دریافت توسط ESP32...';
    rec.ts = Date.now();
    publishOtaCommand(cleanId, rec);
    pushEvent(cleanId, 'info', 'ارسال مجدد دستی دستور OTA (' + (rec.fileName || '') + ' · ' + rec.url + ' · تلاش #' + rec.sendCount + ')');
    resent = 1;
  }
  scheduleSaveState();
  res.json({ ok: true, resent, url: lastUrl });
});

app.post('/api/ota/clear', requireAdmin, (req, res) => {
  const devId = String((req.body && req.body.deviceId) || '').trim();
  if (!devId) return res.status(400).json({ error: 'deviceId required' });
  delete otaStatusByDevice[devId];
  scheduleSaveState();
  res.json({ ok: true });
});

app.get('/api/device-ota/:tokenFile', (req, res) => serveOtaBinary(req, res, req.params.tokenFile));
app.get('/fw/:token', (req, res) => serveOtaBinary(req, res, req.params.token));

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
  if (action === 'scan') {
    const prevScan = lastScanInfoByDevice[deviceId] || {};
    lastScanInfoByDevice[deviceId] = Object.assign({}, prevScan, {
      running: true,
      pct: 1,
      requestedAt: Date.now(),
      ts: Date.now()
    });
  }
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
<title>داشبورد جامع ماینر \${minerIp} — SilentSho Pro</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;600;700&display=swap" rel="stylesheet" />
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:'Vazirmatn','Vazir',Tahoma,system-ui,sans-serif;background:#eef2f6;color:#0f172a;line-height:1.65;min-height:100vh}
  .mono{font-family:'JetBrains Mono',ui-monospace,monospace;font-variant-numeric:tabular-nums}
  .topbar{background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);color:#f8fafc;padding:13px 18px;border-bottom:1px solid #334155;position:sticky;top:0;z-index:20}
  .topbar-in{max-width:1320px;margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
  .brand-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
  .ip-pill{background:#020617;border:1px solid #38bdf8;color:#7dd3fc;padding:4px 11px;border-radius:8px;font-weight:700;font-size:14px}
  .badge{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:8px;font-size:11px;font-weight:700;border:1px solid transparent;white-space:nowrap}
  .b-ok{background:#dcfce7;color:#166534;border-color:#86efac}
  .b-err{background:#fee2e2;color:#991b1b;border-color:#fca5a5}
  .b-warn{background:#fef3c7;color:#92400e;border-color:#fcd34d}
  .b-info{background:#e0f2fe;color:#075985;border-color:#7dd3fc}
  .b-dark{background:#1e293b;color:#cbd5e1;border-color:#475569}
  .b-purple{background:#ede9fe;color:#5b21b6;border-color:#c4b5fd}
  .wrap{max-width:1320px;margin:0 auto;padding:16px}
  .meta-strip{display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:10px 14px;margin-bottom:14px;font-size:12px;color:#334155;box-shadow:0 1px 2px rgba(15,23,42,.04)}
  .tabs{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px;background:#fff;padding:7px;border-radius:13px;border:1px solid #cbd5e1;box-shadow:0 1px 2px rgba(15,23,42,.04)}
  .tbtn{border:1px solid transparent;background:transparent;color:#334155;padding:9px 13px;border-radius:9px;font-weight:700;font-size:12.5px;cursor:pointer;font-family:inherit;transition:all .15s;display:inline-flex;align-items:center;gap:6px}
  .tbtn:hover{background:#f1f5f9;color:#0f172a}
  .tbtn.active{background:#0f172a;color:#fff;box-shadow:0 2px 6px rgba(15,23,42,.18)}
  .card{background:#fff;border:1px solid #cbd5e1;border-radius:14px;padding:16px;margin-bottom:14px;box-shadow:0 1px 3px rgba(15,23,42,.04)}
  .card h2{margin:0 0 12px;font-size:14.5px;font-weight:800;color:#0f172a;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #e2e8f0;padding-bottom:8px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(205px,1fr));gap:12px;margin-bottom:14px}
  .kpi{background:#fff;border:1px solid #cbd5e1;border-radius:13px;padding:14px;position:relative;overflow:hidden}
  .kpi-k{font-size:11.5px;color:#475569;font-weight:700;margin-bottom:5px;display:flex;justify-content:space-between;align-items:center}
  .kpi-v{font-size:23px;font-weight:800;color:#0f172a;line-height:1.25}
  .kpi-s{font-size:11px;color:#64748b;margin-top:5px}
  .subpanel{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:13px}
  .bar-bg{width:100%;height:9px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin:7px 0 4px}
  .bar-fill{height:100%;border-radius:999px;transition:width .35s ease}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
  .three{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:14px}
  @media(max-width:960px){.two,.three{grid-template-columns:1fr}}
  .frow{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:10px}
  label{display:block;font-size:11.5px;font-weight:700;color:#334155;margin-bottom:4px}
  input,select,textarea{width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font-family:inherit;font-size:12.5px;background:#fff;color:#0f172a}
  input:focus,select:focus,textarea:focus{outline:2px solid #0284c7;outline-offset:1px;border-color:#0284c7}
  textarea{font-family:'JetBrains Mono',monospace;direction:ltr;min-height:86px}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;padding:8px 13px;border-radius:8px;font-family:inherit;font-weight:700;font-size:12px;cursor:pointer;text-decoration:none;transition:all .12s}
  .btn:hover{filter:brightness(0.95)}
  .btn-ok{background:#15803d;color:#fff;border-color:#15803d}
  .btn-err{background:#dc2626;color:#fff;border-color:#dc2626}
  .btn-sec{background:#0284c7;color:#fff;border-color:#0284c7}
  .btn-warn{background:#d97706;color:#fff;border-color:#d97706}
  .btn-dark{background:#1e293b;color:#fff;border-color:#1e293b}
  .btn-ghost{background:#334155;color:#f8fafc;border-color:#475569}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th,td{border:1px solid #e2e8f0;padding:8px 9px;text-align:right;vertical-align:middle}
  th{background:#f8fafc;font-weight:700;color:#334155;white-space:nowrap}
  .notice{padding:10px 14px;border-radius:10px;font-size:12.5px;margin-bottom:14px;border:1px solid transparent;display:none;font-weight:600}
  .notice-ok{background:#f0fdf4;border-color:#86efac;color:#166534;display:block}
  .notice-err{background:#fef2f2;border-color:#fca5a5;color:#991b1b;display:block}
  .notice-info{background:#f0f9ff;border-color:#7dd3fc;color:#0c4a6e;display:block}
  .warn-box{background:#fffbeb;border:1px solid #fcd34d;color:#78350f;padding:12px 14px;border-radius:10px;font-size:12.5px;line-height:1.85}
  .ok-box{background:#f0fdf4;border:1px solid #86efac;color:#166534;padding:12px 14px;border-radius:10px;font-size:12.5px;line-height:1.85}
  .err-box{background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;padding:12px 14px;border-radius:10px;font-size:12.5px;line-height:1.85}
  .info-box{background:#f0f9ff;border:1px solid #bae6fd;color:#0c4a6e;padding:12px 14px;border-radius:10px;font-size:12.5px;line-height:1.85}
  .pane{display:none}
  .pane.active{display:block}
  .board-card{background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:13px}
  .ctrl-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
  .ctrl-btn{padding:12px;font-size:13px;border-radius:10px}
  .kv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;font-size:12px}
  .kv-item{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px}
  .kv-k{font-size:10.5px;color:#64748b;font-weight:700}
  .kv-v{font-size:13px;font-weight:800;color:#0f172a;margin-top:2px;word-break:break-all}
  .diag-item{display:flex;gap:10px;align-items:flex-start;padding:11px 13px;border-radius:10px;border:1px solid #e2e8f0;margin-bottom:9px;font-size:12.5px}
  .diag-ok{background:#f0fdf4;border-color:#86efac;color:#14532d}
  .diag-warn{background:#fffbeb;border-color:#fcd34d;color:#78350f}
  .diag-err{background:#fef2f2;border-color:#fca5a5;color:#7f1d1d}
  iframe.proxy-frame{width:100%;height:74vh;border:1px solid #cbd5e1;border-radius:12px;background:#fff;margin-top:12px}
  .empty{padding:28px;text-align:center;color:#64748b;font-size:13px}
</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-in">
      <div class="brand-row">
        <span style="font-weight:800;font-size:15px;">داشبورد جامع ماینر</span>
        <span class="ip-pill mono" dir="ltr">\${minerIp}</span>
        <span id="box-badge" class="badge b-dark">در حال اتصال...</span>
        <span id="tunnel-badge" class="badge b-dark">تونل: در حال بررسی</span>
        <span id="health-badge" class="badge b-dark">سلامت: -</span>
      </div>
      <div class="brand-row">
        <span id="sync-badge" class="badge b-info mono" dir="ltr">3s</span>
        <button class="btn btn-sec" type="button" id="refresh-now-btn">بروزرسانی زنده</button>
        <a class="btn btn-ghost" href="/">بازگشت به پنل مرکزی</a>
      </div>
    </div>
  </header>

  <main class="wrap">
    <div id="action-notice" class="notice"></div>
    <div id="err-banner" style="display:none;margin-bottom:12px;"></div>
    <div id="meta-strip" class="meta-strip">در حال دریافت اطلاعات زنده ماینر از باکس <code class="mono" dir="ltr">\${safeDev}</code>...</div>

    <nav class="tabs" role="tablist">
      <button class="tbtn active" type="button" data-mtab="overview">نمای کلی</button>
      <button class="tbtn" type="button" data-mtab="hardware">هش‌بردها و فن‌ها</button>
      <button class="tbtn" type="button" data-mtab="pools">استخرها و شبکه</button>
      <button class="tbtn" type="button" data-mtab="controls">کنترل و فرمان‌ها</button>
      <button class="tbtn" type="button" data-mtab="rawproxy">صفحه کانفیگ ماینر (تونل مستقیم)</button>
      <button class="tbtn" type="button" data-mtab="diagnostics">عیب‌یابی و وضعیت</button>
    </nav>

    <section id="pane-overview" class="pane active">
      <div id="overview-body" class="card"><div class="empty">در حال دریافت تله‌متری جامع ماینر...</div></div>
    </section>

    <section id="pane-hardware" class="pane">
      <div id="hardware-body" class="card"><div class="empty">در حال دریافت اطلاعات هش‌بردها، چیپ‌ها و فن‌ها...</div></div>
    </section>

    <section id="pane-pools" class="pane">
      <div class="card"><h2>استخرهای فعال روی ماینر</h2><div id="pools-table-body" class="empty">در حال بارگذاری...</div></div>
      <div class="two">
        <div class="card" style="margin-bottom:0;">
          <h2>ویرایش و ارسال تنظیمات جدید استخر (Pool 1 / 2 / 3)</h2>
          <form id="native-pool-form">
            <div class="frow">
              <div><label>آدرس استخر ۱</label><input id="np-u1" dir="ltr" placeholder="stratum+tcp://..." required /></div>
              <div><label>ورکر ۱</label><input id="np-w1" dir="ltr" placeholder="account.worker1" required /></div>
              <div><label>رمز ۱</label><input id="np-p1" dir="ltr" value="x" /></div>
            </div>
            <div class="frow">
              <div><label>آدرس استخر ۲ (اختیاری)</label><input id="np-u2" dir="ltr" placeholder="stratum+tcp://..." /></div>
              <div><label>ورکر ۲</label><input id="np-w2" dir="ltr" /></div>
              <div><label>رمز ۲</label><input id="np-p2" dir="ltr" value="x" /></div>
            </div>
            <div class="frow">
              <div><label>آدرس استخر ۳ (اختیاری)</label><input id="np-u3" dir="ltr" placeholder="stratum+tcp://..." /></div>
              <div><label>ورکر ۳</label><input id="np-w3" dir="ltr" /></div>
              <div><label>رمز ۳</label><input id="np-p3" dir="ltr" value="x" /></div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <button class="btn btn-ok" type="submit">ارسال تنظیمات استخر به ماینر</button>
              <span style="font-size:11.5px;color:#64748b;">اعمال مستقیم از مسیر باکس روی شبکه محلی</span>
            </div>
          </form>
        </div>
        <div class="card" style="margin-bottom:0;">
          <h2>مشخصات سیستم و شبکه ماینر</h2>
          <div id="network-info-body" class="empty">در حال دریافت اطلاعات شبکه...</div>
        </div>
      </div>
    </section>

    <section id="pane-controls" class="pane">
      <div class="card">
        <h2>مدیریت ریست و ریبوت دستگاه (ماینر و باکس کنترل)</h2>
        <div id="reset-status-box" class="kv-grid" style="margin-bottom:12px;"></div>
        <div class="ctrl-grid">
          <button class="btn btn-err ctrl-btn" type="button" data-mcmd="reboot">ریست / ریبوت کامل ماینر</button>
          <button class="btn btn-warn ctrl-btn" type="button" id="soft-restart-miner-btn">راه‌اندازی مجدد نرم ماینینگ (Sleep→Wake)</button>
          <button class="btn btn-dark ctrl-btn" type="button" id="reboot-esp-box-btn">ریبوت باکس ESP32 (با حفظ برق ماینر)</button>
        </div>
      </div>

      <div class="card">
        <h2>فرمان‌های سریع کنترل ماینر</h2>
        <div class="info-box" style="margin-bottom:12px;">
          تمام فرمان‌ها از مسیر <b>سرور ← MQTT ← ESP32 ← شبکه محلی ماینر</b> ارسال می‌شوند. نتیجه اعمال معمولاً ظرف ۵ تا ۱۵ ثانیه در تله‌متری بالا دیده می‌شود.
        </div>
        <div class="ctrl-grid">
          <button class="btn btn-ok ctrl-btn" type="button" data-mcmd="wake">شروع ماینینگ (Wake)</button>
          <button class="btn btn-err ctrl-btn" type="button" data-mcmd="sleep">توقف / خواب (Sleep)</button>
          <button class="btn btn-dark ctrl-btn" type="button" data-mcmd="reboot">ریبوت کامل ماینر</button>
          <button class="btn btn-warn ctrl-btn" type="button" data-mcmd="locate">چشمک LED (Locate)</button>
          <button class="btn btn-sec ctrl-btn" type="button" data-mmode="low">حالت کم‌مصرف (Low)</button>
          <button class="btn ctrl-btn" type="button" data-mmode="normal">حالت نرمال (Normal)</button>
          <button class="btn ctrl-btn" type="button" id="rescan-btn">اسکن مجدد شبکه</button>
        </div>
      </div>

      <div class="card">
        <h2>کنسول ارسال دستور Raw JSON روی پورت TCP 4028</h2>
        <form id="raw-cmd-form">
          <label>متن دستور JSON (مثال: summary / stats / pools / devs / edevs / version / config)</label>
          <textarea id="raw-cmd-text">{"command":"summary"}</textarea>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;">
            <button class="btn btn-dark" type="submit">ارسال دستور Raw</button>
            <button class="btn" type="button" data-raw='{"command":"summary"}'>summary</button>
            <button class="btn" type="button" data-raw='{"command":"stats"}'>stats</button>
            <button class="btn" type="button" data-raw='{"command":"pools"}'>pools</button>
            <button class="btn" type="button" data-raw='{"command":"devs"}'>devs</button>
            <button class="btn" type="button" data-raw='{"command":"edevs"}'>edevs</button>
            <button class="btn" type="button" data-raw='{"command":"version"}'>version</button>
            <button class="btn" type="button" data-raw='{"command":"config"}'>config</button>
          </div>
        </form>
      </div>
    </section>

    <section id="pane-rawproxy" class="pane">
      <div class="card">
        <h2>
          <span>صفحه کانفیگ اصلی ماینر (تونل معکوس باینری TCP — بدون سخت‌افزار اضافه)</span>
          <span id="proxy-tunnel-pill" class="badge b-dark">در حال بررسی...</span>
        </h2>
        <div id="proxy-tunnel-info" class="info-box" style="margin-bottom:12px;">
          این مسیر بدون نیاز به هیچ سخت‌افزار اضافه، مستقیماً از طریق <b>همان ESP32 و همین سرور (پورت TCP 1884)</b> ارتباط خام HTTP را بدون MQTT و بدون Base64 با صف هوشمند حداکثر ۲ استریم هم‌زمان، بازنویسی لینک‌های CSS/JS/CGI و احراز هویت خودکار Digest برقرار می‌کند.
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:12px;">
          <div style="min-width:140px;"><label>نام کاربری وب ماینر</label><input id="mu" dir="ltr" value="root" /></div>
          <div style="min-width:140px;"><label>رمز وب ماینر</label><input id="mp" dir="ltr" type="password" value="root" /></div>
          <button class="btn btn-ok" type="button" id="load-proxy-btn">بارگذاری صفحه کانفیگ ماینر</button>
          <button class="btn btn-sec" type="button" id="open-proxy-tab-btn">باز کردن در تب مستقل ↗</button>
          <button class="btn" type="button" id="preset-root-btn">root / root</button>
          <button class="btn" type="button" id="preset-admin-btn">admin / admin</button>
          <button class="btn" type="button" id="unload-proxy-btn">بستن فریم</button>
        </div>
        <div id="proxy-slot"></div>
      </div>
    </section>

    <section id="pane-diagnostics" class="pane">
      <div class="card">
        <h2>عیب‌یابی خودکار و بررسی سلامت ماینر و تونل</h2>
        <div id="diagnostics-body" class="empty">در حال تحلیل داده‌های زنده...</div>
      </div>
    </section>
  </main>

  <script>
    const devId = \${JSON.stringify(safeDev)};
    const minerIp = \${JSON.stringify(minerIp)};
    const baseSrc = \${JSON.stringify(iframeSrc)};
    let currentMiner = null;
    let currentMeta = { phase: 'none', manualWatt: 0 };
    let currentDev = null;
    let isBoxOnline = false;
    let isTunnelLive = false;
    let serverTunnelPort = 1884;
    let poolFormInitialized = false;
    const sessionHist = { th: [], temp: [], watt: [] };

    function esc(s) {
      return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }
    function fmtUptime(sec) {
      const n = Math.max(0, Math.round(Number(sec || 0)));
      if (!n) return '-';
      const d = Math.floor(n / 86400);
      const h = Math.floor((n % 86400) / 3600);
      const m = Math.floor((n % 3600) / 60);
      if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
      if (h > 0) return h + 'h ' + m + 'm';
      return m + 'm';
    }
    function fmtCleanDurFa(sec) {
      const n = Math.max(0, Math.round(Number(sec || 0)));
      if (n < 60) return n + ' ثانیه';
      const d = Math.floor(n / 86400);
      const h = Math.floor((n % 86400) / 3600);
      const m = Math.floor((n % 3600) / 60);
      const parts = [];
      if (d > 0) parts.push(d + ' روز');
      if (h > 0) parts.push(h + ' ساعت');
      if (m > 0 || parts.length === 0) parts.push(m + ' دقیقه');
      return parts.join(' و ');
    }
    function resetReasonFa(r) {
      if (r === 'reject') return 'ریجکت جدید روی استخر';
      if (r === 'disconnect') return 'قطع ارتباط با استخر/ماینر';
      if (r === 'reboot') return 'ریست/ریبوت ماینر';
      if (r === 'pool_switch') return 'تغییر آدرس استخر';
      return 'آغاز پایش';
    }
    function fmtCompactNum(val) {
      const n = Number(val || 0);
      if (!isFinite(n) || n <= 0) return '-';
      if (n >= 1e12) return (n / 1e12).toFixed(2) + 'T';
      if (n >= 1e9) return (n / 1e9).toFixed(2) + 'G';
      if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
      return String(Math.round(n));
    }
    function showNotice(kind, text) {
      const el = document.getElementById('action-notice');
      el.className = 'notice notice-' + kind;
      el.textContent = text;
    }
    function getPhaseVoltage(ph, d) {
      if (!d) return 220;
      const v1 = Number(d.v1 || 0), v2 = Number(d.v2 || 0), v3 = Number(d.v3 || 0);
      if (ph === 'L2' && v2 > 80) return v2;
      if (ph === 'L3' && v3 > 80) return v3;
      return v1 > 80 ? v1 : 220;
    }
    function srcLabel(src) {
      if (src === 'psu') return 'سنسور PSU';
      if (src === 'esp') return 'سنسور ESP32';
      if (src === 'manual') return 'توان دستی';
      if (src === 'calc') return 'محاسبه‌شده';
      return 'نامشخص';
    }
    function buildSparklineSvg(arr, color, unit) {
      if (!arr || arr.length < 2) {
        return '<div style="font-size:11px;color:#94a3b8;padding:12px 0;text-align:center;">در حال جمع‌آوری نمونه... (' + (arr ? arr.length : 0) + ')</div>';
      }
      const w = 260, h = 58, pad = 6;
      const min = Math.min.apply(null, arr);
      const max = Math.max.apply(null, arr);
      const span = Math.max(0.01, max - min);
      const pts = arr.map((v, i) => {
        const x = pad + (i / (arr.length - 1)) * (w - pad * 2);
        const y = h - pad - ((v - min) / span) * (h - pad * 2);
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
      const last = arr[arr.length - 1];
      return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:60px;display:block;direction:ltr;">' +
        '<polyline fill="none" stroke="' + color + '" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="' + pts + '"/>' +
        '</svg>' +
        '<div style="display:flex;justify-content:space-between;font-size:10.5px;color:#64748b;" class="mono" dir="ltr">' +
          '<span>Min: ' + min.toFixed(1) + unit + '</span>' +
          '<span style="color:#0f172a;font-weight:700;">Now: ' + last.toFixed(1) + unit + '</span>' +
          '<span>Max: ' + max.toFixed(1) + unit + '</span>' +
        '</div>';
    }
    function buildTimeframeBarsSvg(m) {
      const items = [
        { label: '5s', val: Number(m.th || 0), col: '#0284c7' },
        { label: '1m', val: Number(m.th1m || 0), col: '#0ea5e9' },
        { label: '5m', val: Number(m.th5m || 0), col: '#0369a1' },
        { label: '15m', val: Number(m.th15m || 0), col: '#1d4ed8' },
        { label: 'Avg', val: Number(m.thAvg || 0), col: '#4f46e5' },
        { label: 'Ideal', val: Number(m.thIdeal || 0), col: '#0f766e' }
      ];
      const maxV = Math.max(1, Math.max.apply(null, items.map(x => x.val)));
      const rows = items.map(it => {
        const pct = Math.max(0, Math.min(100, (it.val / maxV) * 100));
        return '<div style="display:grid;grid-template-columns:46px 1fr 78px;gap:8px;align-items:center;margin-bottom:7px;font-size:11.5px;">' +
          '<span class="mono" dir="ltr" style="font-weight:700;color:#334155;">' + esc(it.label) + '</span>' +
          '<div style="height:14px;background:#e2e8f0;border-radius:6px;overflow:hidden;">' +
            '<div style="height:100%;width:' + pct.toFixed(1) + '%;background:' + (it.val > 0 ? it.col : '#cbd5e1') + ';border-radius:6px;transition:width .35s;"></div>' +
          '</div>' +
          '<span class="mono" dir="ltr" style="text-align:left;font-weight:700;color:' + (it.val > 0 ? '#0f172a' : '#94a3b8') + ';">' + (it.val > 0 ? it.val.toFixed(2) + ' TH' : '-') + '</span>' +
        '</div>';
      }).join('');
      return rows;
    }
    function computeDiagnostics(m) {
      const checks = [];
      let sev = 0; // 0 ok, 1 warn, 2 err
      if (!isBoxOnline) {
        checks.push({ lvl: 'err', title: 'باکس ESP32 آفلاین است', desc: 'ارتباط تله‌متری با باکس ' + devId + ' قطع شده است.' });
        sev = 2;
      } else {
        checks.push({ lvl: 'ok', title: 'باکس ESP32 آنلاین و متصل است', desc: 'فریمور باکس: v' + ((currentDev && currentDev.fwVer) || '-') });
      }
      if (isTunnelLive) {
        checks.push({ lvl: 'ok', title: 'تونل مستقیم TCP (پورت ' + serverTunnelPort + ') فعال است', desc: 'امکان بارگذاری مستقیم صفحه کانفیگ ماینر بدون MQTT و Base64 فراهم است.' });
      } else {
        checks.push({ lvl: 'warn', title: 'تونل مستقیم TCP غیرفعال است', desc: 'برای باز کردن روان صفحه کانفیگ اصلی، فریمور ESP32 را به v9.5 آپدیت کنید و از باز بودن پورت TCP ' + serverTunnelPort + ' مطمئن شوید.' });
        if (sev < 1) sev = 1;
      }
      if (!m) {
        checks.push({ lvl: 'warn', title: 'تله‌متری ماینر هنوز ثبت نشده', desc: 'از تب کنترل دکمه «اسکن مجدد شبکه» را بزنید.' });
        return { checks, sev: Math.max(sev, 1) };
      }
      if (m.err) {
        checks.push({ lvl: 'err', title: 'کد خطای فعال روی ماینر', desc: 'پیام/کد خطا: ' + m.err });
        sev = 2;
      }
      const maxT = Number(m.chipTemp || m.temp || 0);
      if (maxT >= 88) { checks.push({ lvl: 'err', title: 'دمای بحرانی چیپ (' + maxT + '°C)', desc: 'تهویه یا دور فن‌ها را فوری بررسی کنید.' }); sev = 2; }
      else if (maxT >= 80) { checks.push({ lvl: 'warn', title: 'دمای بالای چیپ (' + maxT + '°C)', desc: 'دما نزدیک آستانه هشدار است.' }); if (sev < 1) sev = 1; }
      else if (maxT > 0) { checks.push({ lvl: 'ok', title: 'دمای چیپ در محدوده ایمن (' + maxT + '°C)', desc: 'تهویه ماینر مناسب است.' }); }

      const fanMax = Number(m.fan || 0);
      const thLive = Number(m.th || 0);
      if (thLive > 1 && fanMax === 0) {
        checks.push({ lvl: 'warn', title: 'دور فن گزارش نشده یا صفر است', desc: 'اگر فن فیزیکی می‌چرخد، این مدل/فریمور مقدار RPM را در API استاندارد ارسال نکرده است.' });
        if (sev < 1) sev = 1;
      } else if (fanMax > 0 && fanMax < 1200) {
        checks.push({ lvl: 'err', title: 'دور فن بسیار پایین (' + fanMax + ' RPM)', desc: 'احتمال خرابی فن یا انسداد جریان هوا.' });
        sev = 2;
      }

      const boards = Array.isArray(m.boards) ? m.boards : [];
      const deadBoards = boards.filter(b => Number(b.th || 0) <= 0.1 && (Number(b.chipsTotal || 0) > 0 || Number(b.chip || 0) > 0));
      if (deadBoards.length > 0) {
        checks.push({ lvl: 'err', title: deadBoards.length + ' هش‌برد بدون هش‌ریت شناسایی شد', desc: 'برد(ها): ' + deadBoards.map(b => '#' + b.idx).join(', ') });
        sev = 2;
      }
      const asicAlive = Number(m.asicAlive || 0);
      const asicTotal = Number(m.asicTotal || 0);
      if (asicTotal > 0 && asicAlive < asicTotal) {
        checks.push({ lvl: 'warn', title: 'چیپ غیرفعال شناسایی شد (' + asicAlive + '/' + asicTotal + ')', desc: (asicTotal - asicAlive) + ' چیپ ASIC پاسخ نمی‌دهد.' });
        if (sev < 1) sev = 1;
      }
      if (m.thIdeal > 0 && thLive > 0 && thLive < m.thIdeal * 0.85) {
        checks.push({ lvl: 'warn', title: 'هش‌ریت کمتر از ۸۵٪ مقدار ایده‌آل است', desc: thLive.toFixed(1) + ' از ' + Number(m.thIdeal).toFixed(1) + ' TH/s' });
        if (sev < 1) sev = 1;
      }
      const acc = Number(m.acc || 0), rej = Number(m.rej || 0), st = Number(m.stale || 0);
      const tot = acc + rej + st;
      if (tot > 20) {
        const rp = (rej / tot) * 100;
        const sp = (st / tot) * 100;
        if (rp >= 2) { checks.push({ lvl: 'warn', title: 'درصد Reject بالا (' + rp.toFixed(2) + '%)', desc: 'پینگ اینترنت یا تنظیمات استخر را بررسی کنید.' }); if (sev < 1) sev = 1; }
        if (sp >= 3) { checks.push({ lvl: 'warn', title: 'درصد Stale بالا (' + sp.toFixed(2) + '%)', desc: 'تاخیر شبکه محلی یا اینترنت بالاست.' }); if (sev < 1) sev = 1; }
      }
      const psuW = Number((m.psu && m.psu.watt) || m.watt || 0);
      const manualW = Number(currentMeta.manualWatt || 0);
      if (psuW <= 0 && manualW <= 0) {
        checks.push({ lvl: 'warn', title: 'سنسور توان PSU در این مدل وجود ندارد', desc: 'در تب «نمای کلی» توان دستی (W) و فاز را ثبت کنید تا آمپر هر فاز دقیق محاسبه شود.' });
      }
      return { checks, sev };
    }

    document.querySelectorAll('.tbtn[data-mtab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-mtab');
        document.querySelectorAll('.tbtn[data-mtab]').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + target));
      });
    });

    function renderMetaStrip(diagSev) {
      const m = currentMiner;
      const d = currentDev || {};
      const boxBadge = document.getElementById('box-badge');
      boxBadge.textContent = isBoxOnline ? ('باکس آنلاین: ' + devId) : ('باکس آفلاین: ' + devId);
      boxBadge.className = 'badge ' + (isBoxOnline ? 'b-ok' : 'b-err');

      const tunBadge = document.getElementById('tunnel-badge');
      const proxyPill = document.getElementById('proxy-tunnel-pill');
      const proxyInfo = document.getElementById('proxy-tunnel-info');
      if (isTunnelLive) {
        tunBadge.textContent = 'تونل مستقیم TCP: فعال (بدون MQTT)';
        tunBadge.className = 'badge b-ok';
        if (proxyPill) { proxyPill.textContent = 'تونل مستقیم TCP فعال (پورت ' + serverTunnelPort + ')'; proxyPill.className = 'badge b-ok'; }
        if (proxyInfo) {
          proxyInfo.className = 'ok-box';
          proxyInfo.innerHTML = '<b>تونل مستقیم فعال است!</b> درخواست‌های صفحه وب اصلی ماینر بدون MQTT و بدون Base64، مستقیماً از طریق باینری TCP پورت <b class="mono">' + esc(serverTunnelPort) + '</b> با صف حداکثر ۲ استریم هم‌زمان، بازنویسی مسیرها و Digest Auth خودکار ارسال می‌شوند.';
        }
      } else if (isBoxOnline) {
        tunBadge.textContent = 'تونل: پشتیبان MQTT';
        tunBadge.className = 'badge b-warn';
        if (proxyPill) { proxyPill.textContent = 'در انتظار اتصال تونل TCP ' + serverTunnelPort; proxyPill.className = 'badge b-warn'; }
        if (proxyInfo) {
          proxyInfo.className = 'warn-box';
          proxyInfo.innerHTML = 'باکس آنلاین است اما هنوز تونل مستقیم TCP روی پورت <b class="mono">' + esc(serverTunnelPort) + '</b> برقرار نیست (مسیر پشتیبان MQTT فعال است). برای سرعت و پایداری کامل بدون محدودیت حجم، <b>ESP32 را به v9.5 آپدیت کنید</b> و از باز بودن پورت TCP <b class="mono">' + esc(serverTunnelPort) + '</b> در فایروال سرور و دیتاسنتر مطمئن شوید.';
        }
      } else {
        tunBadge.textContent = 'تونل: آفلاین';
        tunBadge.className = 'badge b-err';
        if (proxyPill) { proxyPill.textContent = 'باکس آفلاین'; proxyPill.className = 'badge b-err'; }
      }

      const hBadge = document.getElementById('health-badge');
      hBadge.textContent = diagSev === 2 ? 'سلامت: بحرانی' : (diagSev === 1 ? 'سلامت: نیاز به بررسی' : 'سلامت: عالی');
      hBadge.className = 'badge ' + (diagSev === 2 ? 'b-err' : (diagSev === 1 ? 'b-warn' : 'b-ok'));

      const errBanner = document.getElementById('err-banner');
      if (m && m.err) {
        errBanner.style.display = 'block';
        errBanner.innerHTML = '<div class="err-box"><b>هشدار کد خطای ماینر:</b> <span class="mono" dir="ltr">' + esc(m.err) + '</span></div>';
      } else {
        errBanner.style.display = 'none';
      }

      const el = document.getElementById('meta-strip');
      if (!m) {
        el.innerHTML = '<span>باکس <code class="mono" dir="ltr">' + esc(devId) + '</code>: ماینر <code class="mono" dir="ltr">' + esc(minerIp) + '</code> هنوز در لیست اسکن‌شده دیده نشده است. دکمه «اسکن مجدد شبکه» را از تب کنترل بزنید.</span>';
        return;
      }
      el.innerHTML =
        '<span><b>برند / مدل:</b> ' + esc((m.brand || 'ASIC') + (m.model ? (' · ' + m.model) : '')) + '</span>' +
        '<span class="badge b-info mono" dir="ltr">' + esc(m.proto || '4028 TCP') + '</span>' +
        (m.mode ? '<span class="badge b-purple mono" dir="ltr">' + esc(m.mode) + '</span>' : '') +
        (m.hostname ? '<span><b>نام میزبان:</b> <code class="mono" dir="ltr">' + esc(m.hostname) + '</code></span>' : '') +
        '<span><b>فریمور:</b> <code class="mono" dir="ltr">' + esc(m.fw || '-') + '</code></span>' +
        '<span><b>MAC:</b> <code class="mono" dir="ltr">' + esc(m.mac || '-') + '</code></span>' +
        '<span><b>آپ‌تایم:</b> <code class="mono" dir="ltr">' + esc(fmtUptime(m.up)) + '</code></span>' +
        '<span><b>ولتاژ فاز باکس:</b> <code class="mono" dir="ltr">' + esc(getPhaseVoltage(currentMeta.phase, d)) + 'V</code></span>';
    }

    function renderOverview() {
      const box = document.getElementById('overview-body');
      const m = currentMiner;
      if (!m) {
        box.innerHTML = '<div class="empty">هنوز داده‌ای از ماینر <code class="mono" dir="ltr">' + esc(minerIp) + '</code> دریافت نشده است.</div>';
        return;
      }
      const psu = m.psu || {};
      const thLive = Number(m.th || 0);
      const thAvg = Number(m.thAvg || 0);
      const thIdeal = Number(m.thIdeal || 0);
      const idealPct = thIdeal > 0 ? Math.round((thLive / thIdeal) * 100) : 0;
      const chipT = Number(m.chipTemp || m.temp || 0);
      const pcbT = Number(m.pcbTemp || 0);
      const maxT = Number(m.temp || 0);
      const minT = Number(m.tempMin || 0);
      const fanMax = Number(m.fan || 0);
      const reportedW = Number(psu.watt || m.watt || 0);
      const manualW = Number(currentMeta.manualWatt || 0);
      const effWatt = reportedW > 0 ? reportedW : manualW;
      const wattSrc = reportedW > 0 ? 'psu' : (manualW > 0 ? 'manual' : 'none');
      const effJth = Number(m.eff || (effWatt > 0 && thLive > 0.5 ? (effWatt / thLive) : 0));
      const vin = Number(psu.vin || m.vin || 0);
      const vout = Number(psu.vout || 0);
      const pv = getPhaseVoltage(currentMeta.phase, currentDev);
      const rawIin = Number(psu.iin || m.iin || 0);
      let effAmps = 0;
      let iinSrc = 'none';
      if (psu.iinSrc === 'psu' && rawIin > 0) { effAmps = rawIin; iinSrc = 'psu'; }
      else if (effWatt > 0) { effAmps = effWatt / pv; iinSrc = wattSrc === 'manual' ? 'manual' : 'calc'; }

      const acc = Number(m.acc || 0);
      const rej = Number(m.rej || 0);
      const stale = Number(m.stale || 0);
      const discard = Number(m.discard || 0);
      const hw = Number(m.hw || 0);
      const totalShares = acc + rej + stale;
      const accPct = totalShares > 0 ? Math.round((acc / totalShares) * 1000) / 10 : 100;
      const wattPct = Math.min(100, Math.round((effWatt / 4200) * 100));
      const tempColor = maxT >= 85 ? '#dc2626' : (maxT >= 75 ? '#d97706' : '#16a34a');

      box.innerHTML =
        '<div class="grid">' +
          '<div class="kpi" style="border-top:4px solid #0284c7;">' +
            '<div class="kpi-k"><span>هش‌ریت لحظه‌ای</span>' + (idealPct > 0 ? '<span class="badge b-info mono" dir="ltr">' + esc(idealPct) + '%</span>' : '') + '</div>' +
            '<div class="kpi-v mono" dir="ltr">' + esc(thLive.toFixed(2)) + ' <span style="font-size:13px;color:#475569">TH/s</span></div>' +
            '<div class="kpi-s">میانگین: <span class="mono" dir="ltr">' + esc(thAvg > 0 ? thAvg.toFixed(2) : '-') + '</span> · ایده‌آل: <span class="mono" dir="ltr">' + esc(thIdeal > 0 ? thIdeal.toFixed(2) : '-') + '</span></div>' +
          '</div>' +
          '<div class="kpi" style="border-top:4px solid #6366f1;">' +
            '<div class="kpi-k"><span>راندمان انرژی (Efficiency)</span>' + (m.freqAvg ? '<span class="badge b-purple mono" dir="ltr">' + esc(m.freqAvg) + ' MHz</span>' : '') + '</div>' +
            '<div class="kpi-v mono" dir="ltr">' + esc(effJth > 0 ? effJth.toFixed(1) : '-') + ' <span style="font-size:13px;color:#475569">J/TH</span></div>' +
            '<div class="kpi-s">چیپ‌های سالم: <span class="mono" dir="ltr">' + esc(m.asicTotal > 0 ? (m.asicAlive + '/' + m.asicTotal) : '-') + '</span></div>' +
          '</div>' +
          '<div class="kpi" style="border-top:4px solid ' + tempColor + ';">' +
            '<div class="kpi-k"><span>دمای چیپ و برد</span><span class="badge b-dark mono" dir="ltr">Fan ' + esc(fanMax) + '</span></div>' +
            '<div class="kpi-v mono" dir="ltr" style="color:' + tempColor + ';">' + esc(chipT) + '°C</div>' +
            '<div class="kpi-s">PCB: <span class="mono" dir="ltr">' + esc(pcbT || '-') + '°C</span> · Min/Max: <span class="mono" dir="ltr">' + esc(minT || '-') + '/' + esc(maxT) + '°C</span></div>' +
          '</div>' +
          '<div class="kpi" style="border-top:4px solid #0d9488;">' +
            '<div class="kpi-k"><span>توان مصرفی و آمپر</span><span class="badge b-info">' + esc(srcLabel(wattSrc)) + '</span></div>' +
            '<div class="kpi-v mono" dir="ltr">' + esc(Math.round(effWatt)) + ' <span style="font-size:13px;color:#475569">W</span></div>' +
            '<div class="kpi-s"><span class="mono" dir="ltr">' + esc(effAmps.toFixed(2)) + ' A</span> @ <span class="mono" dir="ltr">' + esc(vin || pv) + 'V</span> (' + esc(srcLabel(iinSrc)) + ')</div>' +
          '</div>' +
        '</div>' +

        '<div class="two">' +
          '<div class="subpanel">' +
            '<div style="font-weight:800;font-size:13px;margin-bottom:10px;color:#0f172a;">مقایسه هش‌ریت در بازه‌های زمانی (TH/s)</div>' +
            buildTimeframeBarsSvg(m) +
          '</div>' +
          '<div class="subpanel">' +
            '<div style="font-weight:800;font-size:13px;margin-bottom:8px;color:#0f172a;">نمودار زنده نشست مرورگر (حداکثر ۶۰ نمونه)</div>' +
            '<div style="display:grid;gap:6px;">' +
              '<div style="background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;"><div style="font-size:10.5px;color:#475569;font-weight:700;">هش‌ریت (TH/s)</div>' + buildSparklineSvg(sessionHist.th, '#0284c7', 'TH') + '</div>' +
              '<div style="background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;"><div style="font-size:10.5px;color:#475569;font-weight:700;">دمای چیپ (°C)</div>' + buildSparklineSvg(sessionHist.temp, '#dc2626', '°C') + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="two">' +
          '<div class="subpanel">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:13px;margin-bottom:6px;">' +
              '<span>جزئیات پاور و تغذیه (PSU)</span>' +
              '<span class="badge b-info">' + esc(srcLabel(psu.vinSrc || 'none')) + '</span>' +
            '</div>' +
            '<div class="bar-bg"><div class="bar-fill" style="width:' + wattPct + '%;background:' + (wattPct > 88 ? '#dc2626' : '#0d9488') + ';"></div></div>' +
            '<div class="kv-grid" style="margin-top:10px;">' +
              '<div class="kv-item"><div class="kv-k">ولتاژ ورودی (Vin)</div><div class="kv-v mono" dir="ltr">' + esc(vin || '-') + ' V</div></div>' +
              '<div class="kv-item"><div class="kv-k">ولتاژ خروجی (Vout)</div><div class="kv-v mono" dir="ltr">' + esc(vout || '-') + ' V</div></div>' +
              '<div class="kv-item"><div class="kv-k">جریان ورودی (Iin)</div><div class="kv-v mono" dir="ltr">' + esc(effAmps.toFixed(2)) + ' A</div></div>' +
              '<div class="kv-item"><div class="kv-k">منبع توان</div><div class="kv-v">' + esc(wattSrc === 'none' ? 'بدون سنسور' : srcLabel(wattSrc)) + '</div></div>' +
            '</div>' +
          '</div>' +
          '<div class="subpanel">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:13px;margin-bottom:6px;">' +
              '<span>سلامت Shareها و آمار استخر</span>' +
              '<span class="badge ' + (accPct >= 98 ? 'b-ok' : 'b-warn') + ' mono" dir="ltr">' + esc(accPct) + '% OK</span>' +
            '</div>' +
            '<div class="bar-bg"><div class="bar-fill" style="width:' + Math.min(100, accPct) + '%;background:#16a34a;"></div></div>' +
            '<div class="kv-grid" style="margin-top:10px;">' +
              '<div class="kv-item"><div class="kv-k">Accepted / Rejected</div><div class="kv-v mono" dir="ltr"><span style="color:#15803d">' + esc(acc) + '</span> / <span style="color:' + (rej > 0 ? '#dc2626' : '#334155') + '">' + esc(rej) + '</span></div></div>' +
              '<div class="kv-item"><div class="kv-k">Stale / Discard / HW</div><div class="kv-v mono" dir="ltr">' + esc(stale) + ' / ' + esc(discard) + ' / ' + esc(hw) + '</div></div>' +
              '<div class="kv-item"><div class="kv-k">Best Share / Diff</div><div class="kv-v mono" dir="ltr">' + esc(fmtCompactNum(m.bestShare)) + ' / ' + esc(fmtCompactNum(m.diff)) + '</div></div>' +
              '<div class="kv-item"><div class="kv-k">Blocks / GetWorks</div><div class="kv-v mono" dir="ltr">' + esc(m.blocks || 0) + ' / ' + esc(fmtCompactNum(m.works)) + '</div></div>' +
            '</div>' +
            '<div style="font-size:11.5px;color:#475569;margin-top:8px;">استخر فعال: <code class="mono" dir="ltr">' + esc(m.pool || '-') + '</code></div>' +
          '</div>' +
        '</div>' +

        '<div class="two">' +
          '<div class="subpanel" style="border-color:#86efac;background:#f0fdf4;">' +
            '<div style="font-weight:800;font-size:13px;color:#14532d;margin-bottom:6px;">⏱️ تایم اتصال به استخر بدون قطع و بدون ریجکت</div>' +
            '<div style="font-size:22px;font-weight:900;color:#15803d;margin-bottom:6px;">' + esc(fmtCleanDurFa(m.poolCleanSec || 0)) + '</div>' +
            '<div class="kv-grid">' +
              '<div class="kv-item"><div class="kv-k">اتصال پیوسته (بدون قطعی)</div><div class="kv-v">' + esc(fmtCleanDurFa(m.poolConnSec || 0)) + '</div></div>' +
              '<div class="kv-item"><div class="kv-k">بهترین رکورد بدون ریجکت</div><div class="kv-v">' + esc(fmtCleanDurFa(m.poolBestCleanSec || 0)) + '</div></div>' +
            '</div>' +
            '<div style="font-size:11px;color:#166534;margin-top:6px;">آخرین علت صفر شدن شمارنده: <b>' + esc(resetReasonFa(m.poolCleanResetReason)) + '</b></div>' +
          '</div>' +
          '<div class="subpanel" style="border-color:' + (m.err ? '#fca5a5' : '#cbd5e1') + ';background:' + (m.err ? '#fef2f2' : '#f8fafc') + ';">' +
            '<div style="font-weight:800;font-size:13px;color:' + (m.err ? '#991b1b' : '#0f172a') + ';margin-bottom:6px;">🚨 ارورها و تاریخچه خطاهای دستگاه</div>' +
            (m.err ? ('<div class="err-box" style="margin-bottom:8px;"><b>خطای فعال:</b> <span class="mono" dir="ltr">' + esc(m.err) + '</span></div>') : '<div style="font-size:12px;color:#15803d;font-weight:700;margin-bottom:8px;">✔ در حال حاضر هیچ کد ارور فعالی از ماینر گزارش نشده است.</div>') +
            '<div style="font-size:11.5px;color:#475569;">خطاهای سخت‌افزاری (HW Errors): <b class="mono" style="color:' + (hw > 0 ? '#dc2626' : '#0f172a') + '">' + esc(hw) + '</b></div>' +
            ((Array.isArray(m.errHistory) && m.errHistory.length)
              ? ('<div style="margin-top:8px;max-height:92px;overflow-y:auto;font-size:11px;">' + m.errHistory.slice(0, 6).map(eh => '<div style="display:flex;justify-content:space-between;border-top:1px solid #e2e8f0;padding:3px 0;"><code class="mono" dir="ltr">' + esc(eh.code) + '</code><span style="color:#64748b">' + esc(new Date(eh.ts).toLocaleString('fa-IR')) + '</span></div>').join('') + '</div>')
              : '') +
          '</div>' +
        '</div>' +

        '<div class="subpanel" style="border-color:#cbd5e1;">' +
          '<div style="font-weight:800;font-size:13px;margin-bottom:8px;">تخصیص فاز برق و توان دستی (برای محاسبه دقیق مجموع آمپر هر فاز)</div>' +
          '<form id="meta-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:end;">' +
            '<div style="min-width:150px;"><label>فاز برق این ماینر</label><select id="mf-phase">' +
              '<option value="none"' + (currentMeta.phase === 'none' ? ' selected' : '') + '>نامشخص</option>' +
              '<option value="L1"' + (currentMeta.phase === 'L1' ? ' selected' : '') + '>فاز L1</option>' +
              '<option value="L2"' + (currentMeta.phase === 'L2' ? ' selected' : '') + '>فاز L2</option>' +
              '<option value="L3"' + (currentMeta.phase === 'L3' ? ' selected' : '') + '>فاز L3</option>' +
            '</select></div>' +
            '<div style="min-width:190px;"><label>توان دستی (W) — اگر PSU سنسور ندارد</label><input id="mf-watt" type="number" min="0" max="15000" step="10" value="' + esc(currentMeta.manualWatt || '') + '" placeholder="مثلاً 1350" /></div>' +
            '<button class="btn btn-sec" type="submit">ذخیره فاز و توان دستی</button>' +
          '</form>' +
        '</div>';

      const metaForm = document.getElementById('meta-form');
      if (metaForm) {
        metaForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const ph = document.getElementById('mf-phase').value;
          const mw = Number(document.getElementById('mf-watt').value || 0);
          try {
            const r = await fetch('/api/miner-meta', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ deviceId: devId, ip: minerIp, phase: ph, manualWatt: mw })
            });
            const j = await r.json();
            if (!r.ok) return showNotice('err', j.error || 'خطا در ذخیره اطلاعات فاز');
            currentMeta = { phase: ph, manualWatt: mw };
            showNotice('ok', 'فاز برق و توان دستی ماینر ذخیره شد.');
            renderOverview();
          } catch (e) {
            showNotice('err', 'عدم دسترسی به سرور');
          }
        });
      }
    }

    function renderHardware() {
      const box = document.getElementById('hardware-body');
      const m = currentMiner;
      if (!m) {
        box.innerHTML = '<div class="empty">اطلاعات سخت‌افزاری هنوز دریافت نشده است.</div>';
        return;
      }
      const boards = Array.isArray(m.boards) ? m.boards : [];
      const fans = Array.isArray(m.fans) && m.fans.length ? m.fans : (m.fan ? [m.fan] : []);
      const errBlock = m.err ? '<div class="err-box" style="margin-bottom:12px;"><b>خطای گزارش‌شده از سخت‌افزار:</b> <span class="mono" dir="ltr">' + esc(m.err) + '</span></div>' : '';

      const boardsHtml = boards.length
        ? '<div class="grid">' + boards.map(b => {
            const ct = Number(b.chip || 0);
            const pt = Number(b.pcb || 0);
            const bTh = Number(b.th || 0);
            const bIdeal = Number(b.ideal || 0);
            const bPct = bIdeal > 0 ? Math.min(100, Math.round((bTh / bIdeal) * 100)) : 0;
            const cAlive = Number(b.chips || 0);
            const cTot = Number(b.chipsTotal || 0);
            const dead = bTh <= 0.1 && (cTot > 0 || ct > 0);
            const tCol = ct >= 85 ? '#dc2626' : (ct >= 75 ? '#d97706' : '#15803d');
            const stBadge = dead ? '<span class="badge b-err">غیرفعال</span>' : ((cTot > 0 && cAlive < cTot) || ct >= 82 ? '<span class="badge b-warn">نیاز به بررسی</span>' : '<span class="badge b-ok">سالم</span>');
            return '<div class="board-card" style="border-top:3px solid ' + (dead ? '#dc2626' : tCol) + ';">' +
              '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
                '<b>هش‌برد #' + esc(b.idx) + '</b>' + stBadge +
              '</div>' +
              '<div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px;">' +
                '<span class="mono" dir="ltr" style="font-size:16px;font-weight:800;">' + esc(bTh.toFixed(2)) + ' TH/s</span>' +
                (bIdeal > 0 ? '<span class="mono" dir="ltr" style="color:#64748b;">Ideal: ' + esc(bIdeal.toFixed(1)) + ' (' + esc(bPct) + '%)</span>' : '') +
              '</div>' +
              (bIdeal > 0 ? '<div class="bar-bg"><div class="bar-fill" style="width:' + bPct + '%;background:' + (bPct < 80 ? '#dc2626' : '#0284c7') + ';"></div></div>' : '') +
              '<div style="font-size:12px;display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:8px;">' +
                '<div>چیپ: <b class="mono" style="color:' + tCol + ';">' + esc(ct) + '°C</b></div>' +
                '<div>برد: <b class="mono">' + esc(pt || '-') + '°C</b></div>' +
                '<div>فرکانس: <b class="mono">' + esc(b.freq ? (b.freq + ' MHz') : '-') + '</b></div>' +
                '<div>ولتاژ: <b class="mono">' + esc(b.volt ? (b.volt + ' mV') : '-') + '</b></div>' +
                '<div>چیپ‌های سالم: <b class="mono" style="color:' + (cTot > 0 && cAlive < cTot ? '#d97706' : '#0f172a') + ';">' + esc(cTot > 0 ? (cAlive + '/' + cTot) : '-') + '</b></div>' +
                '<div>HW Err: <b class="mono" style="color:' + (Number(b.hw || 0) > 0 ? '#dc2626' : '#334155') + ';">' + esc(b.hw != null ? b.hw : 0) + '</b></div>' +
              '</div></div>';
          }).join('') + '</div>'
        : '<div class="warn-box">اطلاعات تفکیکی هش‌بردها از این ماینر/فریمور دریافت نشده است.</div>';

      const fansHtml = fans.length
        ? '<div class="grid">' + fans.map((rpm, i) => {
            const r = Number(rpm || 0);
            const pct = Math.min(100, Math.round((r / 7000) * 100));
            return '<div class="board-card">' +
              '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:12.5px;"><span>فن #' + (i + 1) + '</span><span class="mono" dir="ltr">' + esc(r) + ' RPM</span></div>' +
              '<div class="bar-bg"><div class="bar-fill" style="width:' + pct + '%;background:' + (r < 1200 ? '#dc2626' : (pct > 85 ? '#d97706' : '#0284c7')) + ';"></div></div>' +
              '<div style="font-size:11px;color:' + (r < 1200 ? '#dc2626' : '#64748b') + ';font-weight:600;">' + (r < 1200 ? 'هشدار دور فن بسیار پایین!' : ('تقریباً ' + esc(pct) + '٪ از حداکثر توان')) + '</div>' +
            '</div>';
          }).join('') + '</div>'
        : '<div class="warn-box">دور فن برای این ماینر گزارش نشده است.</div>';

      box.innerHTML = errBlock +
        '<h2>وضعیت هش‌بردها، چیپ‌ها، فرکانس و ولتاژ</h2>' + boardsHtml +
        '<h2 style="margin-top:18px;">دور فن‌ها (RPM)</h2>' + fansHtml;
    }

    function renderPoolsAndNetwork() {
      const m = currentMiner;
      const tb = document.getElementById('pools-table-body');
      const netBody = document.getElementById('network-info-body');
      if (!m) {
        tb.className = 'empty';
        tb.textContent = 'اطلاعات استخر دریافت نشده است.';
        netBody.className = 'empty';
        netBody.textContent = 'اطلاعات شبکه دریافت نشده است.';
        return;
      }
      const pools = Array.isArray(m.pools) ? m.pools : [];
      if (!pools.length && (!m.pool || m.pool === '-')) {
        tb.className = 'empty';
        tb.textContent = 'استخری گزارش نشده است.';
      } else {
        tb.className = '';
        const list = pools.length ? pools : [{ idx: 0, prio: 0, url: m.pool, user: m.poolUser, status: 'Active' }];
        tb.innerHTML = '<div style="overflow-x:auto;"><table><thead><tr><th>#</th><th>اولویت</th><th>وضعیت</th><th>آدرس استخر</th><th>ورکر</th><th>Accepted</th><th>Rejected</th><th>Stale</th><th>Diff</th><th>Last Share</th></tr></thead><tbody>' +
          list.map((p, i) => {
            const st = String(p.status || '-');
            const ok = st.toLowerCase() === 'alive' || st.toLowerCase() === 'active';
            return '<tr>' +
              '<td class="mono">' + esc(p.idx != null ? p.idx : i) + '</td>' +
              '<td class="mono">' + esc(p.prio != null ? p.prio : i) + '</td>' +
              '<td><span class="badge ' + (ok ? 'b-ok' : 'b-warn') + '">' + esc(st) + '</span></td>' +
              '<td class="mono" dir="ltr">' + esc(p.url || '-') + '</td>' +
              '<td class="mono" dir="ltr">' + esc(p.user || '-') + '</td>' +
              '<td class="mono">' + esc(p.accepted != null ? p.accepted : '-') + '</td>' +
              '<td class="mono">' + esc(p.rejected != null ? p.rejected : '-') + '</td>' +
              '<td class="mono">' + esc(p.stale != null ? p.stale : '-') + '</td>' +
              '<td class="mono" dir="ltr">' + esc(p.diff != null ? fmtCompactNum(p.diff) : '-') + '</td>' +
              '<td class="mono" dir="ltr">' + esc(p.lastShare || '-') + '</td>' +
            '</tr>';
          }).join('') + '</tbody></table></div>';
      }
      if (!poolFormInitialized) {
        const p0 = pools[0] || {};
        const p1 = pools[1] || {};
        const p2 = pools[2] || {};
        document.getElementById('np-u1').value = p0.url || (m.pool && m.pool !== '-' ? m.pool : '');
        document.getElementById('np-w1').value = p0.user || m.poolUser || '';
        document.getElementById('np-u2').value = p1.url || '';
        document.getElementById('np-w2').value = p1.user || '';
        document.getElementById('np-u3').value = p2.url || '';
        document.getElementById('np-w3').value = p2.user || '';
        poolFormInitialized = true;
      }

      netBody.className = 'kv-grid';
      netBody.innerHTML =
        '<div class="kv-item"><div class="kv-k">آدرس IP</div><div class="kv-v mono" dir="ltr">' + esc(minerIp) + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">آدرس MAC</div><div class="kv-v mono" dir="ltr">' + esc(m.mac || '-') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">Hostname</div><div class="kv-v mono" dir="ltr">' + esc(m.hostname || '-') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">Gateway</div><div class="kv-v mono" dir="ltr">' + esc(m.gw || '-') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">DNS</div><div class="kv-v mono" dir="ltr">' + esc(m.dns || '-') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">مدل / برند</div><div class="kv-v">' + esc((m.brand || 'ASIC') + ' ' + (m.model || '')) + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">نسخه فریمور</div><div class="kv-v mono" dir="ltr">' + esc(m.fw || '-') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">پروتکل API</div><div class="kv-v mono" dir="ltr">' + esc(m.proto || '4028') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">حالت کاری (Mode)</div><div class="kv-v mono" dir="ltr">' + esc(m.mode || 'Normal') + '</div></div>' +
        '<div class="kv-item"><div class="kv-k">آپ‌تایم</div><div class="kv-v mono" dir="ltr">' + esc(fmtUptime(m.up)) + '</div></div>';
    }

    function renderDiagnostics(diag) {
      const box = document.getElementById('diagnostics-body');
      box.className = '';
      const m = currentMiner;
      const errHist = (m && Array.isArray(m.errHistory)) ? m.errHistory : [];
      const errHistHtml = errHist.length
        ? ('<div class="subpanel" style="margin-top:12px;border-color:#fca5a5;background:#fef2f2;"><div style="font-weight:800;font-size:13px;color:#991b1b;margin-bottom:6px;">تاریخچه کدهای ارور ثبت‌شده روی دستگاه (' + errHist.length + ')</div>' +
            errHist.map(eh => '<div style="display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-top:1px solid #fecaca;font-size:12px;"><code class="mono" dir="ltr" style="color:#991b1b;font-weight:700;">' + esc(eh.code) + '</code><span style="color:#64748b">' + esc(new Date(eh.ts).toLocaleString('fa-IR')) + '</span></div>').join('') +
           '</div>')
        : '<div class="subpanel" style="margin-top:12px;"><div style="font-size:12px;color:#15803d;font-weight:700;">هیچ تاریخچه خطای سخت‌افزاری برای این ماینر ثبت نشده است.</div></div>';
      box.innerHTML = diag.checks.map(c => {
        const icon = c.lvl === 'ok' ? '✔' : (c.lvl === 'warn' ? '⚠' : '✖');
        return '<div class="diag-item diag-' + esc(c.lvl) + '">' +
          '<b style="font-size:15px;line-height:1.2;">' + icon + '</b>' +
          '<div><div style="font-weight:800;">' + esc(c.title) + '</div><div style="font-size:12px;margin-top:2px;">' + esc(c.desc) + '</div></div>' +
        '</div>';
      }).join('') + errHistHtml;

      const rstBox = document.getElementById('reset-status-box');
      if (rstBox) {
        rstBox.innerHTML =
          '<div class="kv-item"><div class="kv-k">آپ‌تایم واقعی ماینر</div><div class="kv-v">' + esc(m ? fmtCleanDurFa(m.up || 0) : '-') + '</div></div>' +
          '<div class="kv-item"><div class="kv-k">دلیل آخرین ریست باکس ESP32</div><div class="kv-v" dir="ltr">' + esc((currentDev && currentDev.resetReason) || '-') + '</div></div>' +
          '<div class="kv-item"><div class="kv-k">اتصال پایدار بدون قطع/ریجکت</div><div class="kv-v" style="color:#15803d">' + esc(m ? fmtCleanDurFa(m.poolCleanSec || 0) : '-') + '</div></div>' +
          '<div class="kv-item"><div class="kv-k">ارور فعال دستگاه</div><div class="kv-v" style="color:' + (m && m.err ? '#dc2626' : '#15803d') + '">' + esc(m && m.err ? m.err : 'بدون خطا') + '</div></div>';
      }
    }

    async function sendMinerCmd(payload, label) {
      try {
        const res = await fetch('/api/miner', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({ deviceId: devId, ip: minerIp }, payload))
        });
        const j = await res.json();
        if (!res.ok) return showNotice('err', j.error || 'خطا در ارسال فرمان');
        showNotice('ok', 'فرمان «' + label + '» با موفقیت به ESP32 ارسال شد.');
      } catch (e) {
        showNotice('err', 'ارتباط با سرور برقرار نشد.');
      }
    }

    document.querySelectorAll('[data-mcmd]').forEach(btn => {
      btn.addEventListener('click', () => {
        sendMinerCmd({ action: btn.getAttribute('data-mcmd') }, btn.textContent.trim());
      });
    });
    document.querySelectorAll('[data-mmode]').forEach(btn => {
      btn.addEventListener('click', () => {
        sendMinerCmd({ action: 'power_mode', mode: btn.getAttribute('data-mmode') }, btn.textContent.trim());
      });
    });
    document.getElementById('rescan-btn').addEventListener('click', () => {
      sendMinerCmd({ action: 'scan' }, 'اسکن مجدد شبکه');
    });
    const softRestartBtn = document.getElementById('soft-restart-miner-btn');
    if (softRestartBtn) {
      softRestartBtn.addEventListener('click', async () => {
        await sendMinerCmd({ action: 'sleep' }, 'توقف موقت ماینینگ');
        showNotice('info', 'دستور توقف ارسال شد؛ پس از ۱۲ ثانیه دستور شروع مجدد ارسال می‌شود...');
        setTimeout(() => { sendMinerCmd({ action: 'wake' }, 'شروع مجدد ماینینگ'); }, 12000);
      });
    }
    const rebootEspBtn = document.getElementById('reboot-esp-box-btn');
    if (rebootEspBtn) {
      rebootEspBtn.addEventListener('click', async () => {
        try {
          const res = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: devId, config: { reboot: true, otaHold: true, otaHoldSec: 300 } })
          });
          const j = await res.json();
          if (!res.ok) return showNotice('err', j.error || 'خطا در ارسال فرمان ریبوت باکس');
          showNotice('ok', 'فرمان ریبوت باکس ESP32 (با حفظ رله کنتاکتور به مدت ۵ دقیقه) ارسال شد.');
        } catch (e) {
          showNotice('err', 'ارتباط با سرور برقرار نشد.');
        }
      });
    }
    document.querySelectorAll('[data-raw]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('raw-cmd-text').value = btn.getAttribute('data-raw');
      });
    });
    document.getElementById('raw-cmd-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const raw = document.getElementById('raw-cmd-text').value.trim();
      if (!raw) return;
      sendMinerCmd({ action: 'raw', cmd: raw }, 'Raw 4028');
    });
    document.getElementById('native-pool-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      sendMinerCmd({
        action: 'set_pools',
        p1u: document.getElementById('np-u1').value.trim(),
        p1w: document.getElementById('np-w1').value.trim(),
        p1p: document.getElementById('np-p1').value,
        p2u: document.getElementById('np-u2').value.trim(),
        p2w: document.getElementById('np-w2').value.trim(),
        p2p: document.getElementById('np-p2').value,
        p3u: document.getElementById('np-u3').value.trim(),
        p3w: document.getElementById('np-w3').value.trim(),
        p3p: document.getElementById('np-p3').value
      }, 'ویرایش استخرها');
    });

    async function saveProxyAuth() {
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
    }
    async function loadProxyFrame() {
      const slot = document.getElementById('proxy-slot');
      showNotice('info', 'در حال ارسال اطلاعات ورود و باز کردن صفحه کانفیگ ماینر از تونل مستقیم...');
      await saveProxyAuth();
      const url = baseSrc + (baseSrc.includes('?') ? '&' : '?') + '_t=' + Date.now();
      slot.innerHTML = '<iframe class="proxy-frame" src="' + url + '"></iframe>';
    }
    document.getElementById('load-proxy-btn').addEventListener('click', loadProxyFrame);
    document.getElementById('open-proxy-tab-btn').addEventListener('click', async () => {
      await saveProxyAuth();
      const a = document.createElement('a');
      a.href = baseSrc;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    document.getElementById('preset-root-btn').addEventListener('click', () => {
      document.getElementById('mu').value = 'root';
      document.getElementById('mp').value = 'root';
      loadProxyFrame();
    });
    document.getElementById('preset-admin-btn').addEventListener('click', () => {
      document.getElementById('mu').value = 'admin';
      document.getElementById('mp').value = 'admin';
      loadProxyFrame();
    });
    document.getElementById('unload-proxy-btn').addEventListener('click', () => {
      document.getElementById('proxy-slot').innerHTML = '';
    });

    async function fetchMinerState() {
      const sb = document.getElementById('sync-badge');
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (res.status === 401) { window.location.href = '/'; return; }
        const data = await res.json();
        currentDev = (data.devices && data.devices[devId]) || null;
        const list = (data.minersByDevice && data.minersByDevice[devId]) || [];
        currentMiner = list.find(x => x && x.ip === minerIp) || null;
        const metaMap = (data.minerMetaByDevice && data.minerMetaByDevice[devId]) || {};
        currentMeta = metaMap[minerIp] || { phase: 'none', manualWatt: 0 };
        const isFresh = Boolean(currentDev && currentDev.lastSeen && (data.serverTime - currentDev.lastSeen < 18000));
        isBoxOnline = Boolean(currentDev && currentDev.status !== 'offline' && isFresh);
        isTunnelLive = Boolean(data.tunnelOnline && data.tunnelOnline[devId]);
        serverTunnelPort = Number(data.tunnelPort || 1884);

        if (currentMiner) {
          sessionHist.th.push(Number(currentMiner.th || 0));
          sessionHist.temp.push(Number(currentMiner.chipTemp || currentMiner.temp || 0));
          sessionHist.watt.push(Number((currentMiner.psu && currentMiner.psu.watt) || currentMiner.watt || currentMeta.manualWatt || 0));
          if (sessionHist.th.length > 60) sessionHist.th.shift();
          if (sessionHist.temp.length > 60) sessionHist.temp.shift();
          if (sessionHist.watt.length > 60) sessionHist.watt.shift();
        }

        const diag = computeDiagnostics(currentMiner);
        renderMetaStrip(diag.sev);
        renderOverview();
        renderHardware();
        renderPoolsAndNetwork();
        renderDiagnostics(diag);
        sb.textContent = new Date().toLocaleTimeString('fa-IR');
      } catch (e) {
        sb.textContent = 'خطا در همگام‌سازی';
      }
    }
    document.getElementById('refresh-now-btn').addEventListener('click', fetchMinerState);
    fetchMinerState();
    setInterval(fetchMinerState, 3000);
  </script>
</body>
</html>\`);
});

app.all('/miner-proxy/:deviceId/:minerIp', requireAuth, (req, res) => {
  res.redirect('/miner-proxy/' + encodeURIComponent(req.params.deviceId) + '/' + encodeURIComponent(req.params.minerIp) + '/');
});

function renderProxyNoticeHtml(title, detail, hint, code) {
  const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">' +
    '<link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />' +
    '<link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;600;700&display=swap" rel="stylesheet" />' +
    '<style>' +
    'body{font-family:\\'Vazirmatn\\',\\'Vazir\\',Tahoma,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:28px}' +
    '.box{max-width:620px;margin:24px auto;background:#fff;border:1px solid #cbd5e1;border-top:4px solid #dc2626;border-radius:12px;padding:20px;line-height:1.9}' +
    'code{font-family:monospace;background:#f1f5f9;padding:2px 6px;border-radius:4px;direction:ltr;display:inline-block}' +
    '.codebadge{display:inline-block;background:#fee2e2;color:#991b1b;font-weight:bold;padding:2px 8px;border-radius:6px;font-size:12px;margin-bottom:8px;direction:ltr}' +
    'h3{margin:4px 0 8px;font-size:16px}p{margin:6px 0;font-size:13px;color:#334155}</style></head><body><div class="box">' +
    '<div class="codebadge">HTTP ' + esc(code) + '</div>' +
    '<h3>' + esc(title) + '</h3>' +
    '<p>' + esc(detail) + '</p>' +
    (hint ? '<p style="background:#f0f9ff;border:1px solid #bae6fd;padding:10px;border-radius:8px;color:#0c4a6e;">' + esc(hint) + '</p>' : '') +
    '</div></body></html>';
}

function stripSessionCookies(rawCookie) {
  if (!rawCookie) return '';
  return String(rawCookie)
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !p.toLowerCase().startsWith('silentsho_sid='))
    .join('; ');
}

function rewriteProxyLocation(loc, minerIp, proxyBase) {
  let fixedLoc = String(loc || '');
  const httpPrefix = 'http://' + minerIp;
  if (fixedLoc.startsWith(httpPrefix + ':80/')) {
    fixedLoc = proxyBase + fixedLoc.slice((httpPrefix + ':80').length);
  } else if (fixedLoc.startsWith(httpPrefix + '/')) {
    fixedLoc = proxyBase + fixedLoc.slice(httpPrefix.length);
  } else if (fixedLoc === httpPrefix || fixedLoc === httpPrefix + ':80') {
    fixedLoc = proxyBase + '/';
  } else if (fixedLoc.startsWith('/')) {
    fixedLoc = proxyBase + fixedLoc;
  } else if (!/^https?:\\/\\//i.test(fixedLoc)) {
    fixedLoc = proxyBase + '/' + fixedLoc.replace(/^\\/+/, '');
  }
  return fixedLoc;
}

function rewriteProxyCookie(setCookie, proxyBase) {
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr.filter(Boolean).map((sc) => String(sc)
    .replace(/Path=[^;]*/gi, 'Path=' + proxyBase + '/')
    .replace(/;\\s*Domain=[^;]*/gi, '')
    .replace(/;\\s*Secure/gi, ''));
}

function rewriteProxyHtml(html, proxyBase) {
  const shimScript =
    '<base href="' + proxyBase + '/">' +
    '<script>(function(){var P=' + JSON.stringify(proxyBase) + ';' +
    'function fx(u){if(typeof u==="string"&&u.startsWith("/")&&!u.startsWith("//")&&!u.startsWith(P))return P+u;return u;}' +
    'if(window.fetch){var _f=window.fetch;window.fetch=function(u,o){return _f(fx(u),o);};}' +
    'var _xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);a[1]=fx(u);return _xo.apply(this,a);};' +
    '})();</script>';
  let out = String(html || '')
    .replace(/(href|src|action)=(["'])\\/(?!\\/)/gi, '$1=$2' + proxyBase + '/')
    .replace(/(<meta[^>]+http-equiv=["']refresh["'][^>]+url=)(["']?)\\/(?!\\/)/gi, '$1$2' + proxyBase + '/')
    .replace(/url\\((["']?)\\/(?!\\/)/gi, 'url($1' + proxyBase + '/');
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, (m) => m + shimScript);
  } else {
    out = shimScript + out;
  }
  return out;
}

function rewriteProxyCss(css, proxyBase) {
  return String(css || '').replace(/url\\((["']?)\\/(?!\\/)/gi, 'url($1' + proxyBase + '/');
}

function rewriteProxyJs(js, proxyBase) {
  return String(js || '').replace(/(["'])(\\/(?:cgi-bin|api|static|css|js|images|img)\\/)/g, '$1' + proxyBase + '$2');
}

function sendTunnelHttpOnce(devId, minerIp, method, forwardPath, reqHeaders, bodyBuf, authHeader, abortObj) {
  return new Promise(async (resolve, reject) => {
    let release = null;
    let sock = null;
    let settled = false;
    function finishErr(err) {
      if (settled) return;
      settled = true;
      if (sock && !sock.destroyed) sock.destroy();
      if (release) { release(); release = null; }
      reject(err);
    }
    try {
      release = await acquireTunnelSlot(devId, abortObj);
      if (abortObj.aborted) return finishErr(new Error('CLIENT_ABORTED'));
      const opened = await openTunnelStream(devId, minerIp);
      sock = opened.socket;
      if (abortObj.aborted) return finishErr(new Error('CLIENT_ABORTED'));

      sock.setTimeout(TUNNEL_IDLE_MS, () => {
        if (!settled) finishErr(new Error('TUNNEL_IDLE_TIMEOUT'));
      });
      abortObj.killSocket = () => {
        if (sock && !sock.destroyed) sock.destroy();
      };

      const hdrLines = [
        method + ' ' + forwardPath + ' HTTP/1.1',
        'Host: ' + minerIp,
        'Connection: close',
        'Accept-Encoding: identity'
      ];
      if (reqHeaders.accept) hdrLines.push('Accept: ' + String(reqHeaders.accept).replace(/[\\r\\n]/g, ''));
      if (reqHeaders.ct) hdrLines.push('Content-Type: ' + String(reqHeaders.ct).replace(/[\\r\\n]/g, ''));
      if (reqHeaders.cookie) hdrLines.push('Cookie: ' + String(reqHeaders.cookie).replace(/[\\r\\n]/g, ''));
      if (reqHeaders.referer) hdrLines.push('Referer: http://' + minerIp + '/');
      if (reqHeaders.origin) hdrLines.push('Origin: http://' + minerIp);
      if (reqHeaders.xrw) hdrLines.push('X-Requested-With: ' + String(reqHeaders.xrw).replace(/[\\r\\n]/g, ''));
      if (authHeader) hdrLines.push('Authorization: ' + authHeader);
      if (bodyBuf && bodyBuf.length > 0) hdrLines.push('Content-Length: ' + bodyBuf.length);

      sock.write(hdrLines.join('\\r\\n') + '\\r\\n\\r\\n');
      if (bodyBuf && bodyBuf.length > 0) sock.write(bodyBuf);

      let headAcc = opened.leftover && opened.leftover.length ? Buffer.from(opened.leftover) : Buffer.alloc(0);
      let headersParsed = false;

      function tryParseHeaders() {
        const sep = headAcc.indexOf('\\r\\n\\r\\n');
        let sepLen = 4;
        let idx = sep;
        if (idx < 0) {
          idx = headAcc.indexOf('\\n\\n');
          sepLen = 2;
        }
        if (idx < 0) {
          if (headAcc.length > TUNNEL_MAX_RESP_HEADERS) {
            finishErr(new Error('HEADER_TOO_LARGE'));
          }
          return false;
        }
        headersParsed = true;
        sock.removeListener('data', onHeadData);
        const rawHead = headAcc.slice(0, idx).toString('latin1');
        const initialBody = headAcc.slice(idx + sepLen);
        headAcc = Buffer.alloc(0);

        const lines = rawHead.split(/\\r?\\n/);
        const statusMatch = (lines[0] || '').match(/^HTTP\\/\\d\\.\\d\\s+(\\d{3})/i);
        const statusCode = statusMatch ? Math.max(100, Math.min(599, Number(statusMatch[1]))) : 200;
        const headers = {};
        for (let i = 1; i < lines.length; i++) {
          const ci = lines[i].indexOf(':');
          if (ci <= 0) continue;
          const k = lines[i].slice(0, ci).trim().toLowerCase();
          const v = lines[i].slice(ci + 1).trim();
          if (k === 'set-cookie') {
            if (!headers[k]) headers[k] = [];
            headers[k].push(v);
          } else {
            headers[k] = v;
          }
        }
        settled = true;
        const rel = release;
        release = null;
        resolve({ statusCode, headers, initialBody, socket: sock, release: rel });
        return true;
      }

      function onHeadData(chunk) {
        if (headersParsed) return;
        headAcc = Buffer.concat([headAcc, chunk]);
        tryParseHeaders();
      }

      sock.on('error', (err) => {
        if (!headersParsed) finishErr(err);
      });
      sock.on('close', () => {
        if (!headersParsed) finishErr(new Error('UPSTREAM_CLOSED_EARLY'));
      });

      if (!tryParseHeaders()) {
        sock.on('data', onHeadData);
      }
    } catch (err) {
      finishErr(err);
    }
  });
}

async function proxyHttpViaTunnel(devId, minerIp, req, res, forwardPath, proxyBase, credsPair) {
  const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const fwdCookie = stripSessionCookies(req.headers['cookie'] || '');
  const reqHeaders = {
    accept: req.headers['accept'] || '',
    ct: req.headers['content-type'] || '',
    cookie: fwdCookie,
    referer: req.headers['referer'] || '',
    origin: req.headers['origin'] || '',
    xrw: req.headers['x-requested-with'] || ''
  };
  const abortObj = { aborted: false, cancelQueue: null, killSocket: null };
  res.on('close', () => {
    if (!res.writableEnded) {
      abortObj.aborted = true;
      if (abortObj.cancelQueue) abortObj.cancelQueue();
      if (abortObj.killSocket) abortObj.killSocket();
    }
  });

  const basicAuth = (credsPair && credsPair.user)
    ? ('Basic ' + Buffer.from(credsPair.user + ':' + (credsPair.pass || ''), 'utf8').toString('base64'))
    : '';

  let upstream;
  try {
    upstream = await sendTunnelHttpOnce(devId, minerIp, req.method, forwardPath, reqHeaders, bodyBuf, basicAuth, abortObj);
    // اگر ماینر Digest Auth درخواست کرد، VPS خودش هدر Digest را محاسبه کرده و روی استریم جدید تکرار می‌کند
    if (upstream.statusCode === 401 && credsPair && credsPair.user) {
      const wwwAuth = String(upstream.headers['www-authenticate'] || '');
      const ch = parseDigestChallenge(wwwAuth);
      if (ch) {
        try { upstream.socket.destroy(); } catch (e) {}
        if (upstream.release) upstream.release();
        const digestHdr = buildDigestHeaderServer(ch, credsPair.user, credsPair.pass || '', req.method, forwardPath);
        upstream = await sendTunnelHttpOnce(devId, minerIp, req.method, forwardPath, reqHeaders, bodyBuf, digestHdr, abortObj);
      }
    }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.log('[tunnel proxy err]', devId, minerIp, req.method, forwardPath, msg);
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(renderProxyNoticeHtml(
        'خطا در تونل مستقیم با ماینر',
        'اتصال مستقیم TCP به ماینر ' + minerIp + ' روی مسیر ' + forwardPath + ' انجام نشد (' + msg + ').',
        'مطمئن شوید ۱) ESP32 به نسخه v9.5 آپدیت شده، ۲) پورت TCP 1884 در فایروال سرور باز است و ۳) صفحه وب ماینر روی پورت 80 فعال است.',
        502
      ));
    }
    return;
  }

  let released = false;
  function releaseOnce() {
    if (released) return;
    released = true;
    if (upstream.release) upstream.release();
  }

  const sock = upstream.socket;
  const statusCode = upstream.statusCode;
  const hdrs = upstream.headers;
  const ct = String(hdrs['content-type'] || 'application/octet-stream').replace(/[\\r\\n]/g, '').trim() || 'application/octet-stream';
  const ctLow = ct.toLowerCase();
  const ce = String(hdrs['content-encoding'] || '').trim().toLowerCase();
  const te = String(hdrs['transfer-encoding'] || '').trim().toLowerCase();
  const isChunked = te.includes('chunked');
  const loc = hdrs['location'] ? String(hdrs['location']).replace(/[\\r\\n]/g, '').trim() : '';
  const isRedirect = statusCode >= 300 && statusCode < 400 && loc;
  const isNoContent = statusCode === 204 || statusCode === 304 || req.method === 'HEAD';

  if (statusCode === 401 && !isRedirect) {
    try { sock.destroy(); } catch (e) {}
    releaseOnce();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(renderProxyNoticeHtml(
      'احراز هویت صفحه وب ماینر پذیرفته نشد (401)',
      'ماینر ' + minerIp + ' با کد 401 پاسخ داد (نام کاربری یا رمز اشتباه است).',
      'در نوار بالای صفحه نام کاربری و رمز وب ماینر (مثلاً root/root یا admin/admin) را وارد کرده و «بارگذاری صفحه کانفیگ ماینر» را بزنید.',
      401
    ));
    return;
  }

  res.removeHeader('X-Frame-Options');
  res.removeHeader('Content-Security-Policy');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', ct);
  if (loc) res.setHeader('Location', rewriteProxyLocation(loc, minerIp, proxyBase));
  if (hdrs['set-cookie']) {
    const fixedCookies = rewriteProxyCookie(hdrs['set-cookie'], proxyBase);
    if (fixedCookies.length) res.setHeader('Set-Cookie', fixedCookies);
  }

  if (isNoContent) {
    try { sock.destroy(); } catch (e) {}
    releaseOnce();
    return res.status(statusCode).end();
  }

  const shouldRewrite = !ce && !isRedirect && (
    ctLow.includes('text/html') ||
    ctLow.includes('text/css') ||
    ctLow.includes('javascript')
  );

  if (shouldRewrite) {
    const parts = [];
    let totalBytes = 0;
    let overflowed = false;
    function finishRewrite() {
      releaseOnce();
      if (res.headersSent) return;
      let rawBuf = Buffer.concat(parts);
      if (isChunked) rawBuf = decodeChunkedBody(rawBuf);
      let txt = rawBuf.toString('utf8');
      if (ctLow.includes('text/html')) txt = rewriteProxyHtml(txt, proxyBase);
      else if (ctLow.includes('text/css')) txt = rewriteProxyCss(txt, proxyBase);
      else if (ctLow.includes('javascript')) txt = rewriteProxyJs(txt, proxyBase);
      res.status(statusCode).send(txt);
    }
    function pushPart(c) {
      if (!c || !c.length || overflowed) return;
      totalBytes += c.length;
      if (totalBytes > TUNNEL_MAX_REWRITE_BYTES) {
        overflowed = true;
        try { sock.destroy(); } catch (e) {}
        releaseOnce();
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.status(200).send(renderProxyNoticeHtml('فایل وب بسیار حجیم است', 'اندازه فایل از سقف 2MB بازنویسی عبور کرد.', '', 413));
        }
        return;
      }
      parts.push(c);
    }
    if (upstream.initialBody && upstream.initialBody.length) pushPart(upstream.initialBody);
    sock.on('data', pushPart);
    sock.on('end', finishRewrite);
    sock.on('close', finishRewrite);
    sock.on('error', finishRewrite);
    return;
  }

  // استریم مستقیم باینری بدون بافر (تصاویر، فونت‌ها، gzip و فایل‌های بزرگ)
  if (ce) res.setHeader('Content-Encoding', ce);
  res.status(statusCode);
  let ended = false;
  function endStream() {
    if (ended) return;
    ended = true;
    releaseOnce();
    if (!res.writableEnded) res.end();
  }
  if (isChunked) {
    const dec = createChunkedStreamDecoder(
      (chunk) => { if (!res.writableEnded) res.write(chunk); },
      endStream
    );
    if (upstream.initialBody && upstream.initialBody.length) dec.push(upstream.initialBody);
    sock.on('data', (c) => dec.push(c));
    sock.on('end', () => dec.end());
    sock.on('close', () => dec.end());
    sock.on('error', () => dec.end());
  } else {
    if (upstream.initialBody && upstream.initialBody.length && !res.writableEnded) {
      res.write(upstream.initialBody);
    }
    sock.on('data', (c) => { if (!res.writableEnded) res.write(c); });
    sock.on('end', endStream);
    sock.on('close', endStream);
    sock.on('error', endStream);
  }
}

app.all('/miner-proxy/:deviceId/:minerIp/*', requireAuth, (req, res) => {
  const devId = String(req.params.deviceId || '').trim();
  const minerIp = String(req.params.minerIp || '').trim();
  if (!canAccessDevice(req.user, devId)) return res.status(403).send('Forbidden');
  if (!isValidLanMinerIp(minerIp)) return res.status(400).send('Invalid LAN Miner IP');

  const proxyBase = '/miner-proxy/' + encodeURIComponent(devId) + '/' + encodeURIComponent(minerIp);
  const subPath = '/' + (req.params[0] || '');
  const qIdx = req.originalUrl.indexOf('?');
  const forwardPath = subPath + (qIdx >= 0 ? req.originalUrl.slice(qIdx) : '');

  const authMap = minerAuthBySid.get(req.sessionId);
  const credsPair = authMap ? authMap.get(devId + '|' + minerIp) : null;

  // اولویت اول: تونل معکوس باینری TCP (پورت 1884 — بدون MQTT و بدون Base64)
  if (isTunnelConnected(devId)) {
    return proxyHttpViaTunnel(devId, minerIp, req, res, forwardPath, proxyBase, credsPair);
  }

  // مسیر پشتیبان (برای ESP32 نسخه v9.4 و پایین‌تر): پروکسی MQTT
  const reqId = crypto.randomBytes(8).toString('hex');
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('base64') : '';
  const fwdCookie = stripSessionCookies(req.headers['cookie'] || '');

  const timer = setTimeout(() => {
    if (pendingProxyReqs.has(reqId)) {
      pendingProxyReqs.delete(reqId);
      console.log('[proxy timeout]', devId, minerIp, req.method, forwardPath);
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).send(renderProxyNoticeHtml(
          'تونل مستقیم فعال نیست و زمان انتظار پشتیبان تمام شد',
          'سرور به تونل مستقیم TCP روی پورت 1884 برای باکس ' + devId + ' دسترسی ندارد و از مسیر پشتیبان MQTT نیز طی ۲۶ ثانیه پاسخی نیامد.',
          '۱) فریمور ESP32 را به نسخه v9.5 آپدیت کنید. ۲) مطمئن شوید پورت TCP 1884 روی فایروال سرور (و پنل دیتاسنتر) باز است. ۳) در کنسول سرور با pm2 logs silentsho-server خطاهای [tunnel] را بررسی کنید.',
          504
        ));
      }
    }
  }, 26000);

  pendingProxyReqs.set(reqId, { devId, minerIp, res, timer, proxyBase, path: forwardPath, method: req.method });

  client.publish('silentsho/' + devId + '/cmd/proxy', JSON.stringify({
    reqId,
    ip: minerIp,
    method: req.method,
    path: forwardPath,
    ct: req.headers['content-type'] || '',
    cookie: fwdCookie,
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
  const rawCt = String(req.headers['x-proxy-ct'] || 'text/html; charset=utf-8').replace(/[\\r\\n]/g, '').trim();
  const ct = rawCt || 'text/html; charset=utf-8';
  const loc = String(req.headers['x-proxy-loc'] || '').replace(/[\\r\\n]/g, '').trim();
  const setCookie = String(req.headers['x-proxy-cookie'] || '').replace(/[\\r\\n]/g, '').trim();
  let payload = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');

  if (statusCode >= 400 || payload.length === 0) {
    console.log('[proxy res]', devId, pending.minerIp, pending.method, pending.path, 'HTTP', statusCode, 'bytes=' + payload.length, 'ct=' + ct);
  }

  const isRedirect = statusCode >= 300 && statusCode < 400 && loc;
  const isNoContent = statusCode === 204 || statusCode === 304;
  if (!isRedirect && !isNoContent) {
    if (statusCode === 401) {
      pending.res.setHeader('Content-Type', 'text/html; charset=utf-8');
      pending.res.setHeader('Cache-Control', 'no-store');
      pending.res.status(200).send(renderProxyNoticeHtml(
        'احراز هویت صفحه وب ماینر پذیرفته نشد (نام کاربری یا رمز اشتباه است)',
        'ماینر ' + pending.minerIp + ' با کد 401 پاسخ داد.',
        'در نوار بالای همین صفحه نام کاربری و رمز وب ماینر (مثلاً root/root یا admin/admin) را وارد کنید و دکمه «بارگذاری صفحه کانفیگ ماینر» را بزنید.',
        401
      ));
      return res.json({ ok: true });
    }
    if (statusCode === 413) {
      pending.res.setHeader('Content-Type', 'text/html; charset=utf-8');
      pending.res.setHeader('Cache-Control', 'no-store');
      pending.res.status(200).send(renderProxyNoticeHtml(
        'حجم فایل صفحه وب ماینر از ظرفیت پروکسی MQTT بیشتر است',
        'پاسخ دریافتی برای مسیر پشتیبان MQTT بزرگ‌تر از سقف 180KB بود.',
        'برای بارگذاری بدون محدودیت حجم، ESP32 را به نسخه v9.5 آپدیت کنید تا تونل مستقیم TCP روی پورت 1884 فعال شود.',
        413
      ));
      return res.json({ ok: true });
    }
    if (statusCode >= 500 || (ct.toLowerCase().includes('text/html') && payload.length === 0)) {
      const errTxt = payload.length > 0 ? payload.toString('utf8').slice(0, 320) : 'پاسخ خالی از ماینر دریافت شد.';
      pending.res.setHeader('Content-Type', 'text/html; charset=utf-8');
      pending.res.setHeader('Cache-Control', 'no-store');
      pending.res.status(200).send(renderProxyNoticeHtml(
        'خطا در دریافت صفحه وب ماینر از شبکه محلی',
        'مسیر: ' + pending.path + ' — پیام باکس: ' + errTxt,
        'مطمئن شوید صفحه وب ماینر روی پورت ۸۰ (HTTP) فعال است، فریمور ESP32 به نسخه v9.5 آپدیت شده و پورت 1884 باز است.',
        statusCode
      ));
      return res.json({ ok: true });
    }
  }

  pending.res.removeHeader('X-Frame-Options');
  pending.res.removeHeader('Content-Security-Policy');
  pending.res.removeHeader('Content-Encoding');

  if (loc) pending.res.setHeader('Location', rewriteProxyLocation(loc, pending.minerIp, pending.proxyBase));
  if (setCookie) {
    const fixedCookies = rewriteProxyCookie(setCookie, pending.proxyBase);
    if (fixedCookies.length) pending.res.setHeader('Set-Cookie', fixedCookies[0]);
  }
  pending.res.setHeader('Content-Type', ct);
  pending.res.setHeader('Cache-Control', 'no-store');

  if (isNoContent) {
    pending.res.status(statusCode).end();
    return res.json({ ok: true });
  }

  if (ct.toLowerCase().includes('text/html')) {
    pending.res.status(statusCode).send(rewriteProxyHtml(payload.toString('utf8'), pending.proxyBase));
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
  const { deviceId, label } = req.body || {};
  const devId = normalizeDevId(deviceId);
  if (!devId) return res.status(400).json({ error: 'شناسه باکس نامعتبر است (حروف انگلیسی، عدد، خط تیره/نقطه)' });
  if (!devices[devId]) {
    devices[devId] = { deviceId: devId, status: 'offline', label: String(label || '').trim().slice(0, 60) };
    pushEvent(devId, 'info', 'شناسه باکس توسط مدیر کل ثبت شد');
  } else if (typeof label === 'string') {
    devices[devId].label = label.trim().slice(0, 60);
  }
  ensureBoxUserAccount(devId);
  scheduleSaveState();
  res.json({ ok: true, deviceId: devId });
});

app.post('/api/admin/devices/label', requireAdmin, (req, res) => {
  const { deviceId, label } = req.body || {};
  const devId = normalizeDevId(deviceId);
  if (!devId || !devices[devId]) return res.status(404).json({ error: 'باکس پیدا نشد' });
  devices[devId].label = String(label || '').trim().slice(0, 60);
  scheduleSaveState();
  res.json({ ok: true, deviceId: devId, label: devices[devId].label });
});

app.delete('/api/admin/devices/:deviceId', requireAdmin, (req, res) => {
  const devId = normalizeDevId(req.params.deviceId);
  if (!devId) return res.status(400).json({ error: 'شناسه باکس نامعتبر است' });
  const existed = Boolean(devices[devId] || locationsByDevice[devId] || tunnelCtlByDevice.has(devId));
  if (!existed) return res.status(404).json({ error: 'باکس پیدا نشد' });
  const ctl = tunnelCtlByDevice.get(devId);
  if (ctl && ctl.socket && !ctl.socket.destroyed) {
    try { ctl.socket.destroy(); } catch (e) {}
  }
  tunnelCtlByDevice.delete(devId);
  delete devices[devId];
  delete minersByDevice[devId];
  delete minerMetaByDevice[devId];
  delete schedulesByDevice[devId];
  delete historyByDevice[devId];
  delete eventsByDevice[devId];
  delete connHistoryByDevice[devId];
  delete locationsByDevice[devId];
  delete locationHistoryByDevice[devId];
  delete otaStatusByDevice[devId];
  delete boxConfigLockUntil[devId];
  for (const usr of Object.values(users)) {
    if (usr && usr.role === 'user' && Array.isArray(usr.assignedDevices)) {
      usr.assignedDevices = usr.assignedDevices.filter(x => x !== devId);
    }
  }
  if (req.query.deleteUser === '1' && users[devId] && users[devId].role === 'user' && (users[devId].assignedDevices || []).length === 0) {
    delete users[devId];
  }
  scheduleSaveState();
  res.json({ ok: true });
});

app.post('/api/admin/users/:username/reset-pass', requireAdmin, (req, res) => {
  const matchedKey = findUserKey(req.params.username);
  if (!matchedKey || !users[matchedKey]) return res.status(404).json({ error: 'کاربر پیدا نشد' });
  users[matchedKey].passwordHash = hashPassword(DEFAULT_BOX_USER_PASS);
  users[matchedKey].isDefaultPassword = true;
  scheduleSaveState();
  res.json({ ok: true, username: matchedKey, defaultPassword: DEFAULT_BOX_USER_PASS });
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

// ================= آرشیو دائمی نسخه‌های فریمور ESP32 و تاریخچه سازگاری (فقط مدیر کل) =================
app.get('/api/admin/firmware-archive', requireAdmin, (req, res) => {
  res.json({ ok: true, items: fwArchive, fwHistoryByDevice });
});

app.post('/api/admin/firmware-archive', requireAdmin, (req, res) => {
  const { version, notes, fileName, content, protoVer, compatNote } = req.body || {};
  const cleanVer = String(version || '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24);
  const srcText = String(content || '');
  if (!cleanVer || srcText.length < 20) {
    return res.status(400).json({ error: 'شماره نسخه و محتوای کد فریمور الزامی است' });
  }
  const safeOrig = String(fileName || ('silentsho_v' + cleanVer + '.ino')).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  const id = 'fw_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
  const storedName = id + '_' + safeOrig;
  const fullPath = path.resolve(FW_ARCHIVE_DIR, storedName);
  if (!fullPath.startsWith(path.resolve(FW_ARCHIVE_DIR) + path.sep)) {
    return res.status(400).json({ error: 'نام فایل نامعتبر است' });
  }
  fs.writeFileSync(fullPath, srcText, 'utf8');
  const item = {
    id,
    version: cleanVer,
    protoVer: Number(protoVer || 1),
    fileName: safeOrig,
    storedName,
    sizeBytes: Buffer.byteLength(srcText, 'utf8'),
    sha256: crypto.createHash('sha256').update(srcText, 'utf8').digest('hex').slice(0, 16),
    notes: String(notes || '').slice(0, 300),
    compatNote: String(compatNote || 'MQTT:1883 · Tunnel:1884 · Web:3000').slice(0, 160),
    createdAt: Date.now()
  };
  fwArchive.unshift(item);
  if (fwArchive.length > 60) fwArchive.length = 60;
  scheduleSaveState();
  res.json({ ok: true, item });
});

app.get('/api/admin/firmware-archive/:id/download', requireAdmin, (req, res) => {
  const targetId = String(req.params.id || '').trim();
  if (!/^fw_\\d+_[a-f0-9]+$/.test(targetId)) {
    return res.status(400).send('Invalid archive ID');
  }
  const item = fwArchive.find(x => x && x.id === targetId);
  if (!item || !item.storedName) return res.status(404).send('Archive entry not found');
  const fullPath = path.resolve(FW_ARCHIVE_DIR, path.basename(item.storedName));
  if (!fullPath.startsWith(path.resolve(FW_ARCHIVE_DIR) + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).send('Archive file missing');
  }
  res.setHeader('Content-Disposition', 'attachment; filename="' + String(item.fileName || 'firmware.ino').replace(/[^a-zA-Z0-9._-]/g, '_') + '"');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.sendFile(fullPath);
});

app.delete('/api/admin/firmware-archive/:id', requireAdmin, (req, res) => {
  const targetId = String(req.params.id || '').trim();
  const idx = fwArchive.findIndex(x => x && x.id === targetId);
  if (idx < 0) return res.status(404).json({ error: 'نسخه پیدا نشد' });
  const [removed] = fwArchive.splice(idx, 1);
  if (removed && removed.storedName) {
    const fullPath = path.resolve(FW_ARCHIVE_DIR, path.basename(removed.storedName));
    if (fullPath.startsWith(path.resolve(FW_ARCHIVE_DIR) + path.sep) && fs.existsSync(fullPath)) {
      try { fs.unlinkSync(fullPath); } catch (e) {}
    }
  }
  scheduleSaveState();
  res.json({ ok: true });
});

// ================= PWA: آیکون‌های PNG واقعی + مانیفست + Service Worker + اپ موبایل مشتری (/app) =================
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32Buf(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Buf(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

const pwaIconCache = {};
function buildBrandPng(size, maskable) {
  const key = size + '_' + (maskable ? 'm' : 'a');
  if (pwaIconCache[key]) return pwaIconCache[key];
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const cx = size / 2;
  const cy = size / 2;
  const pad = maskable ? size * 0.16 : size * 0.08;
  const outerR = size * 0.5 - pad;
  const ringThick = size * (maskable ? 0.07 : 0.085);
  const cornerR = maskable ? 0 : size * 0.2;

  for (let y = 0; y < size; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowOff + 1 + x * 4;
      // Background rounded rect (navy slate #0f172a -> #0c4a6e subtle gradient)
      let inside = true;
      if (cornerR > 0) {
        const dx = Math.max(cornerR - x, 0, x - (size - 1 - cornerR));
        const dy = Math.max(cornerR - y, 0, y - (size - 1 - cornerR));
        if (dx * dx + dy * dy > cornerR * cornerR) inside = false;
      }
      if (!inside) {
        raw[px] = 0; raw[px + 1] = 0; raw[px + 2] = 0; raw[px + 3] = 0;
        continue;
      }
      const g = (x + y) / (size * 2);
      let r = Math.round(15 + g * 8);
      let gr = Math.round(23 + g * 48);
      let b = Math.round(42 + g * 68);

      // Power-symbol ring (sky blue #38bdf8) with top gap
      const dx = x - cx;
      const dy = y - cy + size * 0.02;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx); // -PI..PI, top = -PI/2
      const inGap = Math.abs(angle + Math.PI / 2) < 0.48;
      if (!inGap && dist >= outerR * 0.58 - ringThick * 0.5 && dist <= outerR * 0.58 + ringThick * 0.5) {
        r = 56; gr = 189; b = 248;
      }
      // Center vertical power bar (white #f8fafc)
      const barW = size * (maskable ? 0.075 : 0.09);
      const barTop = cy - outerR * 0.72;
      const barBot = cy - outerR * 0.06;
      if (Math.abs(dx) <= barW * 0.5 && y >= barTop && y <= barBot) {
        r = 248; gr = 250; b = 252;
      }
      // Accent emerald dot at bottom-right inside safe zone
      const dotX = cx + outerR * 0.46;
      const dotY = cy + outerR * 0.46;
      if (Math.hypot(x - dotX, y - dotY) <= size * 0.055) {
        r = 52; gr = 211; b = 153;
      }
      raw[px] = r; raw[px + 1] = gr; raw[px + 2] = b; raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  pwaIconCache[key] = png;
  return png;
}

app.get('/pwa-192.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(buildBrandPng(192, false));
});
app.get('/pwa-512.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(buildBrandPng(512, false));
});
app.get('/pwa-maskable-512.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(buildBrandPng(512, true));
});
app.get('/apple-touch-icon.png', (req, res) => {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(buildBrandPng(180, true));
});

app.get('/manifest.webmanifest', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(JSON.stringify({
    id: '/app',
    name: 'سایلنت شو — کنترل هوشمند باکس',
    short_name: 'سایلنت شو',
    description: 'اپلیکیشن مانیتورینگ و کنترل باکس سایلنت شو و ماینرها (اندروید و آیفون)',
    lang: 'fa',
    dir: 'rtl',
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    theme_color: '#0f172a',
    background_color: '#0f172a',
    icons: [
      { src: '/pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  }));
});

app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send([
    "const CACHE='silentsho-pwa-v913';",
    "const SHELL=['/pwa-192.png','/pwa-512.png','/apple-touch-icon.png','/manifest.webmanifest'];",
    "self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL).catch(()=>{})).then(()=>self.skipWaiting()));});",
    "self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});",
    "self.addEventListener('fetch',e=>{",
    "  const u=new URL(e.request.url);",
    "  if(e.request.method!=='GET'||u.pathname.startsWith('/api/')||u.pathname.startsWith('/fw/')||u.pathname.startsWith('/miner-proxy/'))return;",
    "  e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));",
    "});"
  ].join('\\n'));
});

app.get('/app', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const appPath = path.join(__dirname, 'public', 'app.html');
  if (fs.existsSync(appPath)) return res.sendFile(appPath);
  res.redirect('/');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('SilentSho Pro v9.13 Multi-User Dashboard + Mobile PWA (/app) listening on port', PORT);
});`;
}

export function buildDashboardHtml(): string {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#0f172a" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="سایلنت شو" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="icon" type="image/png" href="/pwa-192.png" />
  <title>پنل مرکزی و کاربری SilentSho Pro</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; }
    body { font-family: 'Vazirmatn', 'Vazir', Tahoma, system-ui, -apple-system, sans-serif; background:#f1f5f9; color:#0f172a; margin:0; padding:14px; line-height:1.6; }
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
    .stat-v { font-size:15px; font-weight:800; color:#0f172a; font-family:'JetBrains Mono',monospace,'Vazirmatn','Vazir',Tahoma; }
    .stat-sub { font-size:11px; color:#64748b; margin-top:2px; }
    .actions { display:flex; flex-wrap:wrap; gap:8px; margin:12px 0; }
    .btn { border:1px solid #cbd5e1; background:#fff; color:#0f172a; padding:7px 12px; border-radius:8px; font-weight:bold; font-size:12px; cursor:pointer; font-family:inherit; text-decoration:none; display:inline-block; }
    .btn:hover { background:#f8fafc; }
    .btn:disabled { opacity:0.7; background:#cbd5e1; color:#334155; border-color:#94a3b8; cursor:not-allowed; }
    .on { background:#15803d; color:#fff; border-color:#15803d; }
    .off { background:#dc2626; color:#fff; border-color:#dc2626; }
    .sec { background:#0369a1; color:#fff; border-color:#0369a1; }
    .darkbtn { background:#1e293b; color:#fff; border-color:#1e293b; }
    .warnbtn { background:#b45309; color:#fff; border-color:#92400e; }
    .warnbtn-idle { background:#fef3c7; color:#78350f; border-color:#d97706; }
    .subtabs { display:flex; flex-wrap:wrap; gap:6px; margin:10px 0 12px; padding:6px; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:10px; }
    .subtab-btn { padding:7px 13px; border-radius:8px; border:1px solid transparent; background:transparent; color:#334155; font-weight:700; font-size:12px; cursor:pointer; font-family:inherit; }
    .subtab-btn:hover { background:#e2e8f0; color:#0f172a; }
    .subtab-btn.active { background:#0f172a; color:#fff; border-color:#0f172a; }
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
    .fleet-switcher { background:#fff; border:1px solid #cbd5e1; border-radius:14px; padding:12px 14px; margin-bottom:14px; }
    .fleet-switcher-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px; }
    .fleet-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:8px; }
    .fleet-chip { text-align:right; border:1px solid #cbd5e1; background:#f8fafc; border-radius:10px; padding:9px 11px; cursor:pointer; font-family:inherit; transition:all .15s; color:#0f172a; }
    .fleet-chip:hover { border-color:#0284c7; background:#f0f9ff; }
    .fleet-chip.active { border:2px solid #0f172a; background:#eef2ff; box-shadow:0 2px 8px rgba(15,23,42,0.08); }
    .fleet-chip.offline { opacity:0.86; border-style:dashed; }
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
        <a class="btn okbtn" href="/app" style="text-decoration:none;display:inline-flex;align-items:center;gap:4px;">📱 اپ موبایل مشتری</a>
        <button class="btn sec" type="button" id="guide-toggle-btn">📖 راهنمای کاربری</button>
        <button class="btn" type="button" id="logout-btn">خروج</button>
      </div>
    </div>

    <div id="user-guide-box" class="card" style="display:none;border:2px solid #0284c7;background:#f8fafc;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #cbd5e1;padding-bottom:10px;margin-bottom:12px;">
        <h2 style="margin:0;font-size:16px;color:#0f172a;">آموزش تعاملی و بخش‌بندی‌شده کار با پنل</h2>
        <button class="btn" type="button" id="guide-close-btn">بستن راهنما</button>
      </div>
      <div class="tabs" id="guide-tabs" style="margin-bottom:12px;">
        <button class="tab-btn active" type="button" data-gtab="g-start">شروع و حساب</button>
        <button class="tab-btn" type="button" data-gtab="g-safety">کنتاکتور، دما و ولتاژ</button>
        <button class="tab-btn" type="button" data-gtab="g-sched">زمان‌بند و تقویم</button>
        <button class="tab-btn" type="button" data-gtab="g-miners">داشبورد ماینرها و استخر</button>
        <button class="tab-btn" type="button" data-gtab="g-phase">فازبندی، کالیبره و عیب‌یابی</button>
      </div>
      <div style="font-size:12.5px;line-height:1.85;color:#1e293b;">
        <div class="guide-pane" id="g-start">
          <div class="subcard" style="margin:0;background:#fff;">
            <b style="color:#0f172a;">۱. حساب کاربری و تغییر رمز</b>
            <div>در بخش «تنظیمات حساب من» بالای صفحه می‌توانید رمز فعلی خود را بزنید و یک رمز شخصی جدید (حداقل ۴ کاراکتر) تعریف کنید تا فقط خودتان به باکس دسترسی داشته باشید.</div>
          </div>
          <div class="subcard" style="background:#fff;margin-bottom:0;">
            <b style="color:#0369a1;">۲. وضعیت آنلاین / آفلاین و لاگ اتصال</b>
            <div>نشانگر بالای هر باکس، آخرین زمان دریافت تله‌متری را نشان می‌دهد. اگر ارتباط بیش از ۱۸ ثانیه قطع شود، کارت هشدار آفلاین نمایش داده می‌شود و تاریخچه دقیق قطع و وصل‌ها در پایین کارت ثبت می‌گردد.</div>
          </div>
        </div>
        <div class="guide-pane" id="g-safety" style="display:none;">
          <div class="subcard" style="margin:0;background:#fff;">
            <b style="color:#0f172a;">کنترل کنتاکتور و انتخاب تعداد فاز</b>
            <div>با دکمه‌های «روشن کردن کنتاکتور» و «خاموش کردن کنتاکتور» برق اصلی ماینرها را قطع و وصل می‌کنید. بالای کارت مشخص می‌کنید باکس ۱فاز، ۲فاز یا ۳فاز است.</div>
          </div>
          <div class="subcard" style="background:#fff;">
            <b style="color:#b91c1c;">حفاظت دما (قفل دائمی امن)</b>
            <div>اگر دمای باکس از حد مجاز (مثلاً ۷۰ درجه) بالاتر برود، برق فوراً قطع می‌شود و <b>بعد از خنک شدن هم خودکار روشن نمی‌شود</b>. اول تهویه را بررسی کنید، سپس دکمه «تایید رفع ایراد و باز کردن قفل دما» را بزنید.</div>
          </div>
          <div class="subcard" style="background:#fff;margin-bottom:0;">
            <b style="color:#0369a1;">حفاظت ولتاژ + وصل خودکار</b>
            <div>اگر ولتاژ از بازه مجاز خارج شود یا فازی قطع شود، رله قطع می‌شود. با برگشت ولتاژ به محدوده سالم و پایان «زمان پایداری ولتاژ»، کنتاکتور خودکار وصل می‌شود.</div>
          </div>
        </div>
        <div class="guide-pane" id="g-sched" style="display:none;">
          <div class="subcard" style="margin:0;background:#fff;">
            <b style="color:#15803d;">زمان‌بند روزانه، هفتگی و تقویمی</b>
            <div>می‌توانید برنامه بگذارید تا مثلاً هر روز از ساعت ۱۴ تا ۱۸ برق قطع شود و ساعت ۱۸ خودکار وصل گردد، یا فقط در روزهای خاصی از هفته یا بازه تاریخی مشخصی قطع/وصل انجام شود.</div>
          </div>
        </div>
        <div class="guide-pane" id="g-miners" style="display:none;">
          <div class="subcard" style="margin:0;background:#fff;">
            <b style="color:#4338ca;">داشبورد اختصاصی ماینر (جایگزین صفحه کانفیگ)</b>
            <div>با زدن دکمه مشکی <b>«داشبورد ماینر ↗»</b>، یک صفحه اختصاصی و سریع باز می‌شود که هش‌ریت، دمای چیپ و برد، دور فن‌ها، توان ولتاژ/آمپر پاور، سلامت Shareها، تغییر استخرها (Pool 1/2/3)، کنترل شروع/توقف/ریبوت/کم‌مصرف و ارسال دستور Raw 4028 را یک‌جا نمایش می‌دهد.</div>
          </div>
          <div class="subcard" style="background:#fff;margin-bottom:0;">
            <b style="color:#0f172a;">چرا صفحه وب خام ماینر جایگزین شد؟</b>
            <div>عبور کامل وب‌رابط اصلی Antminer/Vnish از داخل حافظه کوچک ESP32 و یک اتصال MQTT پایدار نیست. در صورت نیاز آزمایشی همچنان می‌توانید از تب «وب‌رابط خام (آزمایشی)» داخل داشبورد ماینر استفاده کنید، ولی برای دسترسی کامل به پنل وب اصلی از راه دور، یک VPN محلی (WireGuard / Tailscale) پیشنهاد می‌شود.</div>
          </div>
        </div>
        <div class="guide-pane" id="g-phase" style="display:none;">
          <div class="subcard" style="margin:0;background:#fff;">
            <b style="color:#0284c7;">کالیبراسیون ولتاژ و مجموع آمپر هر فاز</b>
            <div>در بخش کالیبراسیون کارت هر باکس می‌توانید ولتاژ واقعی مولتی‌متر را وارد کنید یا از ماینری که سنسور واقعی پاور (<code dir="ltr">PSU</code>) دارد کالیبره بگیرید. بالای جدول ماینرها هم جمع آمپر مصرفی هر فاز (L1/L2/L3) نمایش داده می‌شود؛ اگر ماینری سنسور پاور نداشت، توان دستی (W) را وارد کنید.</div>
          </div>
          <div class="subcard" style="background:#fff;margin-bottom:0;">
            <b style="color:#92400e;">آپدیت بی‌سیم (OTA)</b>
            <div>فقط فایل اصلی برنامه (مثلاً <code dir="ltr">sketch_nov16a.ino.bin</code>) را آپلود کنید. فایل‌های <code dir="ltr">merged.bin</code>، <code dir="ltr">bootloader.bin</code> و <code dir="ltr">partitions.bin</code> فقط مخصوص کابل USB هستند.</div>
          </div>
        </div>
      </div>
    </div>

    <div id="admin-tabs" class="tabs" style="display:none">
      <button class="tab-btn active" data-tab="devices">مانیتورینگ و کنترل تمام باکس‌ها و ماینرها</button>
      <button class="tab-btn" data-tab="users">مدیریت کاربران، حساب‌ها و مکان‌یابی</button>
    </div>

    <div id="account-bar" class="card" style="display:none;padding:12px 16px;"></div>
    <div id="fleet-location-bar" style="display:none"></div>
    <div id="fleet-ota-bar" style="display:none"></div>
    <div id="fleet-switcher-bar" style="display:none"></div>
    <div id="root"></div>
    <div id="admin-users-panel" style="display:none"></div>
  </div>
</div>
<div id="chart-tip" class="tooltip"></div>

<script>
let selectedRangeMin = 0;
let activeAdminTab = 'devices';
let selectedDeviceFilter = '';
let authEpoch = 0;
let loginInFlight = false;
let lastData = null;
let currentUser = null;
const boxSubTabByDev = {};
const expandedMiners = {};
const editingPoolMiner = {};
const editingLabelDev = {};
const confirmDeleteDev = {};
const dirtyFormCache = {};
const actionNoticeByDev = {};
const fleetOtaSelected = {};
let fleetOtaStatusMsg = '';
let fleetOtaStatusColor = '#0369a1';
let fleetOtaAutoResend = true;
let fleetOtaSkipFree = false;
let fleetOtaLegacyPlain = false;
let fleetOtaPlainFw = false;
let fleetOtaBaseUrl = '';
let fleetOtaDiagHtml = '';
let fleetOtaConfigLoaded = false;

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
  if (!loc) return { lat: null, lon: null, source: 'ثبت نشده', accuracyBadge: 'نامشخص' };
  if (typeof loc.manualLat === 'number' && typeof loc.manualLon === 'number') {
    return { lat: loc.manualLat, lon: loc.manualLon, source: 'تثبیت دستی / پین نقشه (دقت ±۵ متر)', accuracyBadge: '±۵ متر' };
  }
  if (typeof loc.browserLat === 'number' && typeof loc.browserLon === 'number') {
    return { lat: loc.browserLat, lon: loc.browserLon, source: 'GPS گوشی/مرورگر (دقت ±۱۰ متر)', accuracyBadge: '±۱۰ متر' };
  }
  if (typeof loc.wifiLat === 'number' && typeof loc.wifiLon === 'number') {
    const acc = loc.wifiAccuracyM || 25;
    return { lat: loc.wifiLat, lon: loc.wifiLon, source: 'مثلث‌بندی Wi-Fi (~' + acc + ' متر)', accuracyBadge: '~' + acc + 'm' };
  }
  if (typeof loc.ipLat === 'number' && typeof loc.ipLon === 'number') {
    return { lat: loc.ipLat, lon: loc.ipLon, source: 'IP اینترنت باکس (حد شهر ±۵ تا ۵۰ کیلومتر)', accuracyBadge: '±۵–۵۰km (حد شهر)' };
  }
  if (typeof loc.customerLat === 'number' && typeof loc.customerLon === 'number') {
    return { lat: loc.customerLat, lon: loc.customerLon, source: 'IP مرورگر مشتری (حد شهر ±۵ تا ۵۰ کیلومتر)', accuracyBadge: '±۵–۵۰km (حد شهر)' };
  }
  return { lat: null, lon: null, source: 'در انتظار Check-in از باکس/مشتری', accuracyBadge: 'نامشخص' };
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
        (u.role !== 'admin'
          ? '<button class="btn warnbtn" data-uact="resetpass" data-user="' + esc(u.username) + '">بازنشانی رمز به silentsho</button> '
          : '') +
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
      '<div id="users-panel-msg" style="font-size:12px;margin-bottom:6px;"></div>' +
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
    '</div>' +
    renderAdminFwArchiveCard();
}

function renderAdminFwArchiveCard() {
  const items = (lastData && Array.isArray(lastData.fwArchive)) ? lastData.fwArchive : [];
  const histMap = (lastData && lastData.fwHistoryByDevice) || {};
  const devRows = Object.keys(histMap).sort().map(devId => {
    const hs = (histMap[devId] || []).slice(0, 4).map(h => 'v' + esc(h.fwVer)).join(' → ');
    return '<tr><td dir="ltr" style="font-family:monospace;font-weight:bold">' + esc(devId) + '</td><td dir="ltr">' + (hs || '-') + '</td></tr>';
  }).join('');
  const archRows = items.map(it =>
    '<tr>' +
      '<td dir="ltr" style="font-family:monospace;font-weight:bold">v' + esc(it.version) + '</td>' +
      '<td dir="ltr">' + esc(it.fileName) + '</td>' +
      '<td>' + esc(it.notes || '-') + '</td>' +
      '<td dir="ltr" style="font-size:11px">' + esc(it.compatNote || '-') + '</td>' +
      '<td dir="ltr" style="font-size:11px">' + esc(fmtDateTime(it.createdAt)) + '</td>' +
      '<td>' +
        '<a class="btn sec" href="/api/admin/firmware-archive/' + encodeURIComponent(it.id) + '/download">دانلود کد</a> ' +
        '<button class="btn off" type="button" data-uact="delfwarch" data-id="' + esc(it.id) + '">حذف</button>' +
      '</td>' +
    '</tr>'
  ).join('');
  return '<div class="card">' +
    '<h2 style="margin:0 0 8px;font-size:15px;">۵. آرشیو دائمی کدهای ESP32 و تاریخچه سازگاری نسخه‌ها (فقط مدیر کل)</h2>' +
    '<form id="fw-archive-form">' +
      '<div class="frow">' +
        '<div><label>شماره نسخه (مثلاً 9.13)</label><input id="fwa-ver" dir="ltr" placeholder="9.13" required /></div>' +
        '<div><label>یادداشت تغییرات</label><input id="fwa-notes" placeholder="پشتیبانی M30/M50/M61 + نگهداری رله OTA" /></div>' +
        '<div><label>فایل کد (.ino / .txt / .md)</label><input id="fwa-file" type="file" accept=".ino,.txt,.md,.json,.h,.cpp" required /></div>' +
      '</div>' +
      '<button class="btn darkbtn" type="submit">ذخیره نسخه در آرشیو سرور</button>' +
      '<div id="fwa-msg" style="font-size:12px;margin-top:6px;"></div>' +
    '</form>' +
    '<div style="overflow-x:auto;margin-top:10px;"><table><thead><tr><th>نسخه</th><th>فایل</th><th>یادداشت</th><th>پورت/سازگاری</th><th>تاریخ</th><th>مدیریت</th></tr></thead><tbody>' +
      (archRows || '<tr><td colspan="6" style="text-align:center;color:#64748b">هنوز نسخه‌ای در آرشیو سرور ذخیره نشده است.</td></tr>') +
    '</tbody></table></div>' +
    (devRows ? ('<div style="margin-top:10px;font-size:12px;"><strong>تاریخچه نسخه ماژول‌ها:</strong><table><thead><tr><th>باکس</th><th>سیر نسخه‌ها</th></tr></thead><tbody>' + devRows + '</tbody></table></div>') : '') +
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

function renderCalibrationCard(id, d, miners) {
  const pCnt = Number(d.phaseCount || 3);
  const vList = [];
  for (let i = 1; i <= pCnt; i++) {
    const vVal = Number(d['v' + i] || 0);
    const rmsVal = d['rms' + i] != null ? Number(d['rms' + i]).toFixed(1) : '-';
    const scVal = d['sc' + i] != null ? Number(d['sc' + i]).toFixed(3) : '-';
    vList.push('<span class="pill-info" dir="ltr">L' + i + ': <b>' + vVal.toFixed(1) + 'V</b> · rms=' + rmsVal + 'mV · sc=' + scVal + '</span>');
  }
  const minerOpts = (miners || []).map(m => {
    const psu = m.psu || {};
    const vin = Number(psu.vin || m.vin || 0);
    const src = psu.vinSrc || (vin > 0 ? 'unknown' : '');
    const ok = src === 'psu' && vin > 100;
    const tag = ok ? ('PSU: ' + vin.toFixed(1) + 'V ✅') : (src === 'esp' ? ('ESP فقط — غیرقابل کالیبراسیون') : 'بدون سنسور ولتاژ PSU');
    return '<option value="' + esc(m.ip) + '" data-vin="' + esc(vin) + '" data-src="' + esc(src) + '">' + esc(m.ip) + ' — ' + esc(m.model || m.brand || 'ASIC') + ' (' + esc(tag) + ')</option>';
  }).join('');

  return '<div class="subcard" style="background:#f0fdf4;border-color:#86efac;margin-bottom:12px;">' +
    '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">' +
      '<h3 style="margin:0;font-size:14px;color:#14532d;">🎯 کالیبراسیون ولتاژ سنسورها (ZMPT101B) — دستی یا از روی ماینر</h3>' +
      '<div style="display:flex;flex-wrap:wrap;gap:4px;">' + vList.join('') + '</div>' +
    '</div>' +
    '<div class="frow" style="align-items:flex-end;">' +
      '<div style="max-width:190px;"><label>فاز هدف</label><select id="cal-phase-' + esc(id) + '">' +
        '<option value="0">همه فازهای فعال (L1..L' + pCnt + ')</option>' +
        '<option value="1">فقط فاز L1 (G34)</option>' +
        (pCnt >= 2 ? '<option value="2">فقط فاز L2 (G35)</option>' : '') +
        (pCnt >= 3 ? '<option value="3">فقط فاز L3 (G32)</option>' : '') +
      '</select></div>' +
      '<div style="max-width:170px;"><label>ولتاژ دقیق مولتی‌متر (V)</label><input id="cal-v-' + esc(id) + '" type="number" step="0.1" min="100" max="280" dir="ltr" placeholder="مثلاً 221.5" /></div>' +
      '<div style="flex:0 0 auto;"><button class="btn on" type="button" data-act="calmanual" data-dev="' + esc(id) + '">اعمال کالیبراسیون دستی</button></div>' +
      '<div style="min-width:220px;"><label>خواندن یک‌باره از روی ماینر (فقط PSU واقعی)</label><select id="cal-miner-' + esc(id) + '">' +
        (minerOpts || '<option value="">ماینری شناسایی نشده</option>') +
      '</select></div>' +
      '<div style="flex:0 0 auto;display:flex;gap:6px;flex-wrap:wrap;">' +
        '<button class="btn sec" type="button" data-act="calminer" data-dev="' + esc(id) + '">کالیبراسیون از ماینر</button>' +
        '<button class="btn" type="button" data-act="calreset" data-dev="' + esc(id) + '">بازگشت به پیش‌فرض</button>' +
      '</div>' +
    '</div>' +
    '<div style="font-size:11px;color:#166534;margin-top:4px;">اگر ماینر سنسور واقعی پاور (<code dir="ltr">PSU</code>) نداشته باشد (مثل Antminer S9 استوک)، سرور اجازه کالیبراسیون چرخشی از روی عدد ESP را نمی‌دهد؛ از مولتی‌متر استفاده کنید.</div>' +
    '<div id="cal-msg-' + esc(id) + '" style="font-size:11px;font-weight:bold;margin-top:4px;color:#14532d;"></div>' +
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
  const vinSrc = psu.vinSrc || (vinVal > 0 ? 'unknown' : '');
  const iinSrc = psu.iinSrc || (iinVal > 0 ? 'unknown' : '');
  const vinTag = vinSrc === 'psu' ? 'PSU' : (vinSrc === 'esp' ? 'ESP' : '-');
  const iinTag = iinSrc === 'psu' ? 'PSU' : (iinSrc === 'calc' ? 'محاسبه‌شده' : '-');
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
        '<div style="font-size:11px;color:#334155;" dir="ltr">Vin: <b>' + esc(vinVal) + 'V</b> (' + esc(vinTag) + ') · Iin: <b>' + esc(iinVal) + 'A</b> (' + esc(iinTag) + ') · Vout: <b>' + esc(voutVal) + 'V</b></div>' +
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
    '<td colspan="9">' +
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

function sortDeviceIds(ids) {
  // ترتیب کاملاً ثابت بر اساس شناسه دستگاه تا تب‌ها هنگام بروزرسانی جابه‌جا نشوند
  return ids.slice().sort((a, b) => a.localeCompare(b));
}

function renderFleetOtaBar(sortedIds, data) {
  const el = document.getElementById('fleet-ota-bar');
  if (!el) return;
  const isAdmin = Boolean(currentUser && currentUser.role === 'admin');
  if (!isAdmin || activeAdminTab === 'users') {
    el.style.display = 'none';
    return;
  }
  const lib = Array.isArray(data.otaBinLibrary) ? data.otaBinLibrary : [];
  if (data.otaConfig && !fleetOtaConfigLoaded) {
    fleetOtaConfigLoaded = true;
    if (data.otaConfig.publicBaseUrl && !fleetOtaBaseUrl) fleetOtaBaseUrl = String(data.otaConfig.publicBaseUrl);
    fleetOtaPlainFw = Boolean(data.otaConfig.usePlainFwPath);
  }
  const srvNow = data.serverTime || Date.now();
  let queuedCnt = 0;
  for (const id of sortedIds) {
    const rec = data.otaStatusByDevice && data.otaStatusByDevice[id];
    if (rec && rec.state === 'queued') queuedCnt++;
  }
  const checksHtml = sortedIds.map(id => {
    const d = data.devices[id] || {};
    const isOn = (d.status !== 'offline') && Boolean(d.lastSeen && (srvNow - d.lastSeen < 18000));
    const fwTxt = d.fwVer ? ('v' + esc(d.fwVer)) : 'قدیمی/نامشخص';
    const checked = fleetOtaSelected[id] ? 'checked' : '';
    const stRec = data.otaStatusByDevice && data.otaStatusByDevice[id];
    const stTag = stRec ? (' · [' + esc(stRec.state) + (stRec.sendCount ? (' #' + stRec.sendCount) : '') + ']') : '';
    return '<label style="display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border:1px solid ' + (checked ? '#0284c7' : '#cbd5e1') + ';background:' + (checked ? '#e0f2fe' : '#fff') + ';border-radius:7px;font-size:11px;cursor:pointer;">' +
      '<input type="checkbox" data-fota-chk="' + esc(id) + '" ' + checked + ' />' +
      '<span>' + (isOn ? '🟢' : '🔴') + '</span>' +
      '<span dir="ltr" style="font-family:monospace;font-weight:bold;">' + esc(id) + '</span>' +
      '<span dir="ltr" style="font-size:10px;color:' + (d.fwVer ? '#0369a1' : '#b45309') + ';font-weight:bold;">' + fwTxt + '</span>' +
      (d.otaFreeKB ? ('<span dir="ltr" style="font-size:10px;color:#64748b;">' + esc(d.otaFreeKB) + 'KB</span>') : '') +
      '<span style="font-size:10px;color:#475569;">' + stTag + '</span>' +
    '</label>';
  }).join('');

  const libRows = lib.slice(0, 8).map(it =>
    '<tr>' +
      '<td dir="ltr" style="font-family:monospace;font-weight:bold;font-size:11px;">' + esc(it.fileName) + (it.fwHint ? (' <span class="badge b-ok">' + esc(it.fwHint) + '</span>') : '') + '</td>' +
      '<td dir="ltr" style="font-size:11px;">' + Math.round(Number(it.size || 0) / 1024) + ' KB</td>' +
      '<td dir="ltr" style="font-family:monospace;font-size:10px;">' + esc((it.md5 || '').slice(0, 8)) + '</td>' +
      '<td dir="ltr" style="font-size:10px;">' + esc(fmtDateTime(it.uploadedAt)) + '</td>' +
      '<td style="white-space:nowrap;">' +
        '<button class="btn sec" type="button" data-fota-push-lib="' + esc(it.id) + '">ارسال به انتخاب‌شده‌ها</button> ' +
        '<button class="btn darkbtn" type="button" data-fota-push-all="' + esc(it.id) + '">ارسال به همه</button> ' +
        '<button class="btn off" type="button" data-fota-del-lib="' + esc(it.id) + '">حذف</button>' +
      '</td>' +
    '</tr>'
  ).join('');

  const selCount = sortedIds.filter(id => fleetOtaSelected[id]).length;
  el.style.display = 'block';
  el.innerHTML =
    '<div class="card" style="border:2px solid #0284c7;background:#f0f9ff;padding:13px 15px;">' +
      '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">' +
        '<div>' +
          '<strong style="font-size:14px;color:#0c4a6e;">🔄 مرکز دائمی آپدیت از راه دور تمام ماژول‌ها (Remote OTA — قدیمی، فعلی و آینده)</strong>' +
          '<div style="font-size:11px;color:#0369a1;margin-top:2px;">سرور قبل از ارسال، لینک دانلود را خودکار تست می‌کند و در صورت ریدایرکت <code dir="ltr">308</code> به‌شکل خودکار از IP مستقیم و مسیر جایگزین <code dir="ltr">/fw/</code> (سازگار با تمام ماژول‌های قدیمی مشتری بدون کابل) استفاده می‌نماید.</div>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">' +
          '<span class="badge ' + (queuedCnt > 0 ? 'b-warn' : 'b-ok') + '">در صف ارسال: ' + queuedCnt + '</span>' +
          '<button class="btn" type="button" data-fota-sel="all">انتخاب همه</button>' +
          '<button class="btn" type="button" data-fota-sel="legacy">فقط قدیمی/نامشخص</button>' +
          '<button class="btn" type="button" data-fota-sel="online">فقط آنلاین</button>' +
          '<button class="btn" type="button" data-fota-sel="none">پاک‌کردن انتخاب</button>' +
          '<button class="btn sec" type="button" id="fleet-ota-diag-btn">تست لینک دانلود (عیب‌یابی 308)</button>' +
          (queuedCnt > 0 ? '<button class="btn warnbtn" type="button" id="fleet-ota-resend-all-btn">ارسال مجدد همه صف‌ها</button>' : '') +
        '</div>' +
      '</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:9px;">' + (checksHtml || '<span style="font-size:12px;color:#64748b;">هنوز ماژولی ثبت نشده است.</span>') + '</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:#fff;border:1px solid #bae6fd;border-radius:9px;padding:9px 10px;">' +
        '<input id="fleet-ota-file" type="file" accept=".bin" style="max-width:250px;" />' +
        '<input id="fleet-ota-hint" dir="ltr" placeholder="برچسب نسخه (مثلاً v9.13)" style="width:140px;" />' +
        '<input id="fleet-ota-base" dir="ltr" value="' + esc(fleetOtaBaseUrl) + '" placeholder="Base URL (مثلاً http://' + esc((data.otaConfig && data.otaConfig.defaultPublicIp) || '185.43.33.11') + ':' + esc((data.otaConfig && data.otaConfig.webPort) || 3000) + ')" style="width:240px;" />' +
        '<button class="btn" type="button" id="fleet-ota-save-cfg-btn">ذخیره Base URL</button>' +
        '<button class="btn darkbtn" type="button" id="fleet-ota-send-btn">آپلود و ارسال OTA (' + selCount + ' انتخاب‌شده)</button>' +
      '</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:7px;font-size:11px;color:#0f172a;">' +
        '<label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="fota-opt-auto" ' + (fleetOtaAutoResend ? 'checked' : '') + ' /> ارسال مجدد خودکار هنگام آنلاین‌شدن (<code dir="ltr">autoResend</code>)</label>' +
        '<label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="fota-opt-skipfree" ' + (fleetOtaSkipFree ? 'checked' : '') + ' /> رد کردن بررسی <code dir="ltr">otaFreeKB</code> (مخصوص ماژول‌های قدیمی)</label>' +
        '<label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="fota-opt-legacy" ' + (fleetOtaLegacyPlain ? 'checked' : '') + ' /> بسته ساده <code dir="ltr">{url}</code> برای فریمورهای خیلی قدیمی</label>' +
        '<label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="fota-opt-plainfw" ' + (fleetOtaPlainFw ? 'checked' : '') + ' /> مسیر جایگزین بدون <code dir="ltr">.bin</code> (<code dir="ltr">/fw/...</code>)</label>' +
      '</div>' +
      (fleetOtaStatusMsg ? ('<div id="fleet-ota-msg" style="font-size:11.5px;font-weight:bold;margin-top:6px;color:' + esc(fleetOtaStatusColor) + ';">' + esc(fleetOtaStatusMsg) + '</div>') : '<div id="fleet-ota-msg" style="font-size:11px;color:#475569;margin-top:4px;">فقط فایل اصلی برنامه مثل <code dir="ltr">sketch_nov16a.ino.bin</code> (هرگز <code dir="ltr">merged.bin</code> ندهید).</div>') +
      (fleetOtaDiagHtml ? ('<div id="fleet-ota-diag-box" style="margin-top:8px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:11px;">' + fleetOtaDiagHtml + '</div>') : '') +
      (lib.length ? ('<div style="overflow-x:auto;margin-top:9px;"><div style="font-size:11.5px;font-weight:bold;color:#0c4a6e;margin-bottom:4px;">📚 کتابخانه دائمی فایل‌های .ino.bin آماده ارسال (یک‌بار آپلود · همیشه در دسترس):</div><table><thead><tr><th>نام فایل</th><th>حجم</th><th>MD5</th><th>تاریخ آپلود</th><th>ارسال سریع</th></tr></thead><tbody>' + libRows + '</tbody></table></div>') : '') +
    '</div>';
}

function renderFleetSwitcherBar(sortedIds, data) {
  const el = document.getElementById('fleet-switcher-bar');
  if (!el) return;
  if (activeAdminTab === 'users' && currentUser && currentUser.role === 'admin') {
    el.style.display = 'none';
    return;
  }
  if (sortedIds.length === 0) {
    el.style.display = 'none';
    return;
  }
  const srvNow = data.serverTime || Date.now();
  let onlineCnt = 0;
  for (const id of sortedIds) {
    const d = data.devices[id] || {};
    if ((d.status !== 'offline') && d.lastSeen && (srvNow - d.lastSeen < 18000)) onlineCnt++;
  }
  const offlineCnt = sortedIds.length - onlineCnt;
  const chipsHtml = sortedIds.map(id => {
    const d = data.devices[id] || {};
    const isOn = (d.status !== 'offline') && Boolean(d.lastSeen && (srvNow - d.lastSeen < 18000));
    const miners = (data.minersByDevice && data.minersByDevice[id]) || [];
    const totalTH = Math.round(miners.reduce((acc, m) => acc + Number(m.th || 0), 0) * 10) / 10;
    const macTail = d.hwId || (d.chipMac ? String(d.chipMac).replace(/:/g, '').slice(-6).toLowerCase() : '');
    const title = d.label ? esc(d.label) : ('<span dir="ltr">' + esc(id) + '</span>');
    const isSel = selectedDeviceFilter === id;
    return '<button type="button" class="fleet-chip ' + (isSel ? 'active ' : '') + (isOn ? '' : 'offline') + '" data-select-dev="' + esc(id) + '">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;">' +
        '<span style="font-weight:800;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + (isOn ? '🟢 ' : '🔴 ') + title + '</span>' +
        '<span class="badge ' + (isOn ? 'b-ok' : 'b-err') + '" style="font-size:10px;padding:1px 6px;">' + (isOn ? 'آنلاین' : 'آفلاین') + '</span>' +
      '</div>' +
      '<div style="font-size:10.5px;color:#475569;display:flex;justify-content:space-between;gap:4px;" dir="ltr">' +
        '<span>' + esc(id) + (macTail ? (' · #' + esc(macTail)) : '') + '</span>' +
        '<span>' + (d.fwVer ? ('v' + esc(d.fwVer)) : '-') + '</span>' +
      '</div>' +
      '<div style="font-size:10.5px;color:#334155;margin-top:4px;font-weight:600;" dir="ltr">' +
        esc(d.v1 ?? 0) + 'V · ' + (d.sensorOk ? (esc(d.temp) + '°C') : '--°C') + ' · ' + miners.length + 'M (' + totalTH + 'TH)' +
      '</div>' +
    '</button>';
  }).join('');
  el.style.display = 'block';
  el.innerHTML =
    '<div class="fleet-switcher">' +
      '<div class="fleet-switcher-head">' +
        '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">' +
          '<strong style="font-size:13.5px;">📦 لیست تمام ماژول‌ها (' + sortedIds.length + ')</strong>' +
          '<span class="badge b-ok">آنلاین: ' + onlineCnt + '</span>' +
          '<span class="badge b-err">آفلاین: ' + offlineCnt + '</span>' +
        '</div>' +
        '<button type="button" class="rbtn ' + (selectedDeviceFilter === 'ALL' ? 'active' : '') + '" data-select-dev="ALL">نمایش همه باکس‌ها (' + sortedIds.length + ')</button>' +
      '</div>' +
      '<div class="fleet-grid">' + chipsHtml + '</div>' +
    '</div>';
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
  const rawIds = Object.keys(data.devices || {});
  const ids = sortDeviceIds(rawIds, data);
  if (selectedDeviceFilter !== 'ALL' && (!selectedDeviceFilter || !ids.includes(selectedDeviceFilter))) {
    selectedDeviceFilter = ids.length ? ids[0] : 'ALL';
  }

  renderCustomerAccountBar();
  renderFleetLocationBar(ids, data);
  renderFleetOtaBar(ids, data);
  renderFleetSwitcherBar(ids, data);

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

  const visibleIds = selectedDeviceFilter === 'ALL' ? ids : ids.filter(x => x === selectedDeviceFilter);

  root.innerHTML = visibleIds.map(id => {
    const d = data.devices[id] || {};
    const miners = data.minersByDevice[id] || [];
    const metaMap = (data.minerMetaByDevice && data.minerMetaByDevice[id]) || {};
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

    const phaseTotals = {
      L1: { amps: 0, watts: 0, count: 0, manualCount: 0, psuCount: 0 },
      L2: { amps: 0, watts: 0, count: 0, manualCount: 0, psuCount: 0 },
      L3: { amps: 0, watts: 0, count: 0, manualCount: 0, psuCount: 0 },
      none: { amps: 0, watts: 0, count: 0, manualCount: 0, psuCount: 0 }
    };
    const getPhaseVolt = (ph) => {
      const v1 = Number(d.v1 || 0), v2 = Number(d.v2 || 0), v3 = Number(d.v3 || 0);
      if (ph === 'L1') return v1 > 80 ? v1 : 220;
      if (ph === 'L2') return v2 > 80 ? v2 : (v1 > 80 ? v1 : 220);
      if (ph === 'L3') return v3 > 80 ? v3 : (v1 > 80 ? v1 : 220);
      return v1 > 80 ? v1 : 220;
    };
    const minerCalcMap = {};
    let totalTH = 0, totalWatts = 0, totalAmps = 0;
    for (const m of miners) {
      totalTH += Number(m.th || 0);
      const psu = m.psu || {};
      const meta = metaMap[m.ip] || { phase: 'none', manualWatt: 0 };
      const ph = ['L1', 'L2', 'L3', 'none'].includes(meta.phase) ? meta.phase : 'none';
      const reportedW = Number(psu.watt || m.watt || 0);
      const manualW = Number(meta.manualWatt || 0);
      const effWatt = reportedW > 0 ? reportedW : manualW;
      const wattSrc = reportedW > 0 ? 'psu' : (manualW > 0 ? 'manual' : 'none');
      const rawIin = Number(psu.iin || m.iin || 0);
      const pv = getPhaseVolt(ph);
      let effAmps = 0;
      let iinSrc = 'none';
      if (psu.iinSrc === 'psu' && rawIin > 0) {
        effAmps = rawIin;
        iinSrc = 'psu';
      } else if (effWatt > 0) {
        effAmps = effWatt / pv;
        iinSrc = wattSrc === 'manual' ? 'manual' : 'calc';
      }
      totalWatts += effWatt;
      totalAmps += effAmps;
      const bucket = phaseTotals[ph];
      bucket.count += 1;
      bucket.watts += effWatt;
      bucket.amps += effAmps;
      if (iinSrc === 'psu') bucket.psuCount += 1;
      else if (iinSrc === 'manual') bucket.manualCount += 1;
      minerCalcMap[m.ip] = { ph, manualW, reportedW, effWatt, wattSrc, effAmps, iinSrc, pv };
    }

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
    if (d.otaHold) locks.push('<span class="badge b-info">🛡️ نگهداری رله OTA: ' + esc(d.otaHoldRem || 0) + 'ث</span>');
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
      const mc = minerCalcMap[m.ip] || { ph: 'none', manualW: 0, reportedW: 0, effWatt: 0, wattSrc: 'none', effAmps: 0, iinSrc: 'none' };
      const vin = Number(psu.vin || m.vin || 0);
      const chipT = m.chipTemp || m.temp || 0;
      const isExp = Boolean(expandedMiners[key]);
      const srcBadge = mc.iinSrc === 'psu' ? 'PSU' : (mc.iinSrc === 'manual' ? 'دستی' : (mc.iinSrc === 'calc' ? 'محاسبه' : ''));
      const powerSub = mc.effWatt > 0
        ? (Math.round(mc.effWatt) + ' W' + (srcBadge ? (' (' + srcBadge + ')') : ''))
        : 'بدون سنسور توان';
      const manWHtml = mc.reportedW <= 0
        ? ('<div style="margin-top:3px;display:flex;gap:2px;align-items:center;" dir="ltr">' +
            '<input data-act="minerwatt" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" type="number" min="0" max="15000" step="10" value="' + (mc.manualW > 0 ? esc(mc.manualW) : '') + '" placeholder="W دستی" style="width:66px;padding:2px 4px;font-size:10px;border:1px solid #cbd5e1;border-radius:4px;" />' +
           '</div>')
        : '';
      return '<tr>' +
        '<td dir="ltr" style="font-family:monospace;font-weight:bold;">' + esc(m.ip) + '</td>' +
        '<td>' + esc((m.brand ? (m.brand + ' · ') : '') + (m.model || 'ASIC')) + '</td>' +
        '<td><select data-act="minerphase" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" style="padding:3px 4px;font-size:11px;border-radius:6px;border:1px solid #cbd5e1;">' +
          '<option value="none" ' + (mc.ph === 'none' ? 'selected' : '') + '>نامشخص</option>' +
          '<option value="L1" ' + (mc.ph === 'L1' ? 'selected' : '') + '>فاز L1</option>' +
          '<option value="L2" ' + (mc.ph === 'L2' ? 'selected' : '') + '>فاز L2</option>' +
          '<option value="L3" ' + (mc.ph === 'L3' ? 'selected' : '') + '>فاز L3</option>' +
        '</select></td>' +
        '<td dir="ltr"><b>' + esc(m.th || 0) + '</b> TH/s</td>' +
        '<td dir="ltr">Chip: <b>' + esc(chipT) + '</b>°C<br/><span style="font-size:10px;color:#64748b">Max: ' + esc(m.temp || 0) + '°C</span></td>' +
        '<td dir="ltr">' + esc(m.fan || 0) + ' RPM</td>' +
        '<td dir="ltr">' + esc(vin) + 'V / <b>' + (Math.round(mc.effAmps * 100) / 100) + 'A</b><br/><span style="font-size:10px;color:#64748b">' + esc(powerSub) + '</span>' + manWHtml + '</td>' +
        '<td dir="ltr" style="font-size:11px;">' + esc(m.pool || '-') +
          '<div style="font-size:10px;color:#15803d;font-weight:bold;margin-top:2px;" dir="rtl">بدون قطع/ریجکت: ' + esc(fmtDurFa((m.poolCleanSec || 0) * 1000)) + '</div>' +
          (m.err ? ('<div style="font-size:10px;background:#fee2e2;color:#991b1b;padding:1px 5px;border-radius:4px;margin-top:2px;display:inline-block;" dir="ltr">ERR: ' + esc(m.err) + '</div>') : '') +
        '</td>' +
        '<td>' +
          '<div style="display:flex;flex-wrap:wrap;gap:4px;">' +
            '<a class="btn darkbtn" href="/miner-viewer/' + encodeURIComponent(id) + '/' + encodeURIComponent(m.ip) + '" target="_blank" rel="noopener">داشبورد ماینر ↗</a>' +
            '<button class="btn sec" data-act="toggleminer" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '">' + (isExp ? 'بستن جزئیات' : 'جزئیات/استخر') + '</button>' +
            '<button class="btn on" data-act="miner" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" data-cmd="wake">شروع</button>' +
            '<button class="btn off" data-act="miner" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" data-cmd="sleep">توقف</button>' +
            '<button class="btn" data-act="miner" data-dev="' + esc(id) + '" data-ip="' + esc(m.ip) + '" data-cmd="reboot">ریست/ریبوت</button>' +
          '</div>' +
        '</td>' +
      '</tr>' + (isExp ? renderMinerDetailRow(id, m) : '');
    }).join('');

    const phaseStripCard = (phKey, label, color) => {
      const bt = phaseTotals[phKey];
      const tag = bt.manualCount > 0 ? (bt.psuCount > 0 ? 'ترکیب PSU/دستی' : 'مبتنی بر توان دستی') : (bt.psuCount > 0 ? 'اندازه‌گیری PSU' : (bt.watts > 0 ? 'محاسبه‌شده' : 'بدون داده'));
      return '<div class="stat" style="border-top:3px solid ' + color + ';">' +
        '<div class="stat-k">' + label + ' (' + bt.count + ' ماینر)</div>' +
        '<div class="stat-v" dir="ltr" style="color:' + color + ';">' + (Math.round(bt.amps * 100) / 100) + ' A</div>' +
        '<div class="stat-sub" dir="ltr">' + Math.round(bt.watts) + ' W · ' + tag + '</div>' +
      '</div>';
    };
    const phaseAmpsStripHtml =
      '<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:10px 12px;margin-bottom:10px;">' +
        '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">' +
          '<strong style="font-size:13px;color:#0f172a;">⚡ مجموع آمپر مصرفی ماینرها به تفکیک فاز برق</strong>' +
          '<span style="font-size:11px;color:#475569;">برای هر ماینر فاز (L1/L2/L3) را از ستون «فاز برق» انتخاب کنید؛ اگر سنسور پاور نداشت، توان دستی (W) را کنار همان سطر وارد کنید.</span>' +
        '</div>' +
        '<div class="grid" style="margin:0;">' +
          phaseStripCard('L1', 'مجموع فاز L1', '#4f46e5') +
          phaseStripCard('L2', 'مجموع فاز L2', '#0d9488') +
          phaseStripCard('L3', 'مجموع فاز L3', '#d97706') +
          phaseStripCard('none', 'تخصیص‌نیافته', '#64748b') +
        '</div>' +
      '</div>';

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

    const chipInfo = d.chipMac ? (' · MAC: <code dir="ltr">' + esc(d.chipMac) + '</code>') : (d.hwId ? (' · Chip: <code dir="ltr">#' + esc(d.hwId) + '</code>') : '');
    const loginHint = isAdmin
      ? (' · <span style="background:#eef2ff;color:#312e81;padding:1px 6px;border-radius:5px;font-weight:bold;">ورود مشتری: <code dir="ltr">' + esc((owners[0] && owners[0].username) || id) + '</code> / رمز پیش‌فرض: <code dir="ltr">silentsho</code></span>')
      : '';
    const adminDevToolsHtml = isAdmin
      ? (editingLabelDev[id]
          ? ('<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-top:6px;">' +
              '<input id="label-inp-' + esc(id) + '" value="' + esc(d.label || '') + '" placeholder="نام دلخواه مثلاً فارم کرج ۱" style="width:190px;padding:4px 8px;font-size:12px;" />' +
              '<button class="rbtn active" data-act="savelabel" data-dev="' + esc(id) + '">ذخیره نام</button>' +
              '<button class="rbtn" data-act="cancellabel" data-dev="' + esc(id) + '">انصراف</button>' +
             '</div>')
          : confirmDeleteDev[id]
            ? ('<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-top:6px;background:#fef2f2;border:1px solid #fca5a5;padding:5px 8px;border-radius:8px;font-size:11px;color:#991b1b;">' +
                '<span>این باکس (<code dir="ltr">' + esc(id) + '</code>) از لیست حذف شود؟</span>' +
                '<button class="rbtn" style="background:#dc2626;color:#fff;border-color:#dc2626;" data-act="confirmdeldev" data-dev="' + esc(id) + '">بله، حذف شود</button>' +
                '<button class="rbtn" data-act="canceldeldev" data-dev="' + esc(id) + '">انصراف</button>' +
               '</div>')
            : ('<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;">' +
                '<button class="rbtn" data-act="editlabel" data-dev="' + esc(id) + '">تغییر نام نمایشی</button>' +
                '<button class="rbtn" style="color:#b91c1c;border-color:#fca5a5;" data-act="askdeldev" data-dev="' + esc(id) + '">حذف باکس تکراری/قدیمی</button>' +
               '</div>'))
      : '';

    const scanInfo = (data.lastScanInfoByDevice && data.lastScanInfoByDevice[id]) || null;
    const isLegacyScanFw = !d.fwVer || String(d.fwVer).localeCompare('9.13', undefined, { numeric: true }) < 0;
    const scanRunningUi = Boolean(scanInfo && scanInfo.running && (data.serverTime - Number(scanInfo.ts || 0) < 45000));
    const curMinTargets = (d.prot && typeof d.prot.minTargets === 'string') ? d.prot.minTargets : '';
    const scanDiagHtml =
      '<div style="font-size:11px;color:#334155;background:' + (scanRunningUi ? '#eff6ff' : '#f1f5f9') + ';border:1px solid ' + (scanRunningUi ? '#93c5fd' : '#cbd5e1') + ';border-radius:8px;padding:7px 10px;margin-bottom:8px;line-height:1.8;">' +
        (scanRunningUi
          ? ('⏳ <b>در حال اسکن سریع موازی شبکه ماینرها... ' + esc(scanInfo.pct || 0) + '%</b> · <span style="color:#1e40af">لطفاً ۵ تا ۲۰ ثانیه صبر کنید.</span>')
          : (scanInfo && scanInfo.subnet
              ? ('آخرین اسکن شبکه: <code dir="ltr">' + esc(scanInfo.subnet) + '</code>' +
                 (scanInfo.targets ? (' (' + esc(scanInfo.targets) + ' آدرس)') : '') +
                 ' · میزبان‌های باز (4028/80/443): <b>' + esc(scanInfo.hits || 0) + '</b>' +
                 ' · ماینرهای شناسایی‌شده: <b>' + esc(scanInfo.minersCount ?? miners.length) + '</b>' +
                 ' · مدت: <span dir="ltr">' + esc(scanInfo.ms || 0) + 'ms</span>' +
                 (scanInfo.openIps ? (' · <span style="color:#b45309">IPهای باز بدون پاسخ کامل API: <code dir="ltr">' + esc(scanInfo.openIps) + '</code></span>') : '') +
                 (scanInfo.postCode && Number(scanInfo.postCode) !== 200 ? (' · <span style="color:#b91c1c">خطای ارسال لیست به سرور: HTTP ' + esc(scanInfo.postCode) + '</span>') : ''))
              : 'هنوز گزارش اسکنی از این باکس نرسیده است — دکمه «اسکن مجدد شبکه» را بزنید.')) +
        ((d.ip || d.gw || d.mask) ? ('<div style="font-size:10.5px;color:#475569;margin-top:2px;">شبکه ESP32: <code dir="ltr">IP ' + esc(d.ip || '-') + '</code> · <code dir="ltr">GW ' + esc(d.gw || '-') + '</code> · <code dir="ltr">Mask ' + esc(d.mask || '-') + '</code></div>') : '') +
        (miners.length === 0 && !scanRunningUi
          ? ('<div style="font-size:11px;color:#9a3412;background:#fff7ed;border:1px solid #fdba74;border-radius:6px;padding:5px 8px;margin-top:5px;">' +
              '<b>راهنمای تشخیص:</b> ' +
              (isLegacyScanFw ? ('این باکس روی نسخه قدیمی (<code dir="ltr">v' + esc(d.fwVer || '?') + '</code>) است که در نوسان MQTT اسکن را قطع می‌کرد؛ لطفاً از نوار OTA بالا به <b>v9.13</b> آپدیت کنید. · ') : '') +
              'اگر ماینرها در سابنت دیگری هستند (مثلاً مودم وای‌فای <code dir="ltr">192.168.1.x</code> و ماینرها <code dir="ltr">192.168.0.x</code> یا <code dir="ltr">10.x.x.x</code>)، آن را در کادر پایین وارد کنید. همچنین مطمئن شوید <b>AP Isolation / Client Isolation</b> در مودم خاموش است.' +
            '</div>')
          : '') +
      '</div>';

    const subTab = boxSubTabByDev[id] || 'live';
    const cardHeaderHtml =
      '<div class="card-head">' +
        '<div>' +
          '<h2 style="margin:0;font-size:16px;">' + (d.label ? (esc(d.label) + ' — ') : '') + 'باکس: <code dir="ltr">' + esc(id) + '</code> ' +
            '<span class="badge ' + (isOnline ? 'b-ok' : 'b-err') + '">' + (isOnline ? '🟢 آنلاین و متصل به سرور' : '🔴 ارتباط با سرور قطع است!') + '</span> ' +
            locks.join(' ') +
          '</h2>' +
          '<div style="font-size:11px;color:#475569;margin-top:5px;">' +
            'پنل محلی باکس: ' + lanLinkHtml + chipInfo +
            ' · آنتن: <span dir="ltr">' + esc(d.rssi ?? '-') + ' dBm</span>' +
            ' · آخرین پیام زنده: <b>' + esc(fmtDateTime(d.lastSeen)) + '</b> (' + esc(agoText(d.lastSeen, data.serverTime)) + ')' +
            (d.disconnectedAt ? (' · آخرین قطعی: <b style="color:#b91c1c">' + esc(fmtDateTime(d.disconnectedAt)) + '</b>') : '') +
            ' · دفعات قطعی: <b>' + esc(d.disconnectCount || 0) + '</b>' +
            (d.drops ? (' (گزارش برد: ' + esc(d.drops) + ')') : '') + loginHint +
          '</div>' +
          adminDevToolsHtml +
        '</div>' +
        '<div class="phase-bar">' +
          '<span>تعداد فاز فعال:</span>' +
          '<button class="rbtn ' + (pCnt === 1 ? 'active' : '') + '" data-act="phase" data-dev="' + esc(id) + '" data-val="1">۱ فاز (G34)</button>' +
          '<button class="rbtn ' + (pCnt === 2 ? 'active' : '') + '" data-act="phase" data-dev="' + esc(id) + '" data-val="2">۲ فاز</button>' +
          '<button class="rbtn ' + (pCnt === 3 ? 'active' : '') + '" data-act="phase" data-dev="' + esc(id) + '" data-val="3">۳ فاز</button>' +
        '</div>' +
      '</div>';

    const subTabsHtml =
      '<div class="subtabs">' +
        '<button type="button" class="subtab-btn ' + (subTab === 'live' ? 'active' : '') + '" data-act="boxsubtab" data-dev="' + esc(id) + '" data-sub="live">نمای زنده و فرمان‌ها</button>' +
        '<button type="button" class="subtab-btn ' + (subTab === 'miners' ? 'active' : '') + '" data-act="boxsubtab" data-dev="' + esc(id) + '" data-sub="miners">ماینرها و فازبندی (' + miners.length + ')</button>' +
        '<button type="button" class="subtab-btn ' + (subTab === 'charts' ? 'active' : '') + '" data-act="boxsubtab" data-dev="' + esc(id) + '" data-sub="charts">نمودارها و تاریخچه</button>' +
        '<button type="button" class="subtab-btn ' + (subTab === 'settings' ? 'active' : '') + '" data-act="boxsubtab" data-dev="' + esc(id) + '" data-sub="settings">تنظیمات و زمان‌بند</button>' +
        (isAdmin ? '<button type="button" class="subtab-btn ' + (subTab === 'ota' ? 'active' : '') + '" data-act="boxsubtab" data-dev="' + esc(id) + '" data-sub="ota">OTA و موقعیت محرمانه</button>' : '') +
      '</div>';

    const livePaneHtml =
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
        '<button class="btn ' + (d.thermalLock ? 'warnbtn' : 'warnbtn-idle') + '" data-act="unlock" data-dev="' + esc(id) + '">تایید رفع ایراد و باز کردن قفل دما</button>' +
        '<button class="btn sec" data-act="scan" data-dev="' + esc(id) + '">اسکن مجدد تمام ماینرها</button>' +
        '<button class="btn" data-act="reboot" data-dev="' + esc(id) + '">ریبوت ESP32 (نگهداری رله)</button>' +
        '<button class="btn darkbtn" data-act="copyreport" data-dev="' + esc(id) + '">کپی گزارش کامل (لاگ + وضعیت)</button>' +
      '</div>' +
      (notice
        ? ('<div style="padding:8px 12px;border-radius:8px;font-size:12px;font-weight:bold;margin-bottom:10px;border:1px solid ' + (notice.ok ? '#86efac' : '#fca5a5') + ';background:' + (notice.ok ? '#dcfce7' : '#fee2e2') + ';color:' + (notice.ok ? '#166534' : '#991b1b') + ';">' + esc(notice.text) + '</div>')
        : '') +
      renderCalibrationCard(id, d, miners);

    const minersPaneHtml =
      '<div style="overflow-x:auto;">' +
        phaseAmpsStripHtml +
        scanDiagHtml +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:7px 10px;margin-bottom:8px;">' +
          '<div style="flex:1;min-width:210px;"><label style="display:block;font-size:10.5px;color:#475569;margin-bottom:2px;">IP دستی ماینرها / سابنت اضافی (مثلاً <code dir="ltr">192.168.0.x,192.168.1.105</code> یا <code dir="ltr">192.168.1.100-150</code>)</label>' +
            '<input id="miner-targets-' + esc(id) + '" dir="ltr" value="' + esc(curMinTargets) + '" placeholder="خالی = فقط سابنت مودم ESP32" style="width:100%;padding:5px 8px;font-size:12px;" /></div>' +
          '<button class="btn sec" type="button" data-act="saveminertargets" data-dev="' + esc(id) + '">ذخیره و اسکن فوری</button>' +
          '<button class="btn darkbtn" type="button" data-act="scan" data-dev="' + esc(id) + '">اسکن مجدد شبکه</button>' +
          '<span id="mt-msg-' + esc(id) + '" style="font-size:11px;color:#0369a1;width:100%;"></span>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
          '<h3 style="margin:0;font-size:14px;">ماینرهای شبکه محلی (' + miners.length + ') — سازگار با Whatsminer M30/M50/M61، Antminer و تمام برندها</h3>' +
        '</div>' +
        '<table><thead><tr><th>IP</th><th>برند و مدل</th><th>فاز برق</th><th>هش‌ریت</th><th>دمای چیپ</th><th>فن ماکزیمم</th><th>پاور (V / A / W)</th><th>استخر فعال</th><th>کنترل کامل</th></tr></thead>' +
        '<tbody>' + (minerRows || '<tr><td colspan="9" style="text-align:center;color:#64748b">ماینری روی شبکه پیدا نشد؛ روی دکمه «اسکن مجدد شبکه» بزنید یا IP دستی ماینرها / سابنت اضافی را بالا ثبت کنید.</td></tr>') + '</tbody></table>' +
      '</div>';

    const chartsPaneHtml =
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
        '<div>' +
          '<h3 style="margin:0 0 6px;font-size:14px;">🔌 تاریخچه دقیق قطع و وصل ارتباط با سرور (' + connHist.length + ')</h3>' +
          '<div class="ev-list" style="max-height:240px;">' + (connHtml || '<div class="ev">هنوز قطعی یا تغییر وضعیت ارتباطی ثبت نشده است.</div>') + '</div>' +
        '</div>' +
        '<div>' +
          '<h3 style="margin:0 0 6px;font-size:14px;">تاریخچه رخدادها و خطاها (' + events.length + ')</h3>' +
          '<div class="ev-list">' + (evHtml || '<div class="ev">هنوز رخدادی ثبت نشده است.</div>') + '</div>' +
        '</div>' +
      '</div>';

    const settingsPaneHtml =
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
      '</div>';

    const otaPaneHtml = isAdmin
      ? ('<div style="background:#eff6ff;border:1px solid #93c5fd;border-radius:10px;padding:10px 12px;margin-bottom:12px;">' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">' +
            '<div style="font-size:12px;font-weight:bold;color:#1e3a8a;">🔄 آپدیت فریمور ESP32 از راه دور (Remote OTA — نگهداری ۵ دقیقه‌ای رله):</div>' +
            '<span class="pill-info" dir="ltr">FW: ' + esc(d.fwVer ? ('v' + d.fwVer) : 'قدیمی') + ' · Free OTA: ' + esc(d.otaFreeKB ? (d.otaFreeKB + ' KB') : '-') + '</span>' +
            '<input id="ota-file-' + esc(id) + '" type="file" accept=".bin" style="max-width:250px;background:#fff;" />' +
            '<button class="btn darkbtn" type="button" data-act="otaup" data-dev="' + esc(id) + '">آپلود فایل .ino.bin و ارسال</button>' +
            (otaInfo ? '<button class="btn" type="button" data-act="otaclear" data-dev="' + esc(id) + '">پاک‌کردن وضعیت</button>' : '') +
          '</div>' +
          '<div id="ota-msg-' + esc(id) + '" style="font-size:11px;font-weight:bold;margin-top:6px;color:' + ((otaInfo && otaInfo.state === 'error') ? '#b91c1c' : ((otaInfo && otaInfo.state === 'done') ? '#15803d' : '#0369a1')) + ';">' +
            (otaInfo
              ? (esc(otaInfo.msg || otaInfo.state) +
                 (otaInfo.pct != null ? (' — ' + esc(otaInfo.pct) + '%') : '') +
                 (otaInfo.fileName ? (' · [' + esc(otaInfo.fileName) + ']') : '') +
                 ((otaInfo.state !== 'done' && otaInfo.state !== 'error' && otaInfo.startedAt) ? (' · سپری‌شده: ' + Math.max(0, Math.round((data.serverTime - otaInfo.startedAt) / 1000)) + 'ثانیه') : ''))
              : 'آماده برای آپدیت بی‌سیم — فقط فایل اصلی برنامه مثل sketch_nov16a.ino.bin (هرگز merged.bin ندهید).') +
          '</div>' +
          '<div style="font-size:10px;color:#1e40af;margin-top:3px;">اگر حجم فایل حدود ۱.۲۷MB است، یک‌بار با کابل USB در Arduino IDE گزینه Partition Scheme را روی <code dir="ltr">Minimal SPIFFS (1.9MB APP with OTA)</code> قرار دهید.</div>' +
        '</div>' +
        renderLocationCard(id, loc, locHistory))
      : '';

    const activePaneHtml =
      subTab === 'miners' ? minersPaneHtml :
      subTab === 'charts' ? chartsPaneHtml :
      subTab === 'settings' ? settingsPaneHtml :
      (subTab === 'ota' && isAdmin) ? otaPaneHtml :
      livePaneHtml;

    const inlineOtaBarHtml = isAdmin
      ? ('<div style="background:#eff6ff;border:1px solid #93c5fd;border-radius:9px;padding:8px 10px;margin-bottom:10px;">' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">' +
            '<strong style="font-size:11.5px;color:#1e3a8a;">🔄 آپدیت از راه دور (OTA):</strong>' +
            '<span class="pill-info" dir="ltr">FW: ' + esc(d.fwVer ? ('v' + d.fwVer) : 'قدیمی/نامشخص') + ' · Free: ' + esc(d.otaFreeKB ? (d.otaFreeKB + ' KB') : '-') + '</span>' +
            '<input id="ota-inline-file-' + esc(id) + '" type="file" accept=".bin" style="max-width:210px;background:#fff;font-size:11px;" />' +
            '<button class="btn darkbtn" type="button" data-act="otaup" data-dev="' + esc(id) + '">آپلود و ارسال .ino.bin</button>' +
            ((Array.isArray(data.otaBinLibrary) && data.otaBinLibrary.length > 0)
              ? '<button class="btn sec" type="button" data-act="otapushlatest" data-dev="' + esc(id) + '">ارسال آخرین فایل کتابخانه</button>'
              : '') +
            ((otaInfo && otaInfo.url)
              ? '<button class="btn warnbtn" type="button" data-act="otaresend" data-dev="' + esc(id) + '">ارسال مجدد</button>'
              : '') +
            (otaInfo ? '<button class="btn" type="button" data-act="otaclear" data-dev="' + esc(id) + '">پاک‌کردن</button>' : '') +
          '</div>' +
          '<div id="ota-inline-msg-' + esc(id) + '" style="font-size:10.5px;font-weight:bold;margin-top:4px;color:' + ((otaInfo && otaInfo.state === 'error') ? '#b91c1c' : ((otaInfo && otaInfo.state === 'done') ? '#15803d' : '#0369a1')) + ';">' +
            (otaInfo
              ? (esc(otaInfo.msg || otaInfo.state) +
                 (otaInfo.pct != null ? (' — ' + esc(otaInfo.pct) + '%') : '') +
                 (otaInfo.fileName ? (' · [' + esc(otaInfo.fileName) + ']') : '') +
                 (otaInfo.sendCount ? (' · تلاش #' + esc(otaInfo.sendCount)) : ''))
              : 'همیشه در دسترس روی همه تب‌ها — برای ارسال گروهی یا کتابخانه فایل‌ها از پنل بالای صفحه استفاده کنید.') +
          '</div>' +
          ((otaInfo && otaInfo.url)
            ? ('<div style="font-size:10px;color:#475569;margin-top:3px;word-break:break-all;" dir="ltr">URL: <code>' + esc(otaInfo.url) + '</code>' +
               (otaInfo.diag && otaInfo.diag.status ? (' · probe: <b>' + esc(otaInfo.diag.status) + '</b>' + (otaInfo.diag.location ? (' → ' + esc(otaInfo.diag.location)) : '')) : '') +
               ' <button class="btn sec" type="button" style="font-size:10px;padding:2px 6px;margin-right:4px;" data-act="otaresendfw" data-dev="' + esc(id) + '">ارسال مجدد با /fw/</button></div>')
            : '') +
          ((otaInfo && String(otaInfo.msg || '').includes('308'))
            ? '<div style="font-size:10.5px;color:#991b1b;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:5px 7px;margin-top:4px;"><b>علت خطای 308:</b> سرور یا پروکسی/فایروال بین باکس و سرور پاسخ <code>308 Permanent Redirect</code> (معمولاً تغییر اجباری از HTTP به HTTPS) برگردانده است. روی دکمه <b>«تست لینک دانلود (عیب‌یابی 308)»</b> در کارت بالای صفحه بزنید یا از دکمه <b>«ارسال مجدد با /fw/»</b> استفاده کنید — نیاز به کابل USB نیست.</div>'
            : '') +
        '</div>')
      : '';

    return '<div class="card">' +
      cardHeaderHtml +
      offBannerHtml +
      inlineOtaBarHtml +
      subTabsHtml +
      activePaneHtml +
    '</div>';
  }).join('');
}

async function postJson(url, body, method, noticeDevId) {
  const res = await fetch(url, {
    method: method || 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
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
  loginInFlight = true;
  authEpoch++;
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const j = await res.json();
    if (!res.ok) {
      loginInFlight = false;
      errEl.textContent = j.error || 'خطا در ورود';
      errEl.style.display = 'block';
      return;
    }
    authEpoch++;
    loginInFlight = false;
    currentUser = j.user;
    document.getElementById('auth-view').style.display = 'none';
    document.getElementById('app-view').style.display = 'block';
    load();
  } catch (err) {
    loginInFlight = false;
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
document.getElementById('guide-tabs').addEventListener('click', function(e) {
  const btn = e.target.closest('button[data-gtab]');
  if (!btn) return;
  const target = btn.getAttribute('data-gtab');
  for (const b of document.querySelectorAll('#guide-tabs .tab-btn')) {
    b.classList.toggle('active', b === btn);
  }
  for (const p of document.querySelectorAll('#user-guide-box .guide-pane')) {
    p.style.display = (p.id === target) ? 'block' : 'none';
  }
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

document.getElementById('root').addEventListener('change', async function(e) {
  const form = e.target && e.target.closest('.prot-cfg-form');
  if (form && e.target.id) {
    const dev = form.getAttribute('data-dev');
    if (dev) {
      if (!dirtyFormCache[dev]) dirtyFormCache[dev] = {};
      dirtyFormCache[dev][e.target.id] = e.target.value;
    }
  }
  const mPhaseSel = e.target.closest('select[data-act="minerphase"]');
  if (mPhaseSel) {
    const dev = mPhaseSel.getAttribute('data-dev');
    const mip = mPhaseSel.getAttribute('data-ip');
    const phase = mPhaseSel.value;
    if (lastData) {
      if (!lastData.minerMetaByDevice) lastData.minerMetaByDevice = {};
      if (!lastData.minerMetaByDevice[dev]) lastData.minerMetaByDevice[dev] = {};
      lastData.minerMetaByDevice[dev][mip] = Object.assign({}, lastData.minerMetaByDevice[dev][mip] || {}, { phase });
    }
    await postJson('/api/miner-meta', { deviceId: dev, ip: mip, phase });
    renderApp();
    return;
  }
  const mWattInp = e.target.closest('input[data-act="minerwatt"]');
  if (mWattInp) {
    const dev = mWattInp.getAttribute('data-dev');
    const mip = mWattInp.getAttribute('data-ip');
    const rawW = Number(mWattInp.value || 0);
    const manualWatt = Number.isFinite(rawW) && rawW >= 0 ? Math.min(15000, Math.round(rawW)) : 0;
    if (lastData) {
      if (!lastData.minerMetaByDevice) lastData.minerMetaByDevice = {};
      if (!lastData.minerMetaByDevice[dev]) lastData.minerMetaByDevice[dev] = {};
      lastData.minerMetaByDevice[dev][mip] = Object.assign({}, lastData.minerMetaByDevice[dev][mip] || {}, { manualWatt });
    }
    await postJson('/api/miner-meta', { deviceId: dev, ip: mip, manualWatt });
    renderApp();
    return;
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

document.getElementById('fleet-switcher-bar').addEventListener('click', function(e) {
  const btn = e.target.closest('button[data-select-dev]');
  if (!btn) return;
  selectedDeviceFilter = btn.getAttribute('data-select-dev') || 'ALL';
  renderApp();
});

document.getElementById('root').addEventListener('click', async function(e) {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.getAttribute('data-act');
  const dev = btn.getAttribute('data-dev');
  if (act === 'range') {
    selectedRangeMin = Number(btn.getAttribute('data-val') || 0);
    renderApp();
  } else if (act === 'boxsubtab') {
    boxSubTabByDev[dev] = btn.getAttribute('data-sub') || 'live';
    renderApp();
  } else if (act === 'editlabel') {
    editingLabelDev[dev] = true;
    renderApp();
  } else if (act === 'cancellabel') {
    delete editingLabelDev[dev];
    renderApp();
  } else if (act === 'savelabel') {
    const inp = document.getElementById('label-inp-' + dev);
    const label = inp ? inp.value.trim() : '';
    const r = await fetch('/api/admin/devices/label', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: dev, label })
    });
    if (r.ok) {
      delete editingLabelDev[dev];
      if (lastData && lastData.devices && lastData.devices[dev]) lastData.devices[dev].label = label;
      renderApp();
      setTimeout(load, 250);
    }
  } else if (act === 'askdeldev') {
    confirmDeleteDev[dev] = true;
    renderApp();
  } else if (act === 'canceldeldev') {
    delete confirmDeleteDev[dev];
    renderApp();
  } else if (act === 'confirmdeldev') {
    const r = await fetch('/api/admin/devices/' + encodeURIComponent(dev) + '?deleteUser=1', { method: 'DELETE' });
    delete confirmDeleteDev[dev];
    if (r.ok) {
      if (selectedDeviceFilter === dev) selectedDeviceFilter = 'ALL';
      if (lastData && lastData.devices) delete lastData.devices[dev];
      renderApp();
      setTimeout(load, 250);
    }
  } else if (act === 'relay') {
    postJson('/api/relay', { deviceId: dev, state: btn.getAttribute('data-val') === '1' }, 'POST', dev);
  } else if (act === 'relaytest') {
    postJson('/api/relay', { deviceId: dev, mode: 'test_60s' }, 'POST', dev);
  } else if (act === 'otaup') {
    const fiInline = document.getElementById('ota-inline-file-' + dev);
    const fiTab = document.getElementById('ota-file-' + dev);
    const fi = (fiInline && fiInline.files && fiInline.files[0]) ? fiInline : fiTab;
    const msgEl = document.getElementById('ota-msg-' + dev) || document.getElementById('ota-inline-msg-' + dev);
    const msgInline = document.getElementById('ota-inline-msg-' + dev);
    const setMsg = (txt, col) => {
      if (msgEl) { msgEl.style.color = col; msgEl.textContent = txt; }
      if (msgInline) { msgInline.style.color = col; msgInline.textContent = txt; }
    };
    if (!fi || !fi.files || !fi.files[0]) {
      setMsg('لطفاً ابتدا فایل اصلی .ino.bin را انتخاب کنید', '#b91c1c');
      return;
    }
    const file = fi.files[0];
    if (/(merged|bootloader|partitions|boot_app0|_flashed)/i.test(file.name)) {
      setMsg('فایل اشتباه است (' + file.name + ')! فقط فایل اصلی برنامه مثل sketch_nov16a.ino.bin را انتخاب کنید.', '#b91c1c');
      return;
    }
    if (file.size < 100000 || file.size > 2000000) {
      setMsg('حجم فایل (' + Math.round(file.size / 1024) + ' KB) برای OTA نامعتبر است! نباید کمتر از ۱۰۰KB یا بیشتر از ۲MB باشد.', '#b91c1c');
      return;
    }
    setMsg('در حال آپلود فایل ' + file.name + ' (' + Math.round(file.size / 1024) + ' KB) به سرور...', '#0369a1');
    try {
      const q = '?deviceId=' + encodeURIComponent(dev) +
        '&autoResend=' + (fleetOtaAutoResend ? '1' : '0') +
        '&skipFreeCheck=' + (fleetOtaSkipFree ? '1' : '0') +
        '&legacyPlain=' + (fleetOtaLegacyPlain ? '1' : '0') +
        '&plainFw=' + (fleetOtaPlainFw ? '1' : '0') +
        (fleetOtaBaseUrl ? ('&baseUrl=' + encodeURIComponent(fleetOtaBaseUrl)) : '');
      const upRes = await fetch('/api/ota/upload' + q, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-OTA-Dev-Id': dev,
          'X-OTA-Filename': encodeURIComponent(file.name)
        },
        body: file
      });
      const uj = await upRes.json();
      if (!upRes.ok) {
        setMsg(uj.error || 'خطا در آپلود OTA', '#b91c1c');
      } else {
        setMsg(uj.offlineWarning ? uj.warning : ('فایل در کتابخانه سرور ذخیره و ارسال شد' + (uj.diag && uj.diag.fallbackUsed ? ' (لینک مستقیم جایگزین برای عبور از 308 انتخاب شد ✅)' : '!') + ' منتظر دانلود و ریستارت ESP32...'), uj.offlineWarning ? '#b45309' : '#15803d');
        setTimeout(load, 800);
      }
    } catch (err) {
      setMsg('خطای شبکه هنگام آپلود', '#b91c1c');
    }
  } else if (act === 'otaresend' || act === 'otaresendfw') {
    const r = await fetch('/api/ota/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: dev,
        usePlainFwPath: act === 'otaresendfw' ? true : fleetOtaPlainFw,
        baseUrl: fleetOtaBaseUrl
      })
    });
    const j = await r.json().catch(() => ({}));
    const msgInline = document.getElementById('ota-inline-msg-' + dev);
    if (msgInline) {
      msgInline.style.color = r.ok ? '#15803d' : '#b91c1c';
      msgInline.textContent = r.ok ? ('دستور دانلود OTA مجدداً ارسال شد ✅ ' + (j.url || '')) : (j.error || 'خطا در ارسال مجدد');
    }
    setTimeout(load, 600);
  } else if (act === 'otapushlatest') {
    const lib = (lastData && Array.isArray(lastData.otaBinLibrary)) ? lastData.otaBinLibrary : [];
    if (!lib.length) return;
    const r = await fetch('/api/ota/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        libraryId: lib[0].id,
        deviceId: dev,
        skipFreeCheck: fleetOtaSkipFree,
        autoResend: fleetOtaAutoResend,
        legacyPlain: fleetOtaLegacyPlain,
        usePlainFwPath: fleetOtaPlainFw,
        baseUrl: fleetOtaBaseUrl
      })
    });
    const j = await r.json().catch(() => ({}));
    const msgInline = document.getElementById('ota-inline-msg-' + dev);
    if (msgInline) {
      msgInline.style.color = r.ok ? '#15803d' : '#b91c1c';
      msgInline.textContent = r.ok ? ('آخرین فایل کتابخانه (' + lib[0].fileName + ') ارسال شد ✅') : (j.error || 'خطا در ارسال');
    }
    setTimeout(load, 600);
  } else if (act === 'otaclear') {
    await postJson('/api/ota/clear', { deviceId: dev });
    if (lastData && lastData.otaStatusByDevice) delete lastData.otaStatusByDevice[dev];
    renderApp();
  } else if (act === 'calmanual') {
    const phEl = document.getElementById('cal-phase-' + dev);
    const vEl = document.getElementById('cal-v-' + dev);
    const msgEl = document.getElementById('cal-msg-' + dev);
    const calPhase = Number(phEl ? phEl.value : 0);
    const calTargetV = Number(vEl ? vEl.value : 0);
    if (!Number.isFinite(calTargetV) || calTargetV < 100 || calTargetV > 280) {
      if (msgEl) { msgEl.style.color = '#b91c1c'; msgEl.textContent = 'ولتاژ دقیق مولتی‌متر باید بین ۱۰۰ تا ۲۸۰ ولت باشد!'; }
      return;
    }
    await postJson('/api/config', { deviceId: dev, config: { calPhase, calTargetV } }, 'POST', dev);
    if (msgEl) { msgEl.style.color = '#15803d'; msgEl.textContent = 'دستور کالیبراسیون دستی (' + calTargetV + 'V) ارسال شد ✅'; }
  } else if (act === 'calminer') {
    const phEl = document.getElementById('cal-phase-' + dev);
    const mEl = document.getElementById('cal-miner-' + dev);
    const msgEl = document.getElementById('cal-msg-' + dev);
    if (!mEl || !mEl.value) {
      if (msgEl) { msgEl.style.color = '#b91c1c'; msgEl.textContent = 'ابتدا یک ماینر انتخاب کنید'; }
      return;
    }
    const opt = mEl.options[mEl.selectedIndex];
    const vin = Number(opt ? opt.getAttribute('data-vin') : 0);
    const src = opt ? (opt.getAttribute('data-src') || '') : '';
    if (src !== 'psu' || vin <= 100) {
      if (msgEl) { msgEl.style.color = '#b91c1c'; msgEl.textContent = 'این ماینر سنسور ولتاژ واقعی PSU ندارد (فقط عدد ESP برمی‌گردد) — لطفاً با مولتی‌متر دستی کالیبره کنید.'; }
      return;
    }
    const calPhase = Number(phEl ? phEl.value : 0);
    await postJson('/api/config', { deviceId: dev, config: { calPhase, calTargetV: vin } }, 'POST', dev);
    if (msgEl) { msgEl.style.color = '#15803d'; msgEl.textContent = 'کالیبراسیون از روی ولتاژ PSU ماینر ' + mEl.value + ' (' + vin + 'V) ارسال شد ✅'; }
  } else if (act === 'calreset') {
    const msgEl = document.getElementById('cal-msg-' + dev);
    await postJson('/api/config', { deviceId: dev, config: { calReset: true } }, 'POST', dev);
    if (msgEl) { msgEl.style.color = '#0369a1'; msgEl.textContent = 'بازگشت ضریب ولتاژ به پیش‌فرض ارسال شد ✅'; }
  } else if (act === 'phase') {
    const val = Number(btn.getAttribute('data-val'));
    if (lastData && lastData.devices && lastData.devices[dev]) {
      lastData.devices[dev].phaseCount = val;
      renderApp();
    }
    postJson('/api/config', { deviceId: dev, config: { phaseCount: val } });
  } else if (act === 'scan') {
    if (lastData && lastData.lastScanInfoByDevice) {
      lastData.lastScanInfoByDevice[dev] = Object.assign({}, lastData.lastScanInfoByDevice[dev] || {}, { running: true, pct: 1, ts: Date.now() });
      renderApp();
    }
    postJson('/api/miner', { deviceId: dev, action: 'scan' });
  } else if (act === 'saveminertargets') {
    const mtEl = document.getElementById('miner-targets-' + dev);
    const mtMsg = document.getElementById('mt-msg-' + dev);
    const val = mtEl ? mtEl.value.trim() : '';
    if (lastData && lastData.devices && lastData.devices[dev]) {
      if (!lastData.devices[dev].prot) lastData.devices[dev].prot = {};
      lastData.devices[dev].prot.minTargets = val;
    }
    if (lastData && lastData.lastScanInfoByDevice) {
      lastData.lastScanInfoByDevice[dev] = Object.assign({}, lastData.lastScanInfoByDevice[dev] || {}, { running: true, pct: 1, ts: Date.now() });
    }
    await postJson('/api/config', { deviceId: dev, config: { minerTargets: val } }, 'POST', dev);
    await postJson('/api/miner', { deviceId: dev, action: 'scan' }, 'POST', dev);
    if (mtMsg) { mtMsg.style.color = '#15803d'; mtMsg.textContent = val ? ('لیست هدف (' + val + ') ذخیره و اسکن فوری آغاز شد ✅') : 'حالت خودکار فعال و اسکن فوری آغاز شد ✅'; }
    renderApp();
  } else if (act === 'unlock') {
    postJson('/api/config', { deviceId: dev, config: { unlock: true } });
  } else if (act === 'reboot') {
    postJson('/api/config', { deviceId: dev, config: { reboot: true, otaHold: true, otaHoldSec: 300 } }, 'POST', dev);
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
  if (e.target && e.target.id === 'fw-archive-form') {
    e.preventDefault();
    const verEl = document.getElementById('fwa-ver');
    const notesEl = document.getElementById('fwa-notes');
    const fileEl = document.getElementById('fwa-file');
    const msgEl = document.getElementById('fwa-msg');
    const file = fileEl && fileEl.files && fileEl.files[0];
    if (!file) { if (msgEl) { msgEl.style.color = '#b91c1c'; msgEl.textContent = 'ابتدا فایل کد را انتخاب کنید'; } return; }
    const text = await file.text();
    const res = await fetch('/api/admin/firmware-archive', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: verEl.value.trim(), notes: notesEl.value.trim(), fileName: file.name, content: text })
    });
    const j = await res.json();
    if (res.ok) {
      if (msgEl) { msgEl.style.color = '#15803d'; msgEl.textContent = 'نسخه با موفقیت در آرشیو سرور ذخیره شد ✅'; }
      setTimeout(load, 300);
    } else if (msgEl) {
      msgEl.style.color = '#b91c1c';
      msgEl.textContent = j.error || 'خطا در ذخیره آرشیو';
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
  } else if (uact === 'resetpass') {
    const r = await fetch('/api/admin/users/' + encodeURIComponent(uname) + '/reset-pass', { method: 'POST' });
    const msgEl = document.getElementById('users-panel-msg');
    if (r.ok) {
      if (msgEl) { msgEl.style.color = '#15803d'; msgEl.textContent = 'رمز کاربر «' + uname + '» به silentsho بازنشانی شد ✅'; }
      setTimeout(load, 300);
    } else if (msgEl) {
      msgEl.style.color = '#b91c1c';
      msgEl.textContent = 'خطا در بازنشانی رمز عبور';
    }
  } else if (uact === 'deluser') {
    await fetch('/api/admin/users/' + encodeURIComponent(uname), { method: 'DELETE', credentials: 'same-origin' });
    setTimeout(load, 300);
  } else if (uact === 'delfwarch') {
    const id = btn.getAttribute('data-id');
    if (id) {
      await fetch('/api/admin/firmware-archive/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'same-origin' });
      setTimeout(load, 300);
    }
  }
});

// ================= کنترل‌کننده‌های پنل دائمی آپدیت ناوگان (Fleet & Library OTA) =================
const fleetOtaBarEl = document.getElementById('fleet-ota-bar');
if (fleetOtaBarEl) {
  fleetOtaBarEl.addEventListener('change', function(e) {
    const t = e.target;
    if (!t) return;
    if (t.hasAttribute('data-fota-chk')) {
      fleetOtaSelected[t.getAttribute('data-fota-chk')] = Boolean(t.checked);
      renderApp();
    } else if (t.id === 'fota-opt-auto') {
      fleetOtaAutoResend = Boolean(t.checked);
    } else if (t.id === 'fota-opt-skipfree') {
      fleetOtaSkipFree = Boolean(t.checked);
    } else if (t.id === 'fota-opt-legacy') {
      fleetOtaLegacyPlain = Boolean(t.checked);
    } else if (t.id === 'fota-opt-plainfw') {
      fleetOtaPlainFw = Boolean(t.checked);
    } else if (t.id === 'fleet-ota-base') {
      fleetOtaBaseUrl = String(t.value || '').trim();
    }
  });
  fleetOtaBarEl.addEventListener('input', function(e) {
    if (e.target && e.target.id === 'fleet-ota-base') {
      fleetOtaBaseUrl = String(e.target.value || '').trim();
    }
  });
  fleetOtaBarEl.addEventListener('click', async function(e) {
    const selBtn = e.target.closest('button[data-fota-sel]');
    if (selBtn && lastData && lastData.devices) {
      const mode = selBtn.getAttribute('data-fota-sel');
      const srvNow = lastData.serverTime || Date.now();
      for (const id of Object.keys(lastData.devices)) {
        const d = lastData.devices[id] || {};
        const isOn = (d.status !== 'offline') && Boolean(d.lastSeen && (srvNow - d.lastSeen < 18000));
        if (mode === 'all') fleetOtaSelected[id] = true;
        else if (mode === 'none') fleetOtaSelected[id] = false;
        else if (mode === 'online') fleetOtaSelected[id] = isOn;
        else if (mode === 'legacy') fleetOtaSelected[id] = !d.fwVer || String(d.fwVer).localeCompare('9.13', undefined, { numeric: true }) < 0;
      }
      renderApp();
      return;
    }
    if (e.target && e.target.id === 'fleet-ota-save-cfg-btn') {
      const baseEl = document.getElementById('fleet-ota-base');
      if (baseEl) fleetOtaBaseUrl = String(baseEl.value || '').trim();
      const r = await fetch('/api/ota/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicBaseUrl: fleetOtaBaseUrl, usePlainFwPath: fleetOtaPlainFw })
      });
      const j = await r.json().catch(() => ({}));
      fleetOtaStatusColor = r.ok ? '#15803d' : '#b91c1c';
      fleetOtaStatusMsg = r.ok ? 'تنظیمات Base URL / مسیر دانلود روی سرور ذخیره شد ✅' : (j.error || 'خطا در ذخیره');
      renderApp();
      setTimeout(load, 400);
      return;
    }
    if (e.target && e.target.id === 'fleet-ota-diag-btn') {
      fleetOtaStatusColor = '#0369a1';
      fleetOtaStatusMsg = 'در حال تست تمام مسیرهای دانلود OTA روی سرور...';
      fleetOtaDiagHtml = '';
      renderApp();
      const r = await fetch('/api/ota/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: fleetOtaBaseUrl })
      });
      const j = await r.json().catch(() => ({}));
      if (j && Array.isArray(j.candidates) && j.candidates.length) {
        fleetOtaStatusColor = j.ok ? '#15803d' : '#b91c1c';
        fleetOtaStatusMsg = j.summary || 'تست انجام شد.';
        fleetOtaDiagHtml =
          '<div style="font-weight:bold;margin-bottom:5px;">نتیجه تست دانلود <code dir="ltr">' + esc(j.fileName || '') + '</code> (پروکسی proto: <code dir="ltr">' + esc(j.forwardedProto || 'none') + '</code> · host: <code dir="ltr">' + esc(j.reqHost || '-') + '</code>):</div>' +
          '<table style="font-size:10.5px;"><thead><tr><th>مسیر</th><th>آدرس URL</th><th>کد HTTP</th><th>نتیجه / ریدایرکت</th></tr></thead><tbody>' +
          j.candidates.map(c =>
            '<tr><td dir="ltr" style="font-family:monospace;">' + esc(c.label) + '</td>' +
            '<td dir="ltr" style="font-family:monospace;word-break:break-all;">' + esc(c.url) + '</td>' +
            '<td dir="ltr"><b>' + esc(c.status || 'ERR') + '</b></td>' +
            '<td dir="ltr" style="color:' + (c.ok ? '#15803d' : '#b91c1c') + ';">' + esc(c.ok ? ('200 OK · 0xE9 (' + Math.round((c.contentLength || 0) / 1024) + 'KB)') : (c.location ? ('→ ' + c.location) : (c.error || 'FAIL'))) + '</td></tr>'
          ).join('') +
          '</tbody></table>';
      } else {
        fleetOtaStatusColor = '#b45309';
        fleetOtaStatusMsg = (j && j.error) || 'خطا در اجرای تست';
      }
      renderApp();
      return;
    }
    if (e.target && e.target.id === 'fleet-ota-resend-all-btn') {
      const r = await fetch('/api/ota/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allQueued: true, usePlainFwPath: fleetOtaPlainFw, baseUrl: fleetOtaBaseUrl })
      });
      const j = await r.json().catch(() => ({}));
      fleetOtaStatusColor = r.ok ? '#15803d' : '#b91c1c';
      fleetOtaStatusMsg = r.ok ? ('تعداد ' + (j.resent || 0) + ' دستور OTA مجدداً ارسال شد ✅') : (j.error || 'خطا در ارسال مجدد');
      renderApp();
      setTimeout(load, 500);
      return;
    }
    if (e.target && e.target.id === 'fleet-ota-send-btn') {
      const fi = document.getElementById('fleet-ota-file');
      const hintEl = document.getElementById('fleet-ota-hint');
      const baseEl = document.getElementById('fleet-ota-base');
      if (baseEl) fleetOtaBaseUrl = String(baseEl.value || '').trim();
      const targetIds = Object.keys(fleetOtaSelected).filter(id => fleetOtaSelected[id]);
      if (!targetIds.length) {
        fleetOtaStatusColor = '#b91c1c';
        fleetOtaStatusMsg = 'ابتدا حداقل یک باکس را تیک بزنید (یا روی «انتخاب همه» بزنید).';
        renderApp();
        return;
      }
      if (!fi || !fi.files || !fi.files[0]) {
        fleetOtaStatusColor = '#b91c1c';
        fleetOtaStatusMsg = 'ابتدا فایل اصلی .ino.bin را انتخاب کنید.';
        renderApp();
        return;
      }
      const file = fi.files[0];
      if (/(merged|bootloader|partitions|boot_app0|_flashed)/i.test(file.name)) {
        fleetOtaStatusColor = '#b91c1c';
        fleetOtaStatusMsg = 'فایل اشتباه است (' + file.name + ')! فقط .ino.bin اصلی مجاز است.';
        renderApp();
        return;
      }
      fleetOtaStatusColor = '#0369a1';
      fleetOtaStatusMsg = 'در حال آپلود و ارسال ' + file.name + ' به ' + targetIds.length + ' باکس...';
      const q = '?deviceIds=' + encodeURIComponent(targetIds.join(',')) +
        '&autoResend=' + (fleetOtaAutoResend ? '1' : '0') +
        '&skipFreeCheck=' + (fleetOtaSkipFree ? '1' : '0') +
        '&legacyPlain=' + (fleetOtaLegacyPlain ? '1' : '0') +
        '&plainFw=' + (fleetOtaPlainFw ? '1' : '0') +
        (hintEl && hintEl.value.trim() ? ('&fwHint=' + encodeURIComponent(hintEl.value.trim())) : '') +
        (fleetOtaBaseUrl ? ('&baseUrl=' + encodeURIComponent(fleetOtaBaseUrl)) : '');
      try {
        const upRes = await fetch('/api/ota/upload' + q, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-OTA-Filename': encodeURIComponent(file.name)
          },
          body: file
        });
        const uj = await upRes.json().catch(() => ({}));
        if (!upRes.ok) {
          fleetOtaStatusColor = '#b91c1c';
          fleetOtaStatusMsg = uj.error || 'خطا در آپلود OTA';
        } else {
          fleetOtaStatusColor = (uj.diag && uj.diag.ok === false) ? '#b45309' : '#15803d';
          fleetOtaStatusMsg = 'فایل در کتابخانه ذخیره و برای ' + (uj.queuedCount || 0) + ' باکس صف شد' + (uj.skippedCount ? (' (' + uj.skippedCount + ' رد شد)') : '') + (uj.diag && uj.diag.fallbackUsed ? ' [لینک مستقیم ضد-308 انتخاب شد ✅]' : '') + (uj.url ? (' · ' + uj.url) : '');
        }
      } catch (err) {
        fleetOtaStatusColor = '#b91c1c';
        fleetOtaStatusMsg = 'خطای شبکه هنگام آپلود';
      }
      setTimeout(load, 600);
      renderApp();
      return;
    }
    const pushSelBtn = e.target.closest('button[data-fota-push-lib]');
    const pushAllBtn = e.target.closest('button[data-fota-push-all]');
    if (pushSelBtn || pushAllBtn) {
      const libId = (pushSelBtn || pushAllBtn).getAttribute(pushSelBtn ? 'data-fota-push-lib' : 'data-fota-push-all');
      const targetIds = Object.keys(fleetOtaSelected).filter(id => fleetOtaSelected[id]);
      if (pushSelBtn && !targetIds.length) {
        fleetOtaStatusColor = '#b91c1c';
        fleetOtaStatusMsg = 'ابتدا حداقل یک باکس را انتخاب کنید یا دکمه «ارسال به همه» را بزنید.';
        renderApp();
        return;
      }
      const r = await fetch('/api/ota/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          libraryId: libId,
          target: pushAllBtn ? 'ALL' : undefined,
          deviceIds: pushAllBtn ? undefined : targetIds,
          skipFreeCheck: fleetOtaSkipFree,
          autoResend: fleetOtaAutoResend,
          legacyPlain: fleetOtaLegacyPlain,
          usePlainFwPath: fleetOtaPlainFw,
          baseUrl: fleetOtaBaseUrl
        })
      });
      const j = await r.json().catch(() => ({}));
      fleetOtaStatusColor = r.ok ? ((j.diag && j.diag.ok === false) ? '#b45309' : '#15803d') : '#b91c1c';
      fleetOtaStatusMsg = r.ok ? ('ارسال شد: ' + (j.queuedCount || 0) + ' باکس در صف' + (j.skippedCount ? (' · ' + j.skippedCount + ' رد شد') : '') + (j.diag && j.diag.fallbackUsed ? ' [ضد-308 ✅]' : '') + (j.url ? (' · ' + j.url) : '')) : (j.error || 'خطا در ارسال');
      renderApp();
      setTimeout(load, 500);
      return;
    }
    const delLibBtn = e.target.closest('button[data-fota-del-lib]');
    if (delLibBtn) {
      const libId = delLibBtn.getAttribute('data-fota-del-lib');
      await fetch('/api/ota/library/' + encodeURIComponent(libId), { method: 'DELETE', credentials: 'same-origin' });
      fleetOtaStatusColor = '#475569';
      fleetOtaStatusMsg = 'فایل از کتابخانه سرور حذف شد.';
      setTimeout(load, 300);
      return;
    }
  });
}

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
  if (loginInFlight) return;
  const reqEpoch = authEpoch;
  try {
    const res = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' });
    if (reqEpoch !== authEpoch || loginInFlight) return;
    if (res.status === 401) {
      currentUser = null;
      document.getElementById('app-view').style.display = 'none';
      document.getElementById('auth-view').style.display = 'block';
      return;
    }
    const json = await res.json();
    if (reqEpoch !== authEpoch || loginInFlight) return;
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

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
load();
setInterval(load, 3000);
</script>
</body>
</html>`;
}

export function buildCustomerAppHtml(): string {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#09101d" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="سایلنت شو" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="icon" type="image/png" href="/pwa-192.png" />
  <title>سایلنت شو — اپلیکیشن مشتری</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #070d18;
      --surface: #0f172a;
      --card: #131e33;
      --card-hi: #192742;
      --line: rgba(148, 163, 184, 0.16);
      --line-hi: rgba(148, 163, 184, 0.28);
      --txt: #f1f5f9;
      --muted: #94a3b8;
      --sky: #38bdf8;
      --sky-d: #0284c7;
      --ok: #10b981;
      --ok-t: #6ee7b7;
      --warn: #f59e0b;
      --warn-t: #fcd34d;
      --err: #f43f5e;
      --err-t: #fda4af;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; background: var(--bg); color: var(--txt); }
    body {
      font-family: 'Vazirmatn', 'Vazir', Tahoma, system-ui, sans-serif;
      min-height: 100dvh;
      padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px));
      overflow-x: hidden;
    }
    .mono { font-family: 'JetBrains Mono', ui-monospace, monospace; }
    .hdr-wrap {
      position: sticky; top: 0; z-index: 30;
      background: rgba(9, 16, 29, 0.94);
      backdrop-filter: blur(14px);
      border-bottom: 1px solid var(--line);
    }
    .hdr {
      max-width: 720px; margin: 0 auto;
      padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px;
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
    .brand img { width: 34px; height: 34px; border-radius: 9px; flex-shrink: 0; border: 1px solid var(--line-hi); }
    .brand-t { font-size: 14px; font-weight: 800; color: var(--txt); white-space: nowrap; line-height: 1.25; }
    .brand-s { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 150px; }
    .hdr-r { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
    .dot { width: 9px; height: 9px; border-radius: 99px; display: inline-block; flex-shrink: 0; }
    .dot.on { background: var(--ok); box-shadow: 0 0 8px rgba(16, 185, 129, 0.75); }
    .dot.off { background: var(--err); box-shadow: 0 0 8px rgba(244, 63, 94, 0.75); }
    .icon-btn {
      width: 34px; height: 34px; border-radius: 10px; border: 1px solid var(--line);
      background: var(--card); color: var(--txt); display: inline-flex; align-items: center; justify-content: center;
      cursor: pointer; padding: 0; flex-shrink: 0;
    }
    .icon-btn:active { transform: scale(0.95); }
    .wrap { max-width: 720px; margin: 0 auto; padding: 12px 12px 18px; }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 14px;
      margin-bottom: 12px;
    }
    .card-ok { border-color: rgba(16, 185, 129, 0.42); background: linear-gradient(155deg, rgba(6, 78, 59, 0.45), var(--card) 58%); }
    .card-warn { border-color: rgba(245, 158, 11, 0.45); background: linear-gradient(155deg, rgba(120, 53, 15, 0.35), var(--card) 60%); }
    .card-err { border-color: rgba(244, 63, 94, 0.5); background: linear-gradient(155deg, rgba(136, 19, 55, 0.42), var(--card) 60%); }
    .card-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
    .h2 { margin: 0; font-size: 13.5px; font-weight: 800; color: #e2e8f0; display: flex; align-items: center; gap: 6px; }
    .hero-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .hero-state { font-size: 26px; font-weight: 800; margin: 6px 0 4px; letter-spacing: -0.2px; }
    .hero-meta { font-size: 11px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px 10px; margin-bottom: 12px; align-items: center; }
    .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
    .grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .grid4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; }
    @media (max-width: 440px) { .grid4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .tile {
      background: rgba(9, 16, 29, 0.68);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 10px 8px;
      text-align: center;
      min-width: 0;
    }
    .tile.bad { border-color: rgba(244, 63, 94, 0.55); background: rgba(136, 19, 55, 0.25); }
    .tile.ok { border-color: rgba(16, 185, 129, 0.38); }
    .tk { font-size: 10.5px; color: var(--muted); margin-bottom: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .tv { font-size: 17px; font-weight: 800; color: var(--txt); font-variant-numeric: tabular-nums; direction: ltr; line-height: 1.2; }
    .tv.sm { font-size: 13.5px; }
    .tsub { font-size: 9.5px; color: #64748b; direction: ltr; margin-top: 2px; font-family: 'JetBrains Mono', monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .btn {
      border: 0; border-radius: 11px; padding: 11px 12px;
      font-family: inherit; font-size: 12.5px; font-weight: 700;
      cursor: pointer; transition: opacity .15s, transform .08s, background .15s;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      width: 100%; text-decoration: none; white-space: nowrap;
    }
    .btn:active { transform: scale(0.98); }
    .btn:disabled { opacity: 0.42; cursor: not-allowed; }
    .b-ok { background: #10b981; color: #022c22; }
    .b-err { background: #e11d48; color: #fff; }
    .b-sky { background: #0284c7; color: #fff; }
    .b-warn { background: #d97706; color: #fff; }
    .b-sec { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; }
    .b-ghost { background: transparent; color: var(--sky); border: 1px solid rgba(56, 189, 248, 0.35); }
    .b-sm { padding: 7px 10px; font-size: 11.5px; border-radius: 9px; }
    .b-auto { width: auto; flex: 0 0 auto; }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > * { flex: 1; min-width: 0; }
    .inp, .sel {
      width: 100%; padding: 9px 11px; border-radius: 10px;
      border: 1px solid #334155; background: #09101d; color: var(--txt);
      font-family: inherit; font-size: 12.5px; outline: none;
    }
    .inp:focus, .sel:focus { border-color: var(--sky); }
    .sel.hdr-sel { width: auto; max-width: 138px; padding: 6px 8px; font-size: 11px; font-weight: 600; }
    .lbl { display: block; font-size: 11px; color: #cbd5e1; margin: 8px 0 4px; font-weight: 600; }
    .badge {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 8px; border-radius: 7px; font-size: 10.5px; font-weight: 700; white-space: nowrap;
    }
    .bg-ok { background: rgba(16, 185, 129, 0.16); color: var(--ok-t); border: 1px solid rgba(52, 211, 153, 0.35); }
    .bg-err { background: rgba(244, 63, 94, 0.16); color: var(--err-t); border: 1px solid rgba(244, 63, 94, 0.35); }
    .bg-warn { background: rgba(245, 158, 11, 0.16); color: var(--warn-t); border: 1px solid rgba(245, 158, 11, 0.38); }
    .bg-sky { background: rgba(56, 189, 248, 0.15); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.35); }
    .bg-mut { background: rgba(148, 163, 184, 0.12); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.25); }
    .notice {
      padding: 10px 12px; border-radius: 11px; font-size: 11.5px; line-height: 1.7; margin-bottom: 10px;
      background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.3); color: #e0f2fe;
    }
    .notice.warn { background: rgba(245, 158, 11, 0.12); border-color: rgba(245, 158, 11, 0.4); color: #fef3c7; }
    .notice.err { background: rgba(244, 63, 94, 0.13); border-color: rgba(244, 63, 94, 0.45); color: #ffe4e6; }
    .notice.ok { background: rgba(16, 185, 129, 0.13); border-color: rgba(52, 211, 153, 0.42); color: #d1fae5; }
    .chips { display: flex; flex-wrap: nowrap; gap: 6px; overflow-x: auto; padding-bottom: 2px; }
    .chip {
      border: 1px solid var(--line-hi); background: #0f172a; color: #cbd5e1;
      border-radius: 9px; padding: 6px 11px; font-family: inherit; font-size: 11.5px; font-weight: 700;
      cursor: pointer; white-space: nowrap; flex: 0 0 auto;
    }
    .chip.active { background: #0284c7; border-color: #38bdf8; color: #fff; }
    .miner-card {
      background: rgba(9, 16, 29, 0.72);
      border: 1px solid var(--line);
      border-radius: 14px; padding: 12px; margin-bottom: 10px;
    }
    .miner-card.has-err { border-color: rgba(244, 63, 94, 0.45); }
    .meta-bar {
      display: grid; grid-template-columns: 1fr 1fr auto; gap: 6px; align-items: end;
      margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--line);
    }
    .sched-item {
      background: rgba(9, 16, 29, 0.7); border: 1px solid var(--line); border-radius: 12px;
      padding: 10px; margin-bottom: 8px;
    }
    .day-chk {
      display: inline-flex; align-items: center; justify-content: center; gap: 3px;
      padding: 5px 8px; border-radius: 8px; border: 1px solid var(--line-hi);
      background: #09101d; font-size: 11px; cursor: pointer; user-select: none;
    }
    .day-chk input { margin: 0; accent-color: var(--sky); }
    .chart-box {
      background: rgba(9, 16, 29, 0.72); border: 1px solid var(--line); border-radius: 12px;
      padding: 10px; margin-bottom: 10px;
    }
    .chart-box svg { width: 100%; height: auto; display: block; }
    .log-row {
      display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;
      padding: 7px 0; border-bottom: 1px solid rgba(148, 163, 184, 0.12); font-size: 11.5px; line-height: 1.55;
    }
    .log-row:last-child { border-bottom: 0; }
    .ble-log {
      font-family: 'JetBrains Mono', monospace; font-size: 11px; line-height: 1.55;
      background: #050a14; border: 1px solid #1e293b; border-radius: 10px;
      padding: 9px 10px; max-height: 135px; overflow-y: auto; direction: ltr; text-align: left; color: #a5f3fc;
      margin-top: 8px; white-space: pre-wrap; word-break: break-word;
    }
    .ble-dash-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; margin: 10px 0; }
    .ble-tile { background: rgba(9, 16, 29, 0.78); border: 1px solid var(--line); border-radius: 11px; padding: 8px 10px; }
    .ble-tile-k { font-size: 10px; color: var(--muted); }
    .ble-tile-v { font-size: 14px; font-weight: 800; margin-top: 2px; font-family: 'JetBrains Mono', monospace; direction: ltr; text-align: right; }
    .ble-tile-s { font-size: 9.5px; color: var(--muted); margin-top: 1px; direction: ltr; text-align: right; font-family: 'JetBrains Mono', monospace; }
    .ble-subbox { background: rgba(9, 16, 29, 0.55); border: 1px solid var(--line); border-radius: 11px; padding: 10px; margin-top: 9px; }
    .ble-subbox-t { font-size: 11.5px; font-weight: 800; color: #e2e8f0; margin-bottom: 7px; }
    .ble-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-bottom: 7px; }
    .ble-miner-row { background: #09101d; border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; margin-top: 5px; font-size: 11px; direction: ltr; text-align: left; font-family: 'JetBrains Mono', monospace; }
    .bnav-wrap {
      position: fixed; bottom: 0; left: 0; right: 0; z-index: 40;
      background: rgba(9, 16, 29, 0.96);
      backdrop-filter: blur(14px);
      border-top: 1px solid var(--line);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    .bnav {
      max-width: 720px; margin: 0 auto;
      padding: 6px 6px;
      display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px;
    }
    .nb {
      border: 0; background: transparent; color: var(--muted);
      font-family: inherit; font-size: 10.5px; font-weight: 700;
      padding: 7px 2px; border-radius: 10px; cursor: pointer;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px;
      min-width: 0; white-space: nowrap; transition: background .15s, color .15s;
    }
    .nb svg { width: 19px; height: 19px; flex-shrink: 0; }
    .nb.active { color: var(--sky); background: rgba(56, 189, 248, 0.14); }
    .offline-bar {
      display: none; position: fixed; top: 0; left: 0; right: 0; z-index: 60;
      background: #d97706; color: #fff; text-align: center; font-size: 11px; font-weight: 700; padding: 4px 8px;
    }
    .toast-float {
      position: fixed; top: calc(64px + env(safe-area-inset-top, 0px)); left: 50%; transform: translateX(-50%);
      width: calc(100% - 24px); max-width: 680px; z-index: 55; pointer-events: none;
    }
    .toast-float .notice { pointer-events: auto; box-shadow: 0 10px 28px rgba(0,0,0,0.45); margin-bottom: 6px; }
    .pane { display: none; }
    .pane.active { display: block; }
    .step-list { margin: 6px 0 0; padding-right: 18px; line-height: 1.75; }
    .step-list li { margin-bottom: 3px; }
    .code-inline { background: rgba(255,255,255,0.09); border: 1px solid rgba(255,255,255,0.14); padding: 0 5px; border-radius: 5px; font-family: 'JetBrains Mono', monospace; font-size: 10.5px; direction: ltr; display: inline-block; }
  </style>
</head>
<body>
  <div id="offline-bar" class="offline-bar">اتصال اینترنت قطع است — نمایش آخرین وضعیت ذخیره‌شده</div>
  <div id="toast-box" class="toast-float"></div>

  <div id="login-screen" class="wrap" style="display:none;padding-top:46px;max-width:430px;">
    <div class="card" style="padding:24px 20px;">
      <div style="text-align:center;margin-bottom:18px;">
        <img src="/pwa-192.png" alt="سایلنت شو" style="width:72px;height:72px;border-radius:18px;margin-bottom:10px;border:1px solid var(--line-hi);" />
        <h1 style="margin:0;font-size:20px;font-weight:800;">اپلیکیشن سایلنت شو</h1>
        <div style="font-size:12px;color:var(--muted);margin-top:4px;">مانیتورینگ و کنترل هوشمند باکس (اندروید و آیفون)</div>
      </div>
      <form id="app-login-form">
        <label class="lbl" for="app-u">نام کاربری (کد باکس)</label>
        <input class="inp mono" id="app-u" dir="ltr" placeholder="silentsho-xxxxxx" autocomplete="username" required />
        <label class="lbl" for="app-p">رمز عبور (پیش‌فرض: silentsho)</label>
        <input class="inp mono" id="app-p" type="password" dir="ltr" autocomplete="current-password" required />
        <div style="margin-top:16px;">
          <button class="btn b-sky" type="submit" id="app-login-btn">ورود به پنل باکس</button>
        </div>
        <div id="app-login-err" class="notice err" style="display:none;margin-top:10px;margin-bottom:0;"></div>
      </form>
      <div style="margin-top:14px;">
        <button class="btn b-sec b-sm" type="button" id="login-install-btn" style="display:none;">نصب روی صفحه اصلی گوشی</button>
      </div>
    </div>
  </div>

  <div id="main-screen" style="display:none;">
    <div class="hdr-wrap">
      <header class="hdr">
        <div class="brand">
          <img src="/pwa-192.png" alt="سایلنت شو" />
          <div style="min-width:0;">
            <div class="brand-t">سایلنت شو</div>
            <div class="brand-s mono" id="hdr-sub" dir="ltr">-</div>
          </div>
        </div>
        <div class="hdr-r">
          <span class="dot off" id="hdr-dot" title="وضعیت اتصال"></span>
          <select class="sel hdr-sel mono" id="box-select" dir="ltr" aria-label="انتخاب باکس"></select>
          <button class="icon-btn" type="button" id="btn-refresh" aria-label="بروزرسانی">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
          </button>
        </div>
      </header>
    </div>

    <main class="wrap">
      <!-- TAB 1: HOME / LIVE STATUS -->
      <section class="pane active" id="pane-home">
        <div id="lock-alert"></div>
        <div class="card card-ok" id="hero-card">
          <div class="hero-top">
            <span style="font-size:12px;color:#cbd5e1;font-weight:700;">وضعیت کنتاکتور (برق ماینرها)</span>
            <span class="badge bg-ok" id="online-badge">در حال بررسی...</span>
          </div>
          <div class="hero-state" id="hero-relay-text">-</div>
          <div class="hero-meta" id="hero-meta-bar"></div>
          <div id="relay-confirm-bar" style="display:none;margin-bottom:10px;" class="notice warn">
            <div style="margin-bottom:8px;font-weight:700;" id="relay-confirm-msg">آیا مطمئن هستید؟</div>
            <div class="row">
              <button class="btn b-err b-sm" type="button" id="relay-confirm-yes">بله، انجام بده</button>
              <button class="btn b-sec b-sm" type="button" id="relay-confirm-no">انصراف</button>
            </div>
          </div>
          <div class="row">
            <button class="btn b-ok" type="button" id="btn-relay-on">روشن کردن</button>
            <button class="btn b-err" type="button" id="btn-relay-off">خاموش کردن</button>
          </div>
          <div style="margin-top:8px;" class="row">
            <button class="btn b-sec b-sm" type="button" id="home-test60-btn">تست ۶۰ ثانیه‌ای رله</button>
            <button class="btn b-ghost b-sm" type="button" id="home-go-settings-btn">تنظیمات و کالیبراسیون</button>
          </div>
        </div>

        <div class="grid2" style="margin-bottom:12px;">
          <div class="tile"><div class="tk">دمای داخل باکس</div><div class="tv" id="kpi-temp">-</div><div class="tsub" id="kpi-temp-sub">-</div></div>
          <div class="tile"><div class="tk">ماینرها / توان کل</div><div class="tv sm" id="kpi-power">-</div><div class="tsub" id="kpi-power-sub">-</div></div>
          <div class="tile"><div class="tk">کل هش‌ریت</div><div class="tv sm" id="kpi-hash">-</div><div class="tsub" id="kpi-hash-sub">-</div></div>
          <div class="tile"><div class="tk">مجموع جریان تخمینی</div><div class="tv sm" id="kpi-amp">-</div><div class="tsub" id="kpi-amp-sub">-</div></div>
        </div>

        <div class="card">
          <div class="card-hd">
            <h2 class="h2">ولتاژ لحظه‌ای فازها (ZMPT101B)</h2>
            <span class="badge bg-sky mono" id="phase-badge">1P</span>
          </div>
          <div class="grid3" id="volt-grid"></div>
          <div id="phase-amp-strip" style="margin-top:10px;"></div>
        </div>

        <div class="card" id="home-spark-card">
          <div class="card-hd">
            <h2 class="h2">نمای زنده تغییرات اخیر</h2>
            <button class="btn b-ghost b-sm b-auto" type="button" id="home-go-charts-btn">نمودارهای کامل</button>
          </div>
          <div class="grid2" id="home-sparks"></div>
        </div>
      </section>

      <!-- TAB 2: MINERS -->
      <section class="pane" id="pane-miners">
        <div class="card">
          <div class="card-hd">
            <h2 class="h2">ماینرهای متصل به باکس</h2>
            <button class="btn b-sky b-sm b-auto" type="button" id="btn-scan-miners">اسکن مجدد</button>
          </div>
          <div class="grid4" id="miner-sum-grid" style="margin-bottom:10px;"></div>
          <div id="scan-info-line" style="font-size:11px;color:var(--muted);margin-bottom:10px;"></div>
          <input class="inp" id="miner-search" placeholder="جستجو بر اساس IP، مدل، برند یا استخر..." style="margin-bottom:8px;" />
          <div class="chips" id="miner-filters">
            <button class="chip active" type="button" data-mfilt="all">همه</button>
            <button class="chip" type="button" data-mfilt="ok">سالم</button>
            <button class="chip" type="button" data-mfilt="err">دارای خطا</button>
          </div>
        </div>
        <div id="miner-confirm-box" style="display:none;" class="notice warn">
          <div id="miner-confirm-msg" style="font-weight:700;margin-bottom:8px;"></div>
          <div class="row">
            <button class="btn b-err b-sm" type="button" id="miner-confirm-yes">تایید</button>
            <button class="btn b-sec b-sm" type="button" id="miner-confirm-no">انصراف</button>
          </div>
        </div>
        <div id="miners-list"></div>
      </section>

      <!-- TAB 3: SETTINGS, CALIBRATION & SCHEDULES -->
      <section class="pane" id="pane-settings">
        <div class="card">
          <div class="card-hd"><h2 class="h2">تعداد فاز فعال باکس</h2></div>
          <div class="grid3" id="phase-switch-grid">
            <button class="btn b-sec b-sm" type="button" data-set-phase="1">۱ فاز (G34)</button>
            <button class="btn b-sec b-sm" type="button" data-set-phase="2">۲ فاز (G34/35)</button>
            <button class="btn b-sec b-sm" type="button" data-set-phase="3">۳ فاز (کامل)</button>
          </div>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">مدیریت سریع باکس کنترل</h2></div>
          <div style="display:grid;gap:8px;">
            <button class="btn b-warn" type="button" id="btn-test60">تست ۶۰ ثانیه‌ای رله (بدون برق شهر)</button>
            <button class="btn b-sec" type="button" id="btn-unlock-box">تایید رفع ایراد و باز کردن قفل دما</button>
            <button class="btn b-sky" type="button" id="btn-reboot-box">ریبوت باکس ESP32 (با حفظ برق ماینرها · 300s)</button>
          </div>
          <div id="prot-summary" style="font-size:11px;color:var(--muted);margin-top:10px;line-height:1.7;"></div>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">تنظیمات حفاظت دما و ولتاژ</h2></div>
          <form id="prot-form">
            <div class="grid2">
              <div>
                <label class="lbl" for="cfg-tprot">حفاظت دما (قفل دائمی)</label>
                <select class="sel" id="cfg-tprot"><option value="1">فعال</option><option value="0">غیرفعال</option></select>
              </div>
              <div>
                <label class="lbl" for="cfg-tlim">حد قطع دما (°C)</label>
                <input class="inp mono" id="cfg-tlim" type="number" step="0.5" min="20" max="110" dir="ltr" />
              </div>
              <div>
                <label class="lbl" for="cfg-toff">کالیبراسیون دما (°C)</label>
                <input class="inp mono" id="cfg-toff" type="number" step="0.5" min="-20" max="20" dir="ltr" />
              </div>
              <div>
                <label class="lbl" for="cfg-vprot">حفاظت ولتاژ</label>
                <select class="sel" id="cfg-vprot"><option value="1">فعال</option><option value="0">غیرفعال</option></select>
              </div>
              <div>
                <label class="lbl" for="cfg-vmin">حداقل ولتاژ (V)</label>
                <input class="inp mono" id="cfg-vmin" type="number" step="1" min="100" max="240" dir="ltr" />
              </div>
              <div>
                <label class="lbl" for="cfg-vmax">حداکثر ولتاژ (V)</label>
                <input class="inp mono" id="cfg-vmax" type="number" step="1" min="200" max="290" dir="ltr" />
              </div>
              <div>
                <label class="lbl" for="cfg-vrest">پایداری قبل وصل (ثانیه)</label>
                <input class="inp mono" id="cfg-vrest" type="number" step="1" min="3" max="1800" dir="ltr" />
              </div>
              <div>
                <label class="lbl" for="cfg-pdelay">تاخیر استارت اولیه (ثانیه)</label>
                <input class="inp mono" id="cfg-pdelay" type="number" step="1" min="0" max="600" dir="ltr" />
              </div>
            </div>
            <div style="margin-top:12px;">
              <button class="btn b-ok" type="submit">ذخیره و ارسال تنظیمات حفاظت</button>
            </div>
          </form>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">کالیبراسیون نرم‌افزاری ولتاژ (بدون پتانسیومتر)</h2></div>
          <label class="lbl" for="cal-phase">فاز هدف</label>
          <select class="sel" id="cal-phase">
            <option value="0">همه فازهای فعال</option>
            <option value="1">فقط فاز L1 (G34)</option>
            <option value="2">فقط فاز L2 (G35)</option>
            <option value="3">فقط فاز L3 (G32)</option>
          </select>
          <div class="row" style="margin-top:10px;align-items:flex-end;">
            <div style="flex:1.2;">
              <label class="lbl" for="cal-v" style="margin-top:0;">ولتاژ دقیق مولتی‌متر (V)</label>
              <input class="inp mono" id="cal-v" type="number" step="0.1" min="100" max="280" placeholder="221.5" dir="ltr" />
            </div>
            <button class="btn b-ok b-auto" type="button" id="btn-cal-manual">اعمال دستی</button>
          </div>
          <div style="margin-top:10px;">
            <label class="lbl" for="cal-miner">یا خواندن از ماینر (فقط PSU واقعی)</label>
            <select class="sel" id="cal-miner"></select>
          </div>
          <div class="row" style="margin-top:8px;">
            <button class="btn b-sky b-sm" type="button" id="btn-cal-miner">کالیبره از ماینر</button>
            <button class="btn b-sec b-sm" type="button" id="btn-cal-reset">بازگشت به پیش‌فرض</button>
          </div>
        </div>

        <div class="card">
          <div class="card-hd">
            <h2 class="h2">زمان‌بند و تقویم خودکار</h2>
            <span class="badge bg-sky" id="sched-count-badge">0 قانون</span>
          </div>
          <div id="sched-list"></div>
          <form id="sched-form" style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line);">
            <div class="grid2">
              <div>
                <label class="lbl" for="sc-name">عنوان</label>
                <input class="inp" id="sc-name" placeholder="مثلاً قطع اوج بار" />
              </div>
              <div>
                <label class="lbl" for="sc-kind">نوع برنامه</label>
                <select class="sel" id="sc-kind">
                  <option value="daily">روزانه</option>
                  <option value="weekly">هفتگی</option>
                  <option value="date_range">بازه تاریخی</option>
                </select>
              </div>
            </div>
            <label class="lbl" for="sc-action">عملکرد در بازه</label>
            <select class="sel" id="sc-action">
              <option value="cut_window">در این بازه خاموش بماند</option>
              <option value="run_window">فقط در این بازه روشن باشد</option>
            </select>
            <div id="sc-time-wrap" class="grid2" style="margin-top:4px;">
              <div><label class="lbl" for="sc-start">شروع</label><input class="inp mono" id="sc-start" type="time" value="13:00" dir="ltr" /></div>
              <div><label class="lbl" for="sc-end">پایان</label><input class="inp mono" id="sc-end" type="time" value="17:00" dir="ltr" /></div>
            </div>
            <div id="sc-days-wrap" style="display:none;margin-top:8px;">
              <div class="lbl" style="margin-top:0;">روزهای هفته</div>
              <div style="display:flex;flex-wrap:wrap;gap:5px;" id="sc-days-list">
                <label class="day-chk"><input type="checkbox" value="64" checked />ش</label>
                <label class="day-chk"><input type="checkbox" value="1" checked />ی</label>
                <label class="day-chk"><input type="checkbox" value="2" checked />د</label>
                <label class="day-chk"><input type="checkbox" value="4" checked />س</label>
                <label class="day-chk"><input type="checkbox" value="8" checked />چ</label>
                <label class="day-chk"><input type="checkbox" value="16" checked />پ</label>
                <label class="day-chk"><input type="checkbox" value="32" />ج</label>
              </div>
            </div>
            <div id="sc-date-wrap" class="grid2" style="display:none;margin-top:4px;">
              <div><label class="lbl" for="sc-dstart">از تاریخ</label><input class="inp mono" id="sc-dstart" type="date" dir="ltr" /></div>
              <div><label class="lbl" for="sc-dend">تا تاریخ</label><input class="inp mono" id="sc-dend" type="date" dir="ltr" /></div>
            </div>
            <div style="margin-top:10px;">
              <button class="btn b-sky b-sm" type="submit">افزودن قانون زمان‌بندی</button>
            </div>
          </form>
        </div>
      </section>

      <!-- TAB 4: CHARTS & LOGS -->
      <section class="pane" id="pane-logs">
        <div class="card">
          <div class="card-hd">
            <h2 class="h2">نمودارهای تاریخی باکس</h2>
            <button class="btn b-sec b-sm b-auto" type="button" id="btn-copy-diag">کپی گزارش</button>
          </div>
          <div class="chips" id="chart-ranges" style="margin-bottom:10px;">
            <button class="chip" type="button" data-rng="60">۱ ساعت</button>
            <button class="chip active" type="button" data-rng="360">۶ ساعت</button>
            <button class="chip" type="button" data-rng="1440">۲۴ ساعت</button>
            <button class="chip" type="button" data-rng="0">همه</button>
          </div>
          <div id="charts-wrap"></div>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">تاریخچه قطعی و اتصال به سرور</h2></div>
          <div id="conn-log-list"></div>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">رخدادها و هشدارهای اخیر</h2></div>
          <div id="events-log-list"></div>
        </div>
      </section>

      <!-- TAB 5: APP, BLUETOOTH & ACCOUNT -->
      <section class="pane" id="pane-app">
        <div class="card card-ok">
          <div class="card-hd"><h2 class="h2">نصب اپلیکیشن روی گوشی (اندروید و آیفون)</h2></div>
          <div id="install-already" class="notice ok" style="display:none;">
            اپلیکیشن «سایلنت شو» هم‌اکنون روی گوشی شما نصب و به‌صورت تمام‌صفحه فعال است.
          </div>
          <div id="install-android-wrap" style="margin-bottom:10px;">
            <button class="btn b-ok" type="button" id="install-pwa-btn" style="display:none;">نصب مستقیم اپلیکیشن (اندروید)</button>
            <div id="install-android-hint" class="notice" style="margin-top:8px;margin-bottom:0;">
              <b>اندروید (Chrome):</b> منوی سه‌نقطه بالا ← گزینه <b>Install app</b> یا <b>Add to Home screen</b> را بزنید تا آیکون اپ روی صفحه اصلی گوشی قرار بگیرد.
            </div>
          </div>
          <div class="notice warn" style="margin-bottom:0;">
            <b>آیفون و آیپد (iOS Safari):</b><br/>
            ۱. همین آدرس را در <b>Safari</b> باز کنید.<br/>
            ۲. دکمه اشتراک‌گذاری (<b>Share</b>) در پایین صفحه را بزنید.<br/>
            ۳. گزینه <b>Add to Home Screen</b> و سپس <b>Add</b> را انتخاب کنید.
          </div>
        </div>

        <div class="card">
          <div class="card-hd">
            <h2 class="h2">داشبورد کامل مدیریت با بلوتوث (BLE · بدون اینترنت)</h2>
            <span class="badge bg-mut mono" id="ble-cap-badge">...</span>
          </div>

          <div id="ble-ios-note" class="notice warn" style="display:none;">
            <b>کاربر آیفون (iOS Safari):</b> مرورگر Safari اجازه بلوتوث وب را نمی‌دهد. برای کنترل با بلوتوث روی آیفون از اپ رایگان <b>nRF Connect</b> یا <b>LightBlue</b> یا مرورگر <b>Bluefy</b> استفاده کنید؛ یا مستقیم از همین اپ تحت اینترنت (یا وای‌فای باکس <span class="code-inline">192.168.4.1</span>) کنترل نمایید.
          </div>

          <div id="ble-http-note" class="notice warn" style="display:none;">
            <b>چرا دکمه «اتصال بلوتوث» الان غیرفعال است؟</b><br/>
            مرورگر Chrome فقط روی آدرس امن <b>HTTPS</b> اجازه استفاده از <span class="code-inline">Web Bluetooth</span> را می‌دهد، اما این پنل فعلاً روی <b>HTTP</b> باز شده است (<span class="code-inline" id="cur-origin-txt"></span>).<br/>
            <b>دو راهکار فوری بدون نیاز به HTTPS:</b>
            <ol class="step-list">
              <li><b>مهم:</b> در تنظیمات عادی بلوتوث گوشی/لپ‌تاپ، نام <span class="code-inline">SilentSho-BLE-...</span> <b>نشان داده نمی‌شود</b> (سیستم‌عامل فقط هدفون و بلوتوث کلاسیک را نشان می‌دهد).</li>
              <li>برنامه رایگان <b>nRF Connect</b> یا <b>Serial Bluetooth Terminal</b> (تب <b>Bluetooth LE</b>) را نصب کنید، اسکن بزنید و به <span class="code-inline">SilentSho-BLE-XXXXXX</span> متصل شوید و دستورهای <span class="code-inline">DASH</span>، <span class="code-inline">MINERS</span> یا <span class="code-inline">ON 123456</span> را روی سرویس <span class="code-inline">NUS RX</span> بفرستید.</li>
            </ol>
          </div>

          <div id="ble-guide-always" class="notice" style="margin-bottom:10px;">
            <b>شرط نمایش و داشبورد کامل BLE:</b> فریمور باکس باید با گزینه <b>NimBLE</b> (نسخه <b>v9.11</b> یا جدیدتر) آپلود شده باشد. در <span class="code-inline">v9.11</span> تمام دستورهای زنده داشبورد (<span class="code-inline">DASH</span>، <span class="code-inline">MINERS</span>، <span class="code-inline">PHASE</span>، <span class="code-inline">PROT</span>، <span class="code-inline">CAL</span>، <span class="code-inline">WIFISCAN</span>، <span class="code-inline">WIFI</span>، <span class="code-inline">SETPIN</span>) فعال هستند.
          </div>

          <div class="row" style="margin-bottom:8px;">
            <div>
              <label class="lbl" for="ble-pin-inp">پین بلوتوث باکس</label>
              <input class="inp mono" id="ble-pin-inp" dir="ltr" value="123456" />
            </div>
            <div style="display:flex;align-items:flex-end;gap:6px;">
              <button class="btn b-sky b-sm" type="button" id="ble-connect-btn">اتصال بلوتوث</button>
              <button class="btn b-sec b-sm" type="button" id="ble-disconnect-btn" disabled>قطع</button>
            </div>
          </div>

          <div class="row" style="margin-bottom:6px;">
            <button class="btn b-sec b-sm" type="button" id="ble-dash-btn" disabled>بروزرسانی داشبورد (DASH)</button>
            <button class="btn b-sec b-sm" type="button" id="ble-status-btn" disabled>خلاصه (STATUS)</button>
            <button class="btn b-sec b-sm" type="button" id="ble-miners-btn" disabled>ماینرها (MINERS)</button>
          </div>

          <!-- Live BLE Dashboard Tiles -->
          <div id="ble-live-panel" class="ble-dash-grid">
            <div class="ble-tile"><div class="ble-tile-k">کنتاکتور / رله</div><div class="ble-tile-v" id="bd-relay">-</div><div class="ble-tile-s" id="bd-fw">FW: -</div></div>
            <div class="ble-tile"><div class="ble-tile-k">دمای باکس</div><div class="ble-tile-v" id="bd-temp">-</div><div class="ble-tile-s" id="bd-lock">LOCK: -</div></div>
            <div class="ble-tile"><div class="ble-tile-k">ولتاژ L1</div><div class="ble-tile-v" id="bd-v1">-</div><div class="ble-tile-s" id="bd-s1">rms:- sc:-</div></div>
            <div class="ble-tile"><div class="ble-tile-k">ولتاژ L2 / L3</div><div class="ble-tile-v" id="bd-v23">-</div><div class="ble-tile-s" id="bd-ph">Phases: -</div></div>
            <div class="ble-tile"><div class="ble-tile-k">وای‌فای / آی‌پی</div><div class="ble-tile-v" id="bd-ip" style="font-size:12px;">-</div><div class="ble-tile-s" id="bd-rssi">RSSI: -</div></div>
            <div class="ble-tile"><div class="ble-tile-k">سرور / ماینرها</div><div class="ble-tile-v" id="bd-mqtt" style="font-size:12px;">-</div><div class="ble-tile-s" id="bd-up">UP: -</div></div>
          </div>

          <!-- Direct BLE Controls -->
          <div class="ble-subbox">
            <div class="ble-subbox-t">فرمان‌های مستقیم رله و سیستم (با پین)</div>
            <div class="row" style="margin-bottom:6px;">
              <button class="btn b-ok b-sm" type="button" id="ble-on-btn" disabled>روشن</button>
              <button class="btn b-err b-sm" type="button" id="ble-off-btn" disabled>خاموش</button>
              <button class="btn b-warn b-sm" type="button" id="ble-test-btn" disabled>تست ۶۰ث</button>
            </div>
            <div class="row">
              <button class="btn b-sec b-sm" type="button" id="ble-unlock-btn" disabled>باز کردن قفل</button>
              <button class="btn b-sec b-sm" type="button" id="ble-scan-btn" disabled>اسکن ماینر</button>
              <button class="btn b-sec b-sm" type="button" id="ble-reboot-btn" disabled>ریبوت باکس</button>
            </div>
          </div>

          <!-- Phase & Protection over BLE -->
          <div class="ble-subbox">
            <div class="ble-subbox-t">تغییر فاز و حفاظت دما/ولتاژ (از طریق بلوتوث)</div>
            <div class="row" style="margin-bottom:8px;">
              <button class="btn b-sec b-sm" type="button" data-ble-phase="1" disabled>۱ فاز</button>
              <button class="btn b-sec b-sm" type="button" data-ble-phase="2" disabled>۲ فاز</button>
              <button class="btn b-sec b-sm" type="button" data-ble-phase="3" disabled>۳ فاز</button>
            </div>
            <div class="ble-form-grid">
              <div><label class="lbl" for="bp-tprot">حفاظت دما</label><select class="inp" id="bp-tprot"><option value="1">فعال</option><option value="0">غیرفعال</option></select></div>
              <div><label class="lbl" for="bp-tlim">حد قطع دما (°C)</label><input class="inp mono" id="bp-tlim" type="number" step="0.5" dir="ltr" value="70" /></div>
              <div><label class="lbl" for="bp-toff">آفست دما</label><input class="inp mono" id="bp-toff" type="number" step="0.5" dir="ltr" value="0" /></div>
              <div><label class="lbl" for="bp-vprot">حفاظت ولتاژ</label><select class="inp" id="bp-vprot"><option value="1">فعال</option><option value="0">غیرفعال</option></select></div>
              <div><label class="lbl" for="bp-vmin">حداقل ولتاژ (V)</label><input class="inp mono" id="bp-vmin" type="number" dir="ltr" value="185" /></div>
              <div><label class="lbl" for="bp-vmax">حداکثر ولتاژ (V)</label><input class="inp mono" id="bp-vmax" type="number" dir="ltr" value="250" /></div>
              <div><label class="lbl" for="bp-vrest">پایداری وصل (ث)</label><input class="inp mono" id="bp-vrest" type="number" dir="ltr" value="15" /></div>
              <div><label class="lbl" for="bp-pdel">تأخیر شروع (ث)</label><input class="inp mono" id="bp-pdel" type="number" dir="ltr" value="5" /></div>
            </div>
            <button class="btn b-sky b-sm" type="button" id="ble-prot-save-btn" disabled>ذخیره حفاظت با بلوتوث (PROT)</button>
          </div>

          <!-- Calibration over BLE -->
          <div class="ble-subbox">
            <div class="ble-subbox-t">کالیبراسیون نرم‌افزاری ولتاژ با بلوتوث</div>
            <div class="ble-form-grid">
              <div>
                <label class="lbl" for="bc-phase">فاز هدف</label>
                <select class="inp" id="bc-phase"><option value="0">همه فازها</option><option value="1">L1</option><option value="2">L2</option><option value="3">L3</option></select>
              </div>
              <div>
                <label class="lbl" for="bc-volt">ولتاژ مولتی‌متر (V)</label>
                <input class="inp mono" id="bc-volt" type="number" step="0.1" dir="ltr" placeholder="220.5" />
              </div>
            </div>
            <div class="row">
              <button class="btn b-ok b-sm" type="button" id="ble-cal-btn" disabled>اعمال کالیبراسیون</button>
              <button class="btn b-sec b-sm" type="button" id="ble-calreset-btn" disabled>بازگشت به پیش‌فرض</button>
            </div>
          </div>

          <!-- Miners list over BLE -->
          <div class="ble-subbox">
            <div class="ble-subbox-t">لیست ماینرها از طریق بلوتوث</div>
            <div id="ble-miners-list" style="font-size:11px;color:var(--muted);">برای دریافت لیست ماینرها بدون اینترنت، روی «ماینرها (MINERS)» بزنید.</div>
          </div>

          <!-- Wi-Fi & PIN over BLE -->
          <div class="ble-subbox">
            <div class="ble-subbox-t">تنظیم وای‌فای مودم و تغییر پین بلوتوث</div>
            <div class="ble-form-grid">
              <div><label class="lbl" for="bw-ssid">نام وای‌فای (SSID)</label><input class="inp mono" id="bw-ssid" dir="ltr" placeholder="MyModem" /></div>
              <div><label class="lbl" for="bw-pass">رمز وای‌فای</label><input class="inp mono" id="bw-pass" dir="ltr" placeholder="password" /></div>
            </div>
            <div class="row" style="margin-bottom:8px;">
              <button class="btn b-sky b-sm" type="button" id="ble-wifi-btn" disabled>ذخیره و اتصال وای‌فای</button>
              <button class="btn b-sec b-sm" type="button" id="ble-wifiscan-btn" disabled>اسکن وای‌فای</button>
            </div>
            <div class="row">
              <input class="inp mono" id="bw-newpin" dir="ltr" placeholder="پین جدید (۴ تا ۱۲ حرف)" />
              <button class="btn b-sec b-sm" type="button" id="ble-setpin-btn" disabled>تغییر پین</button>
            </div>
          </div>

          <div class="ble-log" id="ble-log">آماده بررسی وضعیت بلوتوث...</div>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">ریموت بی‌سیم RF 433MHz</h2></div>
          <div style="font-size:11.5px;color:var(--muted);line-height:1.7;">
            در صورت نصب ماژول گیرنده <span class="code-inline">RX480E</span> روی پایه <span class="code-inline">GPIO27</span>، می‌توانید تا ۴ ریموت روشن و ۴ ریموت خاموش (کدهای <span class="code-inline">EV1527 / PT2262</span>) را از بخش ۸ صفحه فنی باکس (<span class="code-inline">/tech</span>) جفت کنید.
          </div>
        </div>

        <div class="card">
          <div class="card-hd"><h2 class="h2">حساب کاربری و نسخه دسکتاپ</h2></div>
          <div id="acc-info" style="font-size:12px;color:#cbd5e1;margin-bottom:10px;line-height:1.8;">-</div>
          <div style="display:grid;gap:8px;">
            <a class="btn b-sec" href="/">باز کردن پنل کامل دسکتاپ</a>
            <button class="btn b-err" type="button" id="app-logout-btn">خروج از حساب</button>
          </div>
        </div>
      </section>
    </main>

    <div class="bnav-wrap">
      <nav class="bnav" role="tablist" aria-label="منوی اصلی اپلیکیشن">
        <button class="nb active" type="button" data-ptab="home" role="tab" aria-selected="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z"/></svg>
          <span>وضعیت</span>
        </button>
        <button class="nb" type="button" data-ptab="miners" role="tab" aria-selected="false">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="6" rx="1"/><rect x="3" y="14" width="18" height="6" rx="1"/><path d="M7 7h.01M7 17h.01"/></svg>
          <span>ماینرها</span>
        </button>
        <button class="nb" type="button" data-ptab="settings" role="tab" aria-selected="false">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 .99-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51.99H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          <span>تنظیمات</span>
        </button>
        <button class="nb" type="button" data-ptab="logs" role="tab" aria-selected="false">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><path d="M7 14l4-4 3 3 5-6"/></svg>
          <span>گزارش‌ها</span>
        </button>
        <button class="nb" type="button" data-ptab="app" role="tab" aria-selected="false">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/></svg>
          <span>اپ/بلوتوث</span>
        </button>
      </nav>
    </div>
  </div>

<script>
(() => {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtDur = sec => {
    sec = Math.max(0, Math.floor(Number(sec || 0)));
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (d > 0) return d + ' روز ' + h + ' ساعت';
    if (h > 0) return h + ' ساعت ' + m + ' دقیقه';
    if (m > 0) return m + ' دقیقه';
    return s + ' ثانیه';
  };
  const fmtTimeAgo = (ts, now) => {
    if (!ts) return 'نامشخص';
    const diff = Math.max(0, Math.floor((now - Number(ts)) / 1000));
    if (diff < 60) return diff + ' ثانیه پیش';
    return fmtDur(diff) + ' پیش';
  };
  const fmtMinClock = m => {
    m = Math.max(0, Math.min(1439, Number(m || 0)));
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    return hh + ':' + mm;
  };
  const parseClockMin = str => {
    const p = String(str || '00:00').split(':');
    return Math.max(0, Math.min(1439, (Number(p[0] || 0) * 60) + Number(p[1] || 0)));
  };
  const resetReasonFa = r => {
    if (r === 'reject') return 'ریجکت جدید روی استخر';
    if (r === 'disconnect') return 'قطع ارتباط با استخر/ماینر';
    if (r === 'reboot') return 'ریست/ریبوت ماینر';
    if (r === 'pool_switch') return 'تغییر آدرس استخر';
    return 'آغاز پایش';
  };
  const daysMaskFa = mask => {
    const labels = [[64,'ش'],[1,'ی'],[2,'د'],[4,'س'],[8,'چ'],[16,'پ'],[32,'ج']];
    return labels.filter(x => (mask & x[0]) !== 0).map(x => x[1]).join('، ') || 'هیچ روزی';
  };
  const isBoxOnline = (d, now) => {
    if (!d) return false;
    return d.status === 'online' && ((now - Number(d.lastSeen || 0)) < 18000);
  };

  let stateData = null;
  let activeDev = '';
  let activeTab = 'home';
  let minerFilter = 'all';
  let minerSearch = '';
  let chartRangeMin = 360;
  let authEpoch = 0;
  let pendingRelayAction = null;
  let pendingMinerAction = null;
  let deferredInstall = null;
  let protDirty = false;

  const toastBox = document.getElementById('toast-box');
  let toastTimer = null;
  const showToast = (msg, kind) => {
    if (!toastBox) return;
    toastBox.innerHTML = '<div class="notice ' + (kind || '') + '">' + esc(msg) + '</div>';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastBox.innerHTML = ''; }, 4500);
  };

  const updateOnlineBar = () => {
    const bar = document.getElementById('offline-bar');
    if (bar) bar.style.display = navigator.onLine ? 'none' : 'block';
  };
  window.addEventListener('online', updateOnlineBar);
  window.addEventListener('offline', updateOnlineBar);
  updateOnlineBar();

  // PWA install (Android + iOS)
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (isStandalone) {
    document.getElementById('install-already').style.display = 'block';
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstall = e;
    if (!isStandalone) {
      document.getElementById('install-pwa-btn').style.display = 'inline-flex';
      document.getElementById('login-install-btn').style.display = 'inline-flex';
    }
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    document.getElementById('install-already').style.display = 'block';
    document.getElementById('install-pwa-btn').style.display = 'none';
    document.getElementById('login-install-btn').style.display = 'none';
  });
  const triggerInstall = async () => {
    if (!deferredInstall) return;
    await deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    document.getElementById('install-pwa-btn').style.display = 'none';
  };
  document.getElementById('install-pwa-btn').addEventListener('click', triggerInstall);
  document.getElementById('login-install-btn').addEventListener('click', triggerInstall);

  // Tab switcher helper
  const switchTab = target => {
    activeTab = target;
    document.querySelectorAll('.nb').forEach(b => {
      const on = b.getAttribute('data-ptab') === target;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.pane').forEach(p => {
      p.classList.toggle('active', p.id === 'pane-' + target);
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  };
  document.querySelectorAll('.nb').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-ptab')));
  });
  document.getElementById('home-go-settings-btn').addEventListener('click', () => switchTab('settings'));
  document.getElementById('home-go-charts-btn').addEventListener('click', () => switchTab('logs'));

  async function postApi(url, body, okMsg) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(body)
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        showToast(j.error || 'خطا در ارسال دستور', 'err');
        return null;
      }
      if (j.warning) showToast(j.warning, 'warn');
      else showToast(okMsg || 'دستور با موفقیت ارسال شد.', 'ok');
      return j;
    } catch (e) {
      showToast('عدم دسترسی به سرور', 'err');
      return null;
    }
  }

  function buildSvgLineChart(points, seriesDefs, title, unit, height) {
    const W = 340, H = height || 118, padL = 34, padR = 10, padT = 10, padB = 20;
    const vals = [];
    points.forEach(pt => seriesDefs.forEach(s => {
      const v = Number(pt[s.key]);
      if (Number.isFinite(v) && (s.allowZero || v > -40)) vals.push(v);
    }));
    if (!points.length || !vals.length) {
      return '<div class="chart-box"><div style="font-size:11.5px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">' + esc(title) + '</div><div style="font-size:11px;color:#64748b;padding:18px 0;text-align:center;">داده‌ای در این بازه ثبت نشده است</div></div>';
    }
    let minV = Math.min.apply(null, vals);
    let maxV = Math.max.apply(null, vals);
    if (Math.abs(maxV - minV) < 1) { minV -= 1; maxV += 1; }
    else { const m = (maxV - minV) * 0.1; minV -= m; maxV += m; }
    const xOf = i => padL + (points.length === 1 ? (W - padL - padR) / 2 : (i / (points.length - 1)) * (W - padL - padR));
    const yOf = v => padT + (1 - (v - minV) / (maxV - minV)) * (H - padT - padB);
    let paths = '';
    seriesDefs.forEach(s => {
      const d = points.map((pt, i) => {
        const v = Number(pt[s.key]);
        if (!Number.isFinite(v) || (!s.allowZero && v <= -40)) return null;
        return xOf(i).toFixed(1) + ',' + yOf(v).toFixed(1);
      }).filter(Boolean).join(' ');
      if (d) paths += '<polyline fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="' + d + '" />';
    });
    const legend = seriesDefs.map(s => '<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;color:#cbd5e1;"><span style="width:8px;height:3px;border-radius:2px;background:' + s.color + ';display:inline-block;"></span>' + esc(s.label) + '</span>').join(' ');
    const t0 = points[0].ts ? new Date(points[0].ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }) : '';
    const t1 = points[points.length - 1].ts ? new Date(points[points.length - 1].ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }) : '';
    return '<div class="chart-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;flex-wrap:wrap;">' +
        '<span style="font-size:11.5px;font-weight:700;color:#e2e8f0;">' + esc(title) + '</span>' +
        '<span style="display:flex;gap:8px;align-items:center;">' + legend + '</span>' +
      '</div>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '">' +
        '<line x1="' + padL + '" y1="' + padT + '" x2="' + (W - padR) + '" y2="' + padT + '" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3,3"/>' +
        '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="rgba(148,163,184,0.22)"/>' +
        '<text x="' + (padL - 4) + '" y="' + (padT + 4) + '" fill="#64748b" font-size="9" text-anchor="end" font-family="JetBrains Mono,monospace">' + maxV.toFixed(0) + '</text>' +
        '<text x="' + (padL - 4) + '" y="' + (H - padB) + '" fill="#64748b" font-size="9" text-anchor="end" font-family="JetBrains Mono,monospace">' + minV.toFixed(0) + '</text>' +
        paths +
        '<text x="' + padL + '" y="' + (H - 5) + '" fill="#64748b" font-size="8.5" text-anchor="start">' + esc(t0) + '</text>' +
        '<text x="' + (W - padR) + '" y="' + (H - 5) + '" fill="#64748b" font-size="8.5" text-anchor="end">' + esc(t1) + (unit ? (' (' + esc(unit) + ')') : '') + '</text>' +
      '</svg>' +
    '</div>';
  }

  function render() {
    if (!stateData) return;
    const now = Number(stateData.serverTime || Date.now());
    const devMap = stateData.devices || {};
    const ids = Object.keys(devMap).sort();
    const sel = document.getElementById('box-select');
    if (!ids.length) {
      document.getElementById('hdr-sub').textContent = 'NO BOX';
      document.getElementById('miners-list').innerHTML = '<div class="notice warn">هنوز باکسی به این حساب متصل نشده است.</div>';
      return;
    }
    if (!activeDev || !devMap[activeDev]) {
      activeDev = ids[0];
      protDirty = false;
    }
    const selSig = ids.map(id => id + ':' + (devMap[id].label || '')).join('|');
    if (sel.getAttribute('data-sig') !== selSig) {
      sel.innerHTML = ids.map(id => '<option value="' + esc(id) + '">' + esc(devMap[id].label || id) + '</option>').join('');
      sel.setAttribute('data-sig', selSig);
    }
    sel.value = activeDev;

    const d = devMap[activeDev] || {};
    const online = isBoxOnline(d, now);
    const relayOn = !!d.relay;
    const miners = (stateData.minersByDevice && stateData.minersByDevice[activeDev]) || [];
    const metaMap = (stateData.minerMetaByDevice && stateData.minerMetaByDevice[activeDev]) || {};
    const scheds = (stateData.schedulesByDevice && stateData.schedulesByDevice[activeDev]) || [];
    const histAll = (stateData.historyByDevice && stateData.historyByDevice[activeDev]) || [];
    const events = (stateData.eventsByDevice && stateData.eventsByDevice[activeDev]) || [];
    const connHist = (stateData.connHistoryByDevice && stateData.connHistoryByDevice[activeDev]) || [];
    const scanInfo = (stateData.lastScanInfoByDevice && stateData.lastScanInfoByDevice[activeDev]) || null;
    const phCount = Math.max(1, Math.min(3, Number(d.phaseCount || 1)));
    const vArr = [Number(d.v1 || d.v || 0), Number(d.v2 || 0), Number(d.v3 || 0)];
    const prot = d.prot || {};

    // Header
    document.getElementById('hdr-sub').textContent = activeDev + (d.fwVer ? (' · v' + d.fwVer) : '');
    document.getElementById('hdr-dot').className = 'dot ' + (online ? 'on' : 'off');
    const ob = document.getElementById('online-badge');
    ob.textContent = online ? 'آنلاین' : 'آفلاین';
    ob.className = 'badge ' + (online ? 'bg-ok' : 'bg-err');

    // Hero card
    const hero = document.getElementById('hero-card');
    hero.className = 'card ' + (d.thermalLock || d.voltLock ? 'card-err' : (relayOn ? 'card-ok' : 'card-warn'));
    document.getElementById('hero-relay-text').textContent = relayOn ? 'روشن ⚡' : 'خاموش';
    const metaParts = [];
    metaParts.push('<span>آخرین پیام: <b>' + esc(fmtTimeAgo(d.lastSeen, now)) + '</b></span>');
    if (d.rssi != null) metaParts.push('<span class="mono" dir="ltr">RSSI: ' + esc(d.rssi) + ' dBm</span>');
    if (d.ip) metaParts.push('<span class="mono" dir="ltr">IP: ' + esc(d.ip) + '</span>');
    if (d.otaHold && Number(d.otaHoldRem || 0) > 0) metaParts.push('<span class="badge bg-sky">نگهداری OTA: ' + esc(d.otaHoldRem) + 's</span>');
    if (d.benchTest && Number(d.benchRem || 0) > 0) metaParts.push('<span class="badge bg-warn">تست رله: ' + esc(d.benchRem) + 's</span>');
    document.getElementById('hero-meta-bar').innerHTML = metaParts.join('');

    let lockHtml = '';
    if (!online) lockHtml += '<div class="notice err">باکس هم‌اکنون به سرور متصل نیست (آفلاین). دستورات تا زمان اتصال مجدد اجرا نمی‌شوند.</div>';
    if (d.thermalLock) lockHtml += '<div class="notice err"><div style="margin-bottom:6px;"><b>قفل ایمنی دمای بحرانی فعال است!</b> پس از خنک شدن داخل باکس قفل را باز کنید.</div><button class="btn b-warn b-sm b-auto" type="button" id="quick-unlock-btn">باز کردن قفل دما</button></div>';
    if (d.voltLock) lockHtml += '<div class="notice warn"><b>قفل حفاظت ولتاژ فعال است:</b> ' + esc(d.voltReason || 'ولتاژ خارج از بازه') + (Number(d.voltStableRem || 0) > 0 ? (' · وصل مجدد تا ' + esc(d.voltStableRem) + ' ثانیه دیگر') : '') + '</div>';
    document.getElementById('lock-alert').innerHTML = lockHtml;
    const quBtn = document.getElementById('quick-unlock-btn');
    if (quBtn) quBtn.addEventListener('click', () => postApi('/api/config', { deviceId: activeDev, config: { unlock: true } }, 'دستور باز کردن قفل ارسال شد.'));

    // KPIs & per-phase amps
    let sumW = 0, sumTh = 0, errCount = 0;
    const phW = { L1: 0, L2: 0, L3: 0, none: 0 };
    miners.forEach(m => {
      const mm = metaMap[m.ip] || {};
      const mW = Number(mm.manualWatt || 0) > 0 ? Number(mm.manualWatt) : Number((m.psu && m.psu.watt) || m.w || m.watt || 0);
      sumW += mW;
      sumTh += Number(m.th || 0);
      if (m.err && String(m.err).trim()) errCount++;
      const pk = (mm.phase === 'L1' || mm.phase === 'L2' || mm.phase === 'L3') ? mm.phase : 'none';
      phW[pk] += mW;
    });
    const tempVal = (d.temp != null && Number(d.temp) > -50 && d.sensorOk !== false) ? Number(d.temp) : null;
    document.getElementById('kpi-temp').textContent = tempVal != null ? (tempVal.toFixed(1) + ' °C') : '--';
    document.getElementById('kpi-temp-sub').textContent = prot.tProt !== false ? ('Limit ' + (prot.tLim ?? 70) + ' C') : 'Prot OFF';
    document.getElementById('kpi-power').textContent = Math.round(sumW) + ' W';
    document.getElementById('kpi-power-sub').textContent = miners.length + ' miners' + (errCount ? (' | ' + errCount + ' err') : '');
    document.getElementById('kpi-hash').textContent = sumTh.toFixed(1) + ' TH/s';
    document.getElementById('kpi-hash-sub').textContent = miners.length ? 'Active pool sum' : 'No miners';
    const refV = vArr[0] > 80 ? vArr[0] : 220;
    document.getElementById('kpi-amp').textContent = (sumW > 0 ? (sumW / refV).toFixed(1) : '0.0') + ' A';
    document.getElementById('kpi-amp-sub').textContent = '@' + Math.round(refV) + 'V est.';

    // Phase Voltages
    document.getElementById('phase-badge').textContent = phCount + 'P';
    const vMin = Number(prot.vMin ?? 185);
    const vMax = Number(prot.vMax ?? 250);
    let vg = '';
    for (let i = 0; i < phCount; i++) {
      const vv = vArr[i];
      const bad = prot.vProt !== false && (vv < vMin || vv > vMax);
      const rms = d['rms' + (i + 1)];
      const sc = d['sc' + (i + 1)];
      vg += '<div class="tile ' + (bad ? 'bad' : 'ok') + '">' +
        '<div class="tk">فاز L' + (i + 1) + '</div>' +
        '<div class="tv sm">' + vv.toFixed(1) + ' V</div>' +
        '<div class="tsub">' + (rms != null ? (Number(rms).toFixed(0) + 'mV') : '-') + (sc != null ? (' · ×' + Number(sc).toFixed(2)) : '') + '</div>' +
      '</div>';
    }
    document.getElementById('volt-grid').innerHTML = vg;

    // Per-phase amps strip
    const phAmpHtml = [];
    for (let i = 1; i <= phCount; i++) {
      const key = 'L' + i;
      const pv = vArr[i - 1] > 80 ? vArr[i - 1] : 220;
      const pa = phW[key] / pv;
      phAmpHtml.push('<span class="badge bg-mut mono" dir="ltr">' + key + ': ' + pa.toFixed(1) + 'A (' + Math.round(phW[key]) + 'W)</span>');
    }
    if (phW.none > 0) phAmpHtml.push('<span class="badge bg-warn mono" dir="ltr">Unassigned: ' + Math.round(phW.none) + 'W</span>');
    document.getElementById('phase-amp-strip').innerHTML = '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;"><span style="font-size:10.5px;color:var(--muted);">بار هر فاز:</span>' + phAmpHtml.join('') + '</div>';

    // Mini sparklines on Home
    const last40 = histAll.slice(-40);
    document.getElementById('home-sparks').innerHTML =
      buildSvgLineChart(last40, [{ key: 'temp', color: '#f59e0b', label: 'دما' }], 'دما (°C)', '°C', 96) +
      buildSvgLineChart(last40, [{ key: 'v1', color: '#38bdf8', label: 'L1', allowZero: false }], 'ولتاژ L1 (V)', 'V', 96);

    // TAB 2: MINERS
    document.getElementById('miner-sum-grid').innerHTML =
      '<div class="tile"><div class="tk">کل</div><div class="tv sm">' + miners.length + '</div></div>' +
      '<div class="tile ok"><div class="tk">سالم</div><div class="tv sm">' + (miners.length - errCount) + '</div></div>' +
      '<div class="tile ' + (errCount ? 'bad' : '') + '"><div class="tk">خطادار</div><div class="tv sm">' + errCount + '</div></div>' +
      '<div class="tile"><div class="tk">کل TH/s</div><div class="tv sm">' + sumTh.toFixed(0) + '</div></div>';
    if (scanInfo) {
      document.getElementById('scan-info-line').textContent = 'آخرین اسکن: ساب‌نت ' + (scanInfo.subnet || d.scanSub || '-') + ' · ' + (scanInfo.found ?? d.scanHits ?? miners.length) + ' دستگاه در ' + Math.round(Number(scanInfo.ms || d.scanMs || 0) / 1000) + ' ثانیه';
    } else if (d.scanSub) {
      document.getElementById('scan-info-line').textContent = 'ساب‌نت اسکن: ' + d.scanSub + ' · یافت‌شده: ' + (d.scanHits ?? miners.length);
    } else {
      document.getElementById('scan-info-line').textContent = '';
    }

    const q = minerSearch.trim().toLowerCase();
    const filteredMiners = miners.filter(m => {
      const hasErr = !!(m.err && String(m.err).trim());
      if (minerFilter === 'ok' && hasErr) return false;
      if (minerFilter === 'err' && !hasErr) return false;
      if (!q) return true;
      const hay = [m.ip, m.model, m.brand, m.pool, m.poolUser, m.err].join(' ').toLowerCase();
      return hay.includes(q);
    });

    const mEl = document.getElementById('miners-list');
    // Skip re-rendering miner cards if user is actively editing a meta input inside miners-list
    const focusedInMiners = mEl.contains(document.activeElement) && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT');
    if (!focusedInMiners) {
      if (!filteredMiners.length) {
        mEl.innerHTML = '<div class="notice">ماینری با این فیلتر یافت نشد.</div>';
      } else {
        mEl.innerHTML = filteredMiners.map(m => {
          const hasErr = !!(m.err && String(m.err).trim());
          const errTag = hasErr ? '<span class="badge bg-err mono" dir="ltr">' + esc(m.err) + '</span>' : '<span class="badge bg-ok">سالم</span>';
          const mm = metaMap[m.ip] || {};
          const ph = mm.phase || 'none';
          const manW = Number(mm.manualWatt || 0);
          const autoW = Number((m.psu && m.psu.watt) || m.w || m.watt || 0);
          const shownW = manW > 0 ? manW : autoW;
          const cleanTxt = fmtDur(m.poolCleanSec || 0);
          const bestTxt = fmtDur(m.poolBestCleanSec || 0);
          const p0 = (Array.isArray(m.pools) && m.pools[0]) ? m.pools[0] : null;
          const poolUrl = (p0 && p0.url) || m.pool || '-';
          const poolWorker = (p0 && p0.user) || m.poolUser || '';
          const fanRpm = Number(m.fan || (Array.isArray(m.fans) && m.fans[0]) || 0);
          return '<div class="miner-card ' + (hasErr ? 'has-err' : '') + '">' +
            '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:4px;">' +
              '<div>' +
                '<div style="font-weight:800;font-size:13.5px;">' + esc(m.model || m.brand || 'ASIC Miner') + '</div>' +
                '<div class="mono" style="font-size:11px;color:var(--muted);" dir="ltr">' + esc(m.ip) + (m.brand ? (' · ' + esc(m.brand)) : '') + '</div>' +
              '</div>' +
              errTag +
            '</div>' +
            '<div class="grid4" style="margin:8px 0;">' +
              '<div class="tile"><div class="tk">هش‌ریت</div><div class="tv sm">' + Number(m.th || 0).toFixed(1) + '</div></div>' +
              '<div class="tile"><div class="tk">توان (W)</div><div class="tv sm">' + Math.round(shownW) + (manW > 0 ? '*' : '') + '</div></div>' +
              '<div class="tile"><div class="tk">دما °C</div><div class="tv sm">' + esc(m.t ?? m.tChip ?? '-') + '</div></div>' +
              '<div class="tile"><div class="tk">فن RPM</div><div class="tv sm">' + (fanRpm || '-') + '</div></div>' +
            '</div>' +
            '<div style="font-size:11px;color:var(--ok-t);line-height:1.65;">' +
              'پایداری بدون قطع/ریجکت: <b>' + esc(cleanTxt) + '</b> (رکورد: <b>' + esc(bestTxt) + '</b>)' +
            '</div>' +
            '<div style="font-size:10.5px;color:var(--muted);margin-top:2px;line-height:1.6;word-break:break-all;" dir="ltr">' +
              'Pool: ' + esc(poolUrl) + (poolWorker ? (' | ' + esc(poolWorker)) : '') +
              (m.poolCleanResetReason && m.poolCleanResetReason !== 'start' ? ('<br/><span dir="rtl">آخرین صفرشدن: ' + esc(resetReasonFa(m.poolCleanResetReason)) + '</span>') : '') +
            '</div>' +
            '<div class="meta-bar">' +
              '<div><label class="lbl" style="margin:0 0 3px;font-size:10px;">فاز متصل</label>' +
                '<select class="sel" style="padding:6px 7px;font-size:11px;" data-meta-phase="' + esc(m.ip) + '">' +
                  '<option value="none"' + (ph === 'none' ? ' selected' : '') + '>نامشخص</option>' +
                  '<option value="L1"' + (ph === 'L1' ? ' selected' : '') + '>فاز L1</option>' +
                  '<option value="L2"' + (ph === 'L2' ? ' selected' : '') + '>فاز L2</option>' +
                  '<option value="L3"' + (ph === 'L3' ? ' selected' : '') + '>فاز L3</option>' +
                '</select></div>' +
              '<div><label class="lbl" style="margin:0 0 3px;font-size:10px;">توان دستی (W)</label>' +
                '<input class="inp mono" dir="ltr" type="number" min="0" max="15000" style="padding:6px 7px;font-size:11px;" value="' + esc(manW > 0 ? manW : '') + '" placeholder="' + esc(Math.round(autoW)) + '" data-meta-watt="' + esc(m.ip) + '" /></div>' +
              '<button class="btn b-sec b-sm b-auto" type="button" data-save-meta="' + esc(m.ip) + '">ثبت</button>' +
            '</div>' +
            '<div class="row" style="margin-top:9px;">' +
              '<a class="btn b-sky b-sm" href="/miner-viewer/' + encodeURIComponent(activeDev) + '/' + encodeURIComponent(m.ip) + '">داشبورد کامل</a>' +
              '<button class="btn b-sec b-sm" type="button" data-mact="sleep" data-mip="' + esc(m.ip) + '">توقف</button>' +
              '<button class="btn b-ok b-sm" type="button" data-mact="wake" data-mip="' + esc(m.ip) + '">شروع</button>' +
              '<button class="btn b-warn b-sm" type="button" data-mact="reboot" data-mip="' + esc(m.ip) + '">ریبوت</button>' +
            '</div>' +
          '</div>';
        }).join('');
      }
    }

    // TAB 3: SETTINGS
    document.querySelectorAll('[data-set-phase]').forEach(btn => {
      const p = Number(btn.getAttribute('data-set-phase'));
      btn.className = 'btn b-sm ' + (p === phCount ? 'b-sky' : 'b-sec');
    });
    document.getElementById('prot-summary').innerHTML =
      'حفاظت دما: <b>' + (prot.tProt !== false ? ('فعال تا ' + esc(prot.tLim ?? 70) + '°C') : 'غیرفعال') + '</b> · ' +
      'حفاظت ولتاژ: <b>' + (prot.vProt !== false ? (esc(prot.vMin ?? 185) + '–' + esc(prot.vMax ?? 250) + 'V') : 'غیرفعال') + '</b> · ' +
      'نسخه باکس: <b class="mono" dir="ltr">v' + esc(d.fwVer || '-') + '</b>' +
      (d.resetReason ? (' · آخرین ریست: <b class="mono" dir="ltr">' + esc(d.resetReason) + '</b>') : '');

    if (!protDirty) {
      document.getElementById('cfg-tprot').value = prot.tProt !== false ? '1' : '0';
      document.getElementById('cfg-tlim').value = prot.tLim ?? 70;
      document.getElementById('cfg-toff').value = prot.tOff ?? 0;
      document.getElementById('cfg-vprot').value = prot.vProt !== false ? '1' : '0';
      document.getElementById('cfg-vmin').value = prot.vMin ?? 185;
      document.getElementById('cfg-vmax').value = prot.vMax ?? 250;
      document.getElementById('cfg-vrest').value = prot.vRest ?? 15;
      document.getElementById('cfg-pdelay').value = prot.pwrDelay ?? 5;
    }

    // Calibration miner options
    const calMinerSel = document.getElementById('cal-miner');
    if (document.activeElement !== calMinerSel) {
      const opts = miners.map(m => {
        const psu = m.psu || {};
        const vin = Number(psu.vin || m.vin || 0);
        const src = psu.vinSrc || (vin > 0 ? 'unknown' : '');
        const ok = src === 'psu' && vin > 100;
        const lbl = ok ? ('PSU: ' + vin.toFixed(1) + 'V') : (src === 'esp' ? 'ESP only' : 'No PSU sensor');
        return '<option value="' + esc(m.ip) + '" data-vin="' + esc(vin) + '" data-src="' + esc(src) + '">' + esc(m.ip) + ' — ' + esc(m.model || m.brand || 'ASIC') + ' (' + esc(lbl) + ')</option>';
      }).join('');
      const prevVal = calMinerSel.value;
      calMinerSel.innerHTML = opts || '<option value="">ماینری شناسایی نشده</option>';
      if (prevVal) calMinerSel.value = prevVal;
    }

    // Schedules list
    document.getElementById('sched-count-badge').textContent = scheds.length + ' قانون';
    const scEl = document.getElementById('sched-list');
    if (!scheds.length) {
      scEl.innerHTML = '<div style="font-size:11.5px;color:var(--muted);padding:4px 0;">برنامه زمان‌بندی ثبت نشده است.</div>';
    } else {
      scEl.innerHTML = scheds.map((s, idx) => {
        const en = s.enabled !== false;
        const kindTxt = s.kind === 'weekly' ? ('هفتگی: ' + daysMaskFa(Number(s.daysMask || 0))) : (s.kind === 'date_range' ? 'بازه تاریخی' : 'روزانه');
        const rangeTxt = s.kind === 'date_range'
          ? (new Date(Number(s.startEpoch || 0) * 1000).toLocaleDateString('fa-IR') + ' تا ' + new Date(Number(s.endEpoch || 0) * 1000).toLocaleDateString('fa-IR'))
          : (fmtMinClock(s.startMin) + ' تا ' + fmtMinClock(s.endMin));
        const actBadge = s.action === 'run_window' ? '<span class="badge bg-ok">بازه روشن</span>' : '<span class="badge bg-err">بازه خاموش</span>';
        return '<div class="sched-item">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;">' +
            '<b style="font-size:12.5px;">' + esc(s.name || ('قانون #' + (idx + 1))) + '</b>' + actBadge +
          '</div>' +
          '<div style="font-size:11px;color:var(--muted);margin-bottom:7px;">' + esc(kindTxt) + ' · <span class="mono" dir="ltr">' + esc(rangeTxt) + '</span></div>' +
          '<div class="row">' +
            '<button class="btn b-sm ' + (en ? 'b-ok' : 'b-sec') + '" type="button" data-sc-toggle="' + idx + '">' + (en ? 'فعال (غیرفعال کن)' : 'غیرفعال (فعال کن)') + '</button>' +
            '<button class="btn b-err b-sm b-auto" type="button" data-sc-del="' + idx + '">حذف</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    // TAB 4: CHARTS & LOGS
    const cutoff = chartRangeMin > 0 ? (now - chartRangeMin * 60000) : 0;
    const hPts = cutoff > 0 ? histAll.filter(p => Number(p.ts || 0) >= cutoff) : histAll;
    const vSeries = [{ key: 'v1', color: '#38bdf8', label: 'L1', allowZero: false }];
    if (phCount >= 2) vSeries.push({ key: 'v2', color: '#a78bfa', label: 'L2', allowZero: false });
    if (phCount >= 3) vSeries.push({ key: 'v3', color: '#34d399', label: 'L3', allowZero: false });
    document.getElementById('charts-wrap').innerHTML =
      buildSvgLineChart(hPts, [{ key: 'temp', color: '#f59e0b', label: 'دمای باکس' }], 'روند دمای داخل باکس', '°C', 124) +
      buildSvgLineChart(hPts, vSeries, 'روند ولتاژ فازها', 'V', 128) +
      buildSvgLineChart(hPts, [{ key: 'totalTH', color: '#10b981', label: 'کل هش‌ریت', allowZero: true }], 'روند مجموع هش‌ریت ماینرها', 'TH/s', 118);

    const cEl = document.getElementById('conn-log-list');
    if (!connHist.length) {
      cEl.innerHTML = '<div style="font-size:11.5px;color:var(--muted);">هنوز قطعی/اتصالی ثبت نشده است.</div>';
    } else {
      cEl.innerHTML = connHist.slice(0, 15).map(c => {
        const up = c.state === 'online';
        return '<div class="log-row">' +
          '<div><span class="badge ' + (up ? 'bg-ok' : 'bg-err') + '">' + (up ? 'اتصال' : 'قطع') + '</span> ' + esc(c.reason || '-') + (c.durMs ? (' (' + esc(fmtDur(c.durMs / 1000)) + ')') : '') + '</div>' +
          '<span style="font-size:10px;color:#64748b;white-space:nowrap;">' + esc(new Date(c.ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })) + '</span>' +
        '</div>';
      }).join('');
    }

    const evEl = document.getElementById('events-log-list');
    if (!events.length) {
      evEl.innerHTML = '<div style="font-size:11.5px;color:var(--muted);">هنوز رخدادی ثبت نشده است.</div>';
    } else {
      evEl.innerHTML = events.slice(0, 25).map(ev => {
        const cls = ev.kind === 'err' ? 'bg-err' : (ev.kind === 'warn' ? 'bg-warn' : 'bg-sky');
        const lbl = ev.kind === 'err' ? 'خطا' : (ev.kind === 'warn' ? 'هشدار' : 'گزارش');
        return '<div class="log-row">' +
          '<div><span class="badge ' + cls + '" style="margin-left:5px;">' + lbl + '</span>' + esc(ev.text || '') + '</div>' +
          '<span style="font-size:10px;color:#64748b;white-space:nowrap;">' + esc(new Date(ev.ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })) + '</span>' +
        '</div>';
      }).join('');
    }

    // TAB 5: ACCOUNT
    document.getElementById('acc-info').innerHTML =
      'کاربر: <b class="mono" dir="ltr">' + esc((stateData.user && stateData.user.username) || '-') + '</b><br/>' +
      'باکس فعال: <b class="mono" dir="ltr">' + esc(activeDev) + '</b><br/>' +
      'نسخه سرور: <b class="mono" dir="ltr">v9.13</b> · نسخه فریمور باکس: <b class="mono" dir="ltr">v' + esc(d.fwVer || '-') + '</b>';
  }

  // Event bindings
  document.getElementById('box-select').addEventListener('change', e => {
    activeDev = e.target.value;
    protDirty = false;
    render();
  });
  document.getElementById('btn-refresh').addEventListener('click', () => {
    loadState();
    showToast('وضعیت بروزرسانی شد.', 'ok');
  });

  // Home relay inline confirm
  const askRelayConfirm = (msg, fn) => {
    pendingRelayAction = fn;
    document.getElementById('relay-confirm-msg').textContent = msg;
    document.getElementById('relay-confirm-bar').style.display = 'block';
  };
  document.getElementById('relay-confirm-no').addEventListener('click', () => {
    pendingRelayAction = null;
    document.getElementById('relay-confirm-bar').style.display = 'none';
  });
  document.getElementById('relay-confirm-yes').addEventListener('click', async () => {
    const fn = pendingRelayAction;
    pendingRelayAction = null;
    document.getElementById('relay-confirm-bar').style.display = 'none';
    if (fn) await fn();
  });
  document.getElementById('btn-relay-on').addEventListener('click', () => {
    if (!activeDev) return;
    askRelayConfirm('برق ماینرها (کنتاکتور) روشن شود؟', async () => {
      await postApi('/api/relay', { deviceId: activeDev, state: true }, 'فرمان روشن کردن کنتاکتور ارسال شد.');
      setTimeout(loadState, 600);
    });
  });
  document.getElementById('btn-relay-off').addEventListener('click', () => {
    if (!activeDev) return;
    askRelayConfirm('برق ماینرها (کنتاکتور) خاموش شود؟', async () => {
      await postApi('/api/relay', { deviceId: activeDev, state: false }, 'فرمان خاموش کردن کنتاکتور ارسال شد.');
      setTimeout(loadState, 600);
    });
  });
  document.getElementById('home-test60-btn').addEventListener('click', () => {
    if (!activeDev) return;
    postApi('/api/relay', { deviceId: activeDev, state: true, mode: 'test_60s' }, 'تست ۶۰ ثانیه‌ای رله ارسال شد.');
  });

  // Miners tab controls
  document.getElementById('btn-scan-miners').addEventListener('click', () => {
    if (!activeDev) return;
    postApi('/api/miner', { deviceId: activeDev, action: 'scan' }, 'دستور اسکن مجدد ماینرها ارسال شد.');
  });
  document.getElementById('miner-search').addEventListener('input', e => {
    minerSearch = e.target.value;
    render();
  });
  document.getElementById('miner-filters').addEventListener('click', e => {
    const btn = e.target.closest('[data-mfilt]');
    if (!btn) return;
    minerFilter = btn.getAttribute('data-mfilt');
    document.querySelectorAll('#miner-filters .chip').forEach(c => c.classList.toggle('active', c === btn));
    render();
  });
  document.getElementById('miner-confirm-no').addEventListener('click', () => {
    pendingMinerAction = null;
    document.getElementById('miner-confirm-box').style.display = 'none';
  });
  document.getElementById('miner-confirm-yes').addEventListener('click', async () => {
    const fn = pendingMinerAction;
    pendingMinerAction = null;
    document.getElementById('miner-confirm-box').style.display = 'none';
    if (fn) await fn();
  });
  document.getElementById('miners-list').addEventListener('click', async e => {
    const metaBtn = e.target.closest('[data-save-meta]');
    if (metaBtn) {
      const ip = metaBtn.getAttribute('data-save-meta');
      const phEl = document.querySelector('[data-meta-phase="' + ip + '"]');
      const wEl = document.querySelector('[data-meta-watt="' + ip + '"]');
      const phase = phEl ? phEl.value : 'none';
      const manualWatt = wEl && wEl.value !== '' ? Number(wEl.value) : 0;
      const r = await postApi('/api/miner-meta', { deviceId: activeDev, ip, phase, manualWatt }, 'فاز و توان دستی ماینر ذخیره شد.');
      if (r) setTimeout(loadState, 300);
      return;
    }
    const actBtn = e.target.closest('[data-mact]');
    if (actBtn) {
      const ip = actBtn.getAttribute('data-mip');
      const act = actBtn.getAttribute('data-mact');
      if (act === 'reboot' || act === 'sleep') {
        pendingMinerAction = () => postApi('/api/miner', { deviceId: activeDev, ip, action: act }, 'فرمان ' + (act === 'reboot' ? 'ریبوت' : 'توقف') + ' برای ' + ip + ' ارسال شد.');
        document.getElementById('miner-confirm-msg').textContent = (act === 'reboot' ? 'ماینر ' : 'توقف (Sleep) ماینر ') + ip + ' انجام شود؟';
        document.getElementById('miner-confirm-box').style.display = 'block';
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        postApi('/api/miner', { deviceId: activeDev, ip, action: act }, 'فرمان شروع (Wake) ارسال شد.');
      }
    }
  });

  // Settings tab controls
  document.getElementById('phase-switch-grid').addEventListener('click', async e => {
    const btn = e.target.closest('[data-set-phase]');
    if (!btn || !activeDev) return;
    const phaseCount = Number(btn.getAttribute('data-set-phase'));
    await postApi('/api/config', { deviceId: activeDev, config: { phaseCount } }, 'تعداد فاز روی ' + phaseCount + ' تنظیم شد.');
    setTimeout(loadState, 400);
  });
  document.getElementById('btn-test60').addEventListener('click', () => {
    if (activeDev) postApi('/api/relay', { deviceId: activeDev, state: true, mode: 'test_60s' }, 'تست ۶۰ ثانیه‌ای رله ارسال شد.');
  });
  document.getElementById('btn-unlock-box').addEventListener('click', () => {
    if (activeDev) postApi('/api/config', { deviceId: activeDev, config: { unlock: true } }, 'دستور باز کردن قفل دما ارسال شد.');
  });
  document.getElementById('btn-reboot-box').addEventListener('click', () => {
    if (activeDev) postApi('/api/config', { deviceId: activeDev, config: { reboot: true, otaHold: true, otaHoldSec: 300 } }, 'دستور ریبوت باکس با حفظ برق ماینرها ارسال شد.');
  });

  const protForm = document.getElementById('prot-form');
  protForm.addEventListener('input', () => { protDirty = true; });
  protForm.addEventListener('change', () => { protDirty = true; });
  protForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!activeDev) return;
    const cfg = {
      tempProtEnabled: document.getElementById('cfg-tprot').value === '1',
      tempLimit: Number(document.getElementById('cfg-tlim').value),
      tempOffset: Number(document.getElementById('cfg-toff').value),
      voltProtEnabled: document.getElementById('cfg-vprot').value === '1',
      voltMin: Number(document.getElementById('cfg-vmin').value),
      voltMax: Number(document.getElementById('cfg-vmax').value),
      voltRestoreSec: Number(document.getElementById('cfg-vrest').value),
      powerOnDelaySec: Number(document.getElementById('cfg-pdelay').value)
    };
    const r = await postApi('/api/config', { deviceId: activeDev, config: cfg }, 'تنظیمات حفاظت ذخیره و ارسال شد.');
    if (r) { protDirty = false; setTimeout(loadState, 500); }
  });

  // Software voltage calibration
  document.getElementById('btn-cal-manual').addEventListener('click', () => {
    if (!activeDev) return;
    const calPhase = Number(document.getElementById('cal-phase').value || 0);
    const calTargetV = Number(document.getElementById('cal-v').value || 0);
    if (!Number.isFinite(calTargetV) || calTargetV < 100 || calTargetV > 280) {
      showToast('ولتاژ دقیق مولتی‌متر باید بین ۱۰۰ تا ۲۸۰ ولت باشد.', 'err');
      return;
    }
    postApi('/api/config', { deviceId: activeDev, config: { calPhase, calTargetV } }, 'کالیبراسیون دستی (' + calTargetV + 'V) ارسال شد.');
  });
  document.getElementById('btn-cal-miner').addEventListener('click', () => {
    if (!activeDev) return;
    const sel = document.getElementById('cal-miner');
    if (!sel.value) { showToast('ابتدا یک ماینر انتخاب کنید.', 'err'); return; }
    const opt = sel.options[sel.selectedIndex];
    const vin = Number(opt ? opt.getAttribute('data-vin') : 0);
    const src = opt ? (opt.getAttribute('data-src') || '') : '';
    if (src !== 'psu' || vin <= 100) {
      showToast('این ماینر سنسور واقعی ولتاژ PSU ندارد؛ از مولتی‌متر دستی استفاده کنید.', 'err');
      return;
    }
    const calPhase = Number(document.getElementById('cal-phase').value || 0);
    postApi('/api/config', { deviceId: activeDev, config: { calPhase, calTargetV: vin } }, 'کالیبراسیون از روی PSU ماینر (' + vin + 'V) ارسال شد.');
  });
  document.getElementById('btn-cal-reset').addEventListener('click', () => {
    if (!activeDev) return;
    postApi('/api/config', { deviceId: activeDev, config: { calReset: true } }, 'بازگشت ضریب ولتاژ به پیش‌فرض ارسال شد.');
  });

  // Schedules
  document.getElementById('sc-kind').addEventListener('change', e => {
    const v = e.target.value;
    document.getElementById('sc-time-wrap').style.display = v === 'date_range' ? 'none' : 'grid';
    document.getElementById('sc-days-wrap').style.display = v === 'weekly' ? 'block' : 'none';
    document.getElementById('sc-date-wrap').style.display = v === 'date_range' ? 'grid' : 'none';
  });
  document.getElementById('sched-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (!activeDev || !stateData) return;
    const kind = document.getElementById('sc-kind').value;
    let daysMask = 127;
    if (kind === 'weekly') {
      daysMask = 0;
      document.querySelectorAll('#sc-days-list input:checked').forEach(ch => { daysMask |= Number(ch.value || 0); });
      if (!daysMask) { showToast('حداقل یک روز هفته را انتخاب کنید.', 'err'); return; }
    }
    let startEpoch = 0, endEpoch = 0;
    if (kind === 'date_range') {
      const ds = document.getElementById('sc-dstart').value;
      const de = document.getElementById('sc-dend').value;
      if (!ds || !de) { showToast('تاریخ شروع و پایان را انتخاب کنید.', 'err'); return; }
      startEpoch = Math.floor(new Date(ds + 'T00:00:00').getTime() / 1000);
      endEpoch = Math.floor(new Date(de + 'T23:59:59').getTime() / 1000);
    }
    const list = ((stateData.schedulesByDevice && stateData.schedulesByDevice[activeDev]) || []).slice();
    if (list.length >= 8) { showToast('حداکثر ۸ قانون زمان‌بندی مجاز است.', 'err'); return; }
    list.push({
      id: 's' + Date.now(),
      enabled: true,
      name: document.getElementById('sc-name').value.trim() || ('قانون ' + (list.length + 1)),
      kind,
      action: document.getElementById('sc-action').value,
      daysMask,
      startMin: parseClockMin(document.getElementById('sc-start').value),
      endMin: parseClockMin(document.getElementById('sc-end').value),
      startEpoch,
      endEpoch
    });
    const r = await postApi('/api/schedule', { deviceId: activeDev, schedules: list }, 'قانون زمان‌بندی اضافه شد.');
    if (r) { document.getElementById('sc-name').value = ''; setTimeout(loadState, 350); }
  });
  document.getElementById('sched-list').addEventListener('click', async e => {
    const tBtn = e.target.closest('[data-sc-toggle]');
    const dBtn = e.target.closest('[data-sc-del]');
    if (!tBtn && !dBtn) return;
    const list = ((stateData && stateData.schedulesByDevice && stateData.schedulesByDevice[activeDev]) || []).slice();
    if (dBtn) {
      list.splice(Number(dBtn.getAttribute('data-sc-del')), 1);
    } else if (tBtn) {
      const idx = Number(tBtn.getAttribute('data-sc-toggle'));
      if (list[idx]) list[idx] = Object.assign({}, list[idx], { enabled: list[idx].enabled === false });
    }
    const r = await postApi('/api/schedule', { deviceId: activeDev, schedules: list }, 'برنامه زمان‌بندی بروزرسانی شد.');
    if (r) setTimeout(loadState, 350);
  });

  // Logs & Charts
  document.getElementById('chart-ranges').addEventListener('click', e => {
    const btn = e.target.closest('[data-rng]');
    if (!btn) return;
    chartRangeMin = Number(btn.getAttribute('data-rng') || 0);
    document.querySelectorAll('#chart-ranges .chip').forEach(c => c.classList.toggle('active', c === btn));
    render();
  });
  document.getElementById('btn-copy-diag').addEventListener('click', async () => {
    if (!stateData || !activeDev) return;
    const d = (stateData.devices && stateData.devices[activeDev]) || {};
    const m = (stateData.minersByDevice && stateData.minersByDevice[activeDev]) || [];
    const txt = 'SilentSho Diagnostic Report\\nBox: ' + activeDev + '\\nFW: ' + (d.fwVer || '-') +
      '\\nStatus: ' + (d.status || '-') + ' | Relay: ' + (d.relay ? 'ON' : 'OFF') +
      '\\nTemp: ' + (d.temp ?? '-') + 'C | V: ' + [d.v1, d.v2, d.v3].filter(x => x != null).join('/') +
      '\\nRSSI: ' + (d.rssi ?? '-') + ' dBm | Miners: ' + m.length +
      '\\nErrors: ' + (m.filter(x => x.err).map(x => x.ip + '=' + x.err).join(', ') || 'None');
    try {
      await navigator.clipboard.writeText(txt);
      showToast('گزارش تشخیصی کپی شد.', 'ok');
    } catch (e) {
      showToast('مرورگر اجازه کپی نداد.', 'err');
    }
  });

  // Full Web Bluetooth Dashboard (properly separating iOS Safari vs HTTP non-HTTPS vs HTTPS Android Chrome)
  const BLE_SVC = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  const BLE_RX  = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
  const BLE_TX  = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  let bleRxChar = null;
  let bleDevice = null;
  let bleRxLineBuf = '';
  const bleTextDecoder = new TextDecoder();
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const hasWebBle = !!(navigator && navigator.bluetooth);
  const bleLog = txt => {
    const el = document.getElementById('ble-log');
    if (el) { el.textContent = (el.textContent + '\\n' + txt).slice(-2200); el.scrollTop = el.scrollHeight; }
  };
  document.getElementById('cur-origin-txt').textContent = location.origin;
  const bleCapBadge = document.getElementById('ble-cap-badge');
  if (isIOS) {
    document.getElementById('ble-ios-note').style.display = 'block';
    document.getElementById('ble-connect-btn').disabled = true;
    bleCapBadge.textContent = 'iOS Safari';
    bleCapBadge.className = 'badge bg-warn mono';
    bleLog('iOS Safari does not expose Web Bluetooth. Use nRF Connect / Bluefy / Wi-Fi 192.168.4.1.');
  } else if (!hasWebBle) {
    document.getElementById('ble-http-note').style.display = 'block';
    document.getElementById('ble-connect-btn').disabled = true;
    bleCapBadge.textContent = location.protocol === 'https:' ? 'UNSUPPORTED' : 'HTTP ONLY';
    bleCapBadge.className = 'badge bg-warn mono';
    bleLog(location.protocol === 'https:' ? 'Browser does not support Web Bluetooth.' : 'Disabled on HTTP (' + location.origin + '). Use HTTPS for Chrome Web Bluetooth OR use nRF Connect / Serial Bluetooth Terminal (LE tab).');
  } else {
    bleCapBadge.textContent = 'READY (HTTPS)';
    bleCapBadge.className = 'badge bg-ok mono';
    bleLog('Web Bluetooth ready! Tap Connect to scan SilentSho-BLE-...');
  }
  const setBleBtns = on => {
    [
      'ble-disconnect-btn','ble-dash-btn','ble-status-btn','ble-miners-btn',
      'ble-on-btn','ble-off-btn','ble-test-btn','ble-unlock-btn','ble-scan-btn','ble-reboot-btn',
      'ble-prot-save-btn','ble-cal-btn','ble-calreset-btn','ble-wifi-btn','ble-wifiscan-btn','ble-setpin-btn'
    ].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.disabled = !on;
    });
    document.querySelectorAll('[data-ble-phase]').forEach(b => { b.disabled = !on; });
  };
  const renderBleDash = d => {
    const rEl = document.getElementById('bd-relay');
    rEl.textContent = d.relay ? 'ON' : 'OFF';
    rEl.style.color = d.relay ? '#34d399' : '#fb7185';
    document.getElementById('bd-fw').textContent = 'ID: ' + (d.id || '-') + ' · v' + (d.fw || '-');
    document.getElementById('bd-temp').textContent = d.sOk ? (d.t + ' °C') : 'ERR';
    document.getElementById('bd-lock').textContent = d.tLock ? 'THERMAL' : (d.vLock ? ('VOLT:' + (d.vRsn || 'ERR')) : (d.bench ? 'TEST60' : (d.otaHold ? 'OTA_HOLD' : 'NORMAL')));
    document.getElementById('bd-v1').textContent = (d.v1 ?? '-') + ' V';
    document.getElementById('bd-s1').textContent = 'rms:' + (d.rms1 ?? '-') + ' sc:' + (d.sc1 ?? '-');
    document.getElementById('bd-v23').textContent = (d.v2 ?? '-') + ' / ' + (d.v3 ?? '-') + ' V';
    document.getElementById('bd-ph').textContent = 'Phases: ' + (d.ph ?? '-') + (d.vRem ? (' · wait:' + d.vRem + 's') : '');
    document.getElementById('bd-ip').textContent = d.ip || 'NO WIFI';
    document.getElementById('bd-rssi').textContent = (d.ssid || '-') + ' (' + (d.rssi ?? '-') + ' dBm)';
    document.getElementById('bd-mqtt').textContent = (d.mqtt ? 'MQTT UP' : 'MQTT DOWN') + ' · ' + (d.miners ?? 0) + 'M';
    document.getElementById('bd-up').textContent = 'UP: ' + (d.up ?? 0) + 's';
    if (d.tProt !== undefined) document.getElementById('bp-tprot').value = d.tProt ? '1' : '0';
    if (d.tLim !== undefined) document.getElementById('bp-tlim').value = d.tLim;
    if (d.tOff !== undefined) document.getElementById('bp-toff').value = d.tOff;
    if (d.vProt !== undefined) document.getElementById('bp-vprot').value = d.vProt ? '1' : '0';
    if (d.vMin !== undefined) document.getElementById('bp-vmin').value = d.vMin;
    if (d.vMax !== undefined) document.getElementById('bp-vmax').value = d.vMax;
    if (d.vRest !== undefined) document.getElementById('bp-vrest').value = d.vRest;
    if (d.pDel !== undefined) document.getElementById('bp-pdel').value = d.pDel;
  };
  const renderBleMiners = list => {
    const box = document.getElementById('ble-miners-list');
    if (!Array.isArray(list) || !list.length) {
      box.textContent = 'هیچ ماینری روی شبکه محلی باکس یافت نشد (دکمه اسکن ماینر را بزنید).';
      return;
    }
    box.innerHTML = list.map(m =>
      '<div class="ble-miner-row">' +
        '<b>' + esc(m.ip || '-') + '</b> · ' + esc(m.model || 'ASIC') +
        '<br/>TH: ' + esc(m.th ?? 0) + ' | W: ' + esc(m.w ?? 0) + ' | T: ' + esc(m.t ?? 0) + 'C' +
        (m.err ? (' | <span style="color:#fb7185;">ERR:' + esc(m.err) + '</span>') : '') +
      '</div>'
    ).join('');
  };
  const handleBleLine = rawLine => {
    const line = String(rawLine || '').trim();
    if (!line) return;
    if (line.charAt(0) === '{') {
      try {
        const obj = JSON.parse(line);
        if (obj && obj.id !== undefined && obj.v1 !== undefined) {
          renderBleDash(obj);
          bleLog('< [DASH JSON updated]');
          return;
        }
        if (obj && Array.isArray(obj.miners)) {
          renderBleMiners(obj.miners);
          bleLog('< [MINERS JSON: ' + obj.miners.length + ']');
          return;
        }
        if (obj && Array.isArray(obj.wifiScan)) {
          bleLog('< WiFi Scan: ' + obj.wifiScan.map(w => w.ssid + '(' + w.rssi + ')').join(', '));
          return;
        }
      } catch (e) {}
    }
    bleLog('< ' + line);
  };
  const bleSend = async cmd => {
    if (!bleRxChar) return;
    try {
      await bleRxChar.writeValue(new TextEncoder().encode(cmd + '\\n'));
      bleLog('> ' + cmd.replace(/^(ON|OFF|TEST60|UNLOCK|SCAN|REBOOT|PHASE|PROT|CAL|CALRESET|WIFI|SETPIN)\\s+\\S+/, '$1 ****'));
    } catch (e) { bleLog('ERR write: ' + e.message); }
  };
  document.getElementById('ble-connect-btn').addEventListener('click', async () => {
    try {
      bleLog('Scanning SilentSho-BLE-...');
      bleDevice = await navigator.bluetooth.requestDevice({
        filters: [{ services: [BLE_SVC] }],
        optionalServices: [BLE_SVC]
      });
      bleDevice.addEventListener('gattserverdisconnected', () => { bleRxChar = null; bleRxLineBuf = ''; setBleBtns(false); bleCapBadge.textContent = 'DISCONNECTED'; bleCapBadge.className = 'badge bg-warn mono'; bleLog('Disconnected.'); });
      const srv = await bleDevice.gatt.connect();
      const svc = await srv.getPrimaryService(BLE_SVC);
      bleRxChar = await svc.getCharacteristic(BLE_RX);
      const tx = await svc.getCharacteristic(BLE_TX);
      await tx.startNotifications();
      tx.addEventListener('characteristicvaluechanged', ev => {
        bleRxLineBuf += bleTextDecoder.decode(ev.target.value, { stream: true });
        let nlIdx;
        while ((nlIdx = bleRxLineBuf.indexOf('\\n')) >= 0) {
          const line = bleRxLineBuf.slice(0, nlIdx);
          bleRxLineBuf = bleRxLineBuf.slice(nlIdx + 1);
          handleBleLine(line);
        }
        if (bleRxLineBuf.length > 4096) bleRxLineBuf = bleRxLineBuf.slice(-512);
      });
      setBleBtns(true);
      bleCapBadge.textContent = 'CONNECTED';
      bleCapBadge.className = 'badge bg-ok mono';
      bleLog('Connected to ' + (bleDevice.name || 'SilentSho BLE'));
      bleSend('DASH');
    } catch (e) {
      bleLog('ERR: ' + e.message);
    }
  });
  document.getElementById('ble-disconnect-btn').addEventListener('click', () => {
    try { if (bleDevice && bleDevice.gatt && bleDevice.gatt.connected) bleDevice.gatt.disconnect(); } catch (e) {}
  });
  const blePin = () => (document.getElementById('ble-pin-inp').value || '').trim();
  document.getElementById('ble-dash-btn').addEventListener('click', () => bleSend('DASH'));
  document.getElementById('ble-status-btn').addEventListener('click', () => bleSend('STATUS'));
  document.getElementById('ble-miners-btn').addEventListener('click', () => bleSend('MINERS'));
  document.getElementById('ble-on-btn').addEventListener('click', () => bleSend('ON ' + blePin()));
  document.getElementById('ble-off-btn').addEventListener('click', () => bleSend('OFF ' + blePin()));
  document.getElementById('ble-test-btn').addEventListener('click', () => bleSend('TEST60 ' + blePin()));
  document.getElementById('ble-unlock-btn').addEventListener('click', () => bleSend('UNLOCK ' + blePin()));
  document.getElementById('ble-scan-btn').addEventListener('click', () => bleSend('SCAN ' + blePin()));
  document.getElementById('ble-reboot-btn').addEventListener('click', () => bleSend('REBOOT ' + blePin()));
  document.querySelectorAll('[data-ble-phase]').forEach(btn => {
    btn.addEventListener('click', () => {
      bleSend('PHASE ' + blePin() + ' ' + btn.getAttribute('data-ble-phase'));
      setTimeout(() => bleSend('DASH'), 500);
    });
  });
  document.getElementById('ble-prot-save-btn').addEventListener('click', () => {
    const cmd = 'PROT ' + blePin() + ' ' +
      document.getElementById('bp-tprot').value + ' ' +
      document.getElementById('bp-tlim').value + ' ' +
      document.getElementById('bp-toff').value + ' ' +
      document.getElementById('bp-vprot').value + ' ' +
      document.getElementById('bp-vmin').value + ' ' +
      document.getElementById('bp-vmax').value + ' ' +
      document.getElementById('bp-vrest').value + ' ' +
      document.getElementById('bp-pdel').value;
    bleSend(cmd);
    setTimeout(() => bleSend('DASH'), 500);
  });
  document.getElementById('ble-cal-btn').addEventListener('click', () => {
    const v = Number(document.getElementById('bc-volt').value || 0);
    if (!Number.isFinite(v) || v < 100 || v > 280) { showToast('ولتاژ دقیق مولتی‌متر باید بین ۱۰۰ تا ۲۸۰ ولت باشد.', 'err'); return; }
    bleSend('CAL ' + blePin() + ' ' + document.getElementById('bc-phase').value + ' ' + v);
    setTimeout(() => bleSend('DASH'), 500);
  });
  document.getElementById('ble-calreset-btn').addEventListener('click', () => {
    bleSend('CALRESET ' + blePin());
    setTimeout(() => bleSend('DASH'), 500);
  });
  document.getElementById('ble-wifi-btn').addEventListener('click', () => {
    const ws = (document.getElementById('bw-ssid').value || '').trim();
    const wp = (document.getElementById('bw-pass').value || '');
    if (!ws) { showToast('نام وای‌فای (SSID) را وارد کنید.', 'err'); return; }
    bleSend('WIFI ' + blePin() + ' ' + ws + ' ' + wp);
  });
  document.getElementById('ble-wifiscan-btn').addEventListener('click', () => bleSend('WIFISCAN'));
  document.getElementById('ble-setpin-btn').addEventListener('click', () => {
    const np = (document.getElementById('bw-newpin').value || '').trim();
    if (np.length < 4 || np.length > 12) { showToast('پین جدید باید ۴ تا ۱۲ حرف/عدد باشد.', 'err'); return; }
    bleSend('SETPIN ' + blePin() + ' ' + np);
  });

  // Auth & polling
  document.getElementById('app-login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = document.getElementById('app-login-err');
    errEl.style.display = 'none';
    const u = document.getElementById('app-u').value.trim();
    const p = document.getElementById('app-p').value;
    try {
      const r = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ username: u, password: p })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        errEl.textContent = j.error || 'نام کاربری یا رمز عبور اشتباه است.';
        errEl.style.display = 'block';
        return;
      }
      authEpoch++;
      loadState();
    } catch (err) {
      errEl.textContent = 'عدم دسترسی به سرور';
      errEl.style.display = 'block';
    }
  });
  document.getElementById('app-logout-btn').addEventListener('click', async () => {
    authEpoch++;
    await fetch('/api/logout', { method: 'POST', cache: 'no-store' }).catch(() => {});
    stateData = null;
    protDirty = false;
    document.getElementById('main-screen').style.display = 'none';
    document.getElementById('login-screen').style.display = 'block';
  });

  async function loadState() {
    const myEpoch = authEpoch;
    try {
      const r = await fetch('/api/state', { cache: 'no-store' });
      if (myEpoch !== authEpoch) return;
      if (r.status === 401) {
        document.getElementById('main-screen').style.display = 'none';
        document.getElementById('login-screen').style.display = 'block';
        return;
      }
      if (!r.ok) return;
      stateData = await r.json();
      if (myEpoch !== authEpoch) return;
      document.getElementById('login-screen').style.display = 'none';
      document.getElementById('main-screen').style.display = 'block';
      render();
    } catch (e) {}
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  loadState();
  setInterval(loadState, 3000);
})();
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
  const serverJs = buildServerJsCode(webPort, mqttPort, ip);
  const indexHtml = buildDashboardHtml();
  const appHtml = buildCustomerAppHtml();

  return `cat << 'UPD_EOF' > /root/update-silentsho-ui.sh
#!/usr/bin/env bash
set -e

mkdir -p /opt/silentsho-server/public /opt/silentsho-server/firmware_archive /opt/silentsho-server/ota_bins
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

cat << 'APP_EOF' > /opt/silentsho-server/public/app.html
${appHtml}
APP_EOF

ufw allow 1884/tcp || true
pm2 delete silentsho-server >/dev/null 2>&1 || true
pm2 start /opt/silentsho-server/server.js --name silentsho-server -i 1
pm2 save

echo ""
echo "=================================================="
echo "  پنل جامع، اسکنر سریع موازی ماینرها، آپدیت دائمی OTA ناوگان ضد-308 و اپ PWA مشتری v9.13 نصب شد!"
echo "  آدرس ورود به پنل وب: http://${ip}:${webPort}"
echo "  آدرس اپلیکیشن موبایل مشتری (PWA): http://${ip}:${webPort}/app"
echo "  پورت تونل مستقیم ماینر: 1884/tcp"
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
  const serverJs = buildServerJsCode(webPort, mqttPort, ip);
  const indexHtml = buildDashboardHtml();
  const appHtml = buildCustomerAppHtml();

  return `cat << 'INSTALL_EOF' > /root/install-silentsho.sh
#!/usr/bin/env bash
set -e

echo "=================================================="
echo "  نصب خودکار سرور تجاری چندکاربره SilentSho Pro v9.13 + PWA (/app) + Universal OTA + Tunnel 1884"
echo "  Ubuntu 22.04 LTS | Server IP: ${ip}"
echo "=================================================="

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg ufw mosquitto mosquitto-clients

# ۱) تنظیم فایروال ایمن (اول پورت 22 باز می‌شود تا ارتباط PuTTY قطع نشود!)
ufw allow 22/tcp
ufw allow ${mqttPort}/tcp
ufw allow ${webPort}/tcp
ufw allow 1884/tcp
ufw --force enable

# ۲) حفظ ثابت نام کاربری و رمز عبور MQTT سرور (اگر creds.json از قبل وجود دارد هرگز تغییر نمی‌کند!)
mkdir -p /opt/silentsho-server/public /opt/silentsho-server/firmware_archive /opt/silentsho-server/ota_bins
USE_USER="${user}"
USE_PASS="${pass}"
CREDS_EXISTED=0
if [ -f /opt/silentsho-server/creds.json ]; then
  U1=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('/opt/silentsho-server/creds.json','utf8'));if(c.user)process.stdout.write(c.user)}catch{}" 2>/dev/null || true)
  P1=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('/opt/silentsho-server/creds.json','utf8'));if(c.pass)process.stdout.write(c.pass)}catch{}" 2>/dev/null || true)
  if [ -n "$U1" ] && [ -n "$P1" ]; then
    USE_USER="$U1"
    USE_PASS="$P1"
    CREDS_EXISTED=1
    echo ">>> Preserving existing fixed MQTT credentials from /opt/silentsho-server/creds.json (user: $USE_USER)"
  fi
fi

if [ "$CREDS_EXISTED" -eq 0 ]; then
  if [ -z "$USE_PASS" ]; then
    echo "ERROR: No existing /opt/silentsho-server/creds.json found and MQTT password is empty! Unlock and paste your fixed MQTT password in the app first." >&2
    exit 1
  fi
  touch /etc/mosquitto/passwd
  mosquitto_passwd -b /etc/mosquitto/passwd "$USE_USER" "$USE_PASS"
  chown root:mosquitto /etc/mosquitto/passwd || true
  chmod 640 /etc/mosquitto/passwd
fi

cat << 'MOSQ_CONF' > /etc/mosquitto/conf.d/silentsho.conf
listener ${mqttPort} 0.0.0.0
allow_anonymous false
password_file /etc/mosquitto/passwd
MOSQ_CONF

systemctl enable mosquitto
systemctl restart mosquitto
systemctl is-active --quiet mosquitto && echo "Mosquitto MQTT Broker is ACTIVE on port ${mqttPort}" || echo "WARNING: Mosquitto failed to start! Check: journalctl -u mosquitto -n 30"

# ۳) نصب Node.js 20 LTS و PM2 برای پنل مدیریت تجاری
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

# ۴) ساخت اپلیکیشن سرور مرکزی و داشبورد چندکاربره
cd /opt/silentsho-server

cat << 'PKG_EOF' > package.json
{
  "name": "silentsho-pro-server",
  "version": "9.13.0",
  "private": true,
  "dependencies": {
    "express": "^4.21.2",
    "mqtt": "^5.10.1"
  }
}
PKG_EOF

npm install --omit=dev

if [ "$CREDS_EXISTED" -eq 0 ]; then
  node -e "require('fs').writeFileSync('/opt/silentsho-server/creds.json', JSON.stringify({user: process.argv[1], pass: process.argv[2]}, null, 2))" "$USE_USER" "$USE_PASS"
fi

cat << 'SRV_EOF' > server.js
${serverJs}
SRV_EOF

cat << 'HTML_EOF' > public/index.html
${indexHtml}
HTML_EOF

cat << 'APP_EOF' > public/app.html
${appHtml}
APP_EOF

pm2 delete silentsho-server >/dev/null 2>&1 || true
pm2 start /opt/silentsho-server/server.js --name silentsho-server -i 1
pm2 save
pm2 startup systemd -u root --hp /root | tail -n 1 | bash || true

echo ""
echo "=================================================="
echo "  نصب با موفقیت کامل شد!"
echo "  آدرس ورود به پنل وب: http://${ip}:${webPort}"
echo "  آدرس اپ موبایل مشتری (PWA اندروید و آیفون): http://${ip}:${webPort}/app"
echo "  نام کاربری مدیر کل (شما): admin"
echo "  رمز عبور مدیر کل و MQTT:   $USE_PASS"
echo "  نام کاربری MQTT بردها:     $USE_USER"
echo "  ورود مشتریان -> نام کاربری: کد یکتای باکس | رمز پیش‌فرض: silentsho"
echo "=================================================="
INSTALL_EOF
bash /root/install-silentsho.sh`;
}
