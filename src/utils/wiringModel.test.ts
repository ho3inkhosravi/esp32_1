import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  buildHardwareSpec,
  calculateResistors4k7,
  ESP32_38PIN_LEFT,
  ESP32_38PIN_RIGHT,
  generateStandaloneHtml,
  validateAdc1Safety,
} from './wiringModel';
import { generateEsp32Firmware } from './firmwareGenerator';
import {
  buildDashboardHtml,
  generateDashboardUpdateScript,
  generateRandomMqttPassword,
  generateServerInstallerScript,
} from './serverSetupGenerator';

test('3-phase 5V divider uses 6 divider resistors + 1 DS18B20 pull-up', () => {
  const res = calculateResistors4k7('3phase', '5v_divider');
  assert.equal(res.ds18b20Pullup, 1);
  assert.equal(res.zmptDividers, 6);
  assert.equal(res.totalRequired, 7);
  assert.equal(res.totalWithOptional, 8);
});

test('2-phase and 1-phase deactivate unused ZMPT channels and scale 4.7k resistors', () => {
  const twoPhase = buildHardwareSpec('2phase', '5v_divider');
  assert.equal(twoPhase.activeZmptCount, 2);
  assert.equal(twoPhase.resistors.totalRequired, 5);
  assert.equal(twoPhase.pins.find((p) => p.id === 'zmpt-l2')?.active, true);
  assert.equal(twoPhase.pins.find((p) => p.id === 'zmpt-l3')?.active, false);

  const onePhase = buildHardwareSpec('1phase', '5v_divider');
  assert.equal(onePhase.activeZmptCount, 1);
  assert.equal(onePhase.resistors.totalRequired, 3);
  assert.equal(onePhase.pins.find((p) => p.id === 'zmpt-l2')?.active, false);
  assert.equal(onePhase.pins.find((p) => p.id === 'zmpt-l3')?.active, false);
});

test('3.3V direct mode requires only DS18B20 4.7k pull-up resistor', () => {
  const res = calculateResistors4k7('3phase', '3v3_direct');
  assert.equal(res.zmptDividers, 0);
  assert.equal(res.totalRequired, 1);
});

test('all active ZMPT voltage pins are strictly on ADC1 and never ADC2', () => {
  for (const mode of ['3phase', '2phase', '1phase'] as const) {
    const spec = buildHardwareSpec(mode, '5v_divider');
    const check = validateAdc1Safety(spec);
    assert.equal(check.valid, true, check.violations.join('; '));
  }
});

test('powerFeedMode switches adapter guidance between Micro-USB and direct V5', () => {
  const usbSpec = buildHardwareSpec('3phase', '5v_divider', 'micro_usb');
  assert.ok(usbSpec.powerAdapterNote.includes('Micro-USB'));
  const directSpec = buildHardwareSpec('3phase', '5v_divider', 'v5_direct');
  assert.ok(directSpec.powerAdapterNote.includes('V5'));
});

test('standalone HTML generator produces valid RTL HTML with expected pins', () => {
  const html = generateStandaloneHtml('3phase', '5v_divider', 'micro_usb');
  assert.ok(html.includes('<!doctype html>'));
  assert.ok(html.includes('dir="rtl"'));
  assert.ok(html.includes('G34 (GPIO34)'));
  assert.ok(html.includes('G35 (GPIO35)'));
  assert.ok(html.includes('G32 (GPIO32)'));
  assert.ok(html.includes('4.7kΩ'));
  assert.ok(html.includes('1000µF'));
});

test('ESP32 v5 firmware outputs stealth customer / vs hidden /tech, persisted passwords, fast initial location, no NUL bytes, and valid embedded JS', () => {
  const ino = generateEsp32Firmware({
    serverIp: '185.43.33.11',
    mqttPort: 1883,
    mqttUser: 'silentsho_admin',
    mqttPass: 'TestPass987654',
    deviceId: 'workshop-1',
    phaseMode: '3phase',
    voltageSenseMode: '5v_divider',
    relayActiveHigh: true,
  });

  assert.ok(!ino.includes('\u0000'), 'C++ firmware must never contain raw NUL bytes from unescaped \\0');
  assert.ok(ino.includes("cfgApPass[0] = '\\0';"), 'Generated C++ must emit properly escaped \\0');
  assert.ok(ino.includes('webServer.send(200, "application/json", "{\\"ok\\":true}")'), 'Web responses must keep valid C++ JSON string escaping');

  assert.ok(ino.includes('#define RELAY_PIN        23'));
  assert.ok(ino.includes('#define BTN_BOOT_PIN     0'));
  assert.ok(ino.includes('#define ZMPT_L1_PIN      34'));
  assert.ok(ino.includes('#define ZMPT_L2_PIN      35'));
  assert.ok(ino.includes('#define ZMPT_L3_PIN      32'));
  assert.ok(ino.includes('#define ONE_WIRE_BUS     4'));
  assert.ok(ino.includes('#define DEFAULT_WEB_PORT    3000'));
  assert.ok(ino.includes('#define DEFAULT_AP_SSID     "SilentSho-Pro-Setup"'));
  assert.ok(ino.includes('#define DEFAULT_AP_PASS     ""'));
  assert.ok(ino.includes('void applySoftApConfig()'));
  assert.ok(ino.includes('volatile bool firstLocationSent = false;'));
  assert.ok(ino.includes('firstLocationSent ? 900000UL : 12000UL'));
  assert.ok(ino.includes('c["wPass"] = cfgWifiPass;'));
  assert.ok(ino.includes('bool wifiChanged = false;'));
  assert.ok(ino.includes('#define MAX_WIFI_PROFILES 4'));
  assert.ok(ino.includes('void applyRelayPin(bool on)'));
  assert.ok(ino.includes('TEST_60S'));
  assert.ok(ino.includes('MDNS.begin((const char*)cfgDeviceId)'));
  assert.ok(ino.includes('MDNS.addService("http", "tcp", 80)'));
  assert.ok(ino.includes('MDNS.addServiceTxt("http", "tcp", "id", (const char*)cfgDeviceId)'));
  assert.ok(ino.includes('WiFi.softAP((const char*)cfgApSsid, (const char*)nullptr, 6)'));
  assert.ok(ino.includes('ArduinoOTA.begin()'));
  assert.ok(ino.includes('/cmd/ota'));
  assert.ok(!ino.includes('Phase_Imbalance'), 'Noisy Phase_Imbalance lock must stay removed in v8');
  assert.ok(!ino.includes('voltImbalanceLimit'), 'Phase imbalance config must stay removed in v8');
  assert.ok(ino.includes('7000'));
  assert.ok(ino.includes('"185.43.33.11"'));
  assert.ok(ino.includes('0.680f'));
  assert.ok(ino.includes('xTaskCreatePinnedToCore(minerScannerTask'));
  assert.ok(ino.includes('4028'));
  assert.ok(!ino.includes('WiFiManager.h'));
  assert.ok(ino.includes('WIFI_AP_STA'));
  assert.ok(ino.includes('WiFi.setAutoReconnect(false)'));
  assert.ok(ino.includes('ESP_RST_BROWNOUT'));
  assert.ok(ino.includes('setupLocalWebServer()'));
  assert.ok(ino.includes('webServer.on("/tech"'));
  assert.ok(ino.includes('webServer.on("/api/tech-state"'));
  assert.ok(ino.includes('webServer.on("/update"'));
  assert.ok(ino.includes('serviceLocationCheckin()'));
  assert.ok(ino.includes('/api/device-checkin'));
  assert.ok(ino.includes('white-space:pre-wrap'));
  assert.ok(ino.includes('function copyLogs()'));

  const idxStruct = ino.indexOf('struct MinerInfo {');
  const idxFirstFn = ino.indexOf('void addLog(');
  assert.ok(idxStruct !== -1 && idxFirstFn !== -1 && idxStruct < idxFirstFn, 'struct MinerInfo must precede first C++ function for Arduino IDE');
  assert.ok(ino.includes('void inspectMiner(const String& ip, MinerInfo& out, String& richJsonOut);'));

  // 1) Customer-facing root / page must remain 100% stealth (zero server/MQTT/tech hints) & support multi-WiFi delete
  const htmlMatch = ino.match(/R"SILENTSHO_HTML\(([\s\S]*?)\)SILENTSHO_HTML"/);
  assert.ok(htmlMatch, 'LOCAL_HTML_PAGE raw string should be present');
  assert.ok(htmlMatch[1].includes('id="wSsid"'));
  assert.ok(htmlMatch[1].includes('id="wPass"'));
  assert.ok(htmlMatch[1].includes('id="apSsid"'));
  assert.ok(htmlMatch[1].includes('id="apPass"'));
  assert.ok(htmlMatch[1].includes('addWifi'));
  assert.ok(htmlMatch[1].includes('delWifiIdx'));
  assert.ok(!htmlMatch[1].includes('185.43.33.11'), 'Customer root page must NOT leak server IP');
  assert.ok(!htmlMatch[1].includes('mHost'), 'Customer root page must NOT contain MQTT fields');
  assert.ok(!htmlMatch[1].includes('mPass'), 'Customer root page must NOT contain MQTT pass fields');
  assert.ok(!htmlMatch[1].includes('/tech'), 'Customer root page must NOT link to /tech');
  assert.ok(!htmlMatch[1].includes('copyLogs'), 'Customer root page must NOT expose internal logs');
  const scriptMatch = htmlMatch[1].match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'LOCAL_HTML_PAGE should contain <script>');
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));

  // 2) Hidden /tech console page must include diagnostics, TEST_60S, multi-WiFi, OTA — and NO editable MQTT creds inputs
  const techMatch = ino.match(/R"SILENTSHO_TECH\(([\s\S]*?)\)SILENTSHO_TECH"/);
  assert.ok(techMatch, 'LOCAL_TECH_HTML_PAGE raw string should be present');
  assert.ok(techMatch[1].includes('/api/tech-state'));
  assert.ok(!techMatch[1].includes('id="mHost"'), '/tech must NOT expose editable MQTT Server IP input');
  assert.ok(!techMatch[1].includes('id="mPass"'), '/tech must NOT expose editable MQTT Password input');
  assert.ok(techMatch[1].includes("act('relayTest')"), '/tech must include 60s bench relay test button');
  assert.ok(techMatch[1].includes('copyLogs()'));
  assert.ok(techMatch[1].includes('saveTechWifi(event)'));
  const techScriptMatch = techMatch[1].match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(techScriptMatch, 'LOCAL_TECH_HTML_PAGE should contain <script>');
  assert.doesNotThrow(() => new vm.Script(techScriptMatch[1]));
});

test('VPS installer script enforces stealth customer isolation, admin-only legal location history, and instant first location capture', () => {
  const pw = generateRandomMqttPassword(14);
  assert.equal(pw.length, 14);

  const script = generateServerInstallerScript({
    serverIp: '185.43.33.11',
    mqttPort: 1883,
    webPort: 3000,
    mqttUser: 'silentsho_admin',
    mqttPass: pw,
  });

  const idxAllow22 = script.indexOf('ufw allow 22/tcp');
  const idxEnable = script.indexOf('ufw --force enable');
  assert.ok(idxAllow22 !== -1 && idxEnable !== -1 && idxAllow22 < idxEnable);
  assert.ok(script.includes('mosquitto_passwd'));
  assert.ok(script.includes(pw));
  assert.ok(script.includes('pm2 start server.js'));

  const srvMatch = script.match(/cat << 'SRV_EOF' > server\.js\n([\s\S]*?)\nSRV_EOF/);
  assert.ok(srvMatch, 'server.js heredoc should be present');
  assert.doesNotThrow(() => new vm.Script(srvMatch[1]));

  assert.ok(srvMatch[1].includes('const locationHistoryByDevice = {};'));
  assert.ok(srvMatch[1].includes('function pushLocationEvent('));
  assert.ok(srvMatch[1].includes("app.post('/api/device-location', requireAdmin"));
  assert.ok(srvMatch[1].includes('locationsByDevice: isAdmin ? outLocations : undefined'));
  assert.ok(srvMatch[1].includes('locationHistoryByDevice: isAdmin ? outLocHistory : undefined'));
  assert.ok(srvMatch[1].includes('firstSeenAt: Date.now()'));
  assert.ok(srvMatch[1].includes('async function triangulateWifiBssids('));
  assert.ok(srvMatch[1].includes('function evaluateRelocation('));
  assert.ok(srvMatch[1].includes('loc.customerIp = clientIp;'));
});

test('Generated dashboard HTML hides all location/admin metadata from login & customer views and validates syntax', () => {
  const html = buildDashboardHtml();
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Dashboard HTML should contain <script>');
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));

  const authSectionMatch = html.match(/<div id="auth-view"[\s\S]*?<\/div>\s*<\/div>/);
  assert.ok(authSectionMatch, 'auth-view should exist');
  assert.ok(!authSectionMatch[0].includes('مدیر کل'), 'Login screen must NOT mention admin role to customers');
  assert.ok(!authSectionMatch[0].includes('silentsho_admin'), 'Login screen must NOT leak internal usernames');

  assert.ok(html.includes('isAdmin ? renderLocationCard(id, loc, locHistory) : \'\''));
  assert.ok(html.includes('data-act="copyloc"'));
  assert.ok(html.includes('data-act="sethotspot"'));
  assert.ok(html.includes('id="my-account-form"'));
  assert.ok(html.includes('id="edit-user-form"'));
  assert.ok(html.includes('id="geo-cfg-form"'));
  assert.ok(html.includes('renderSvgChart'));
  assert.ok(html.includes('renderFleetLocationBar'));
  assert.ok(html.includes('کپی گزارش مستند مکان (حقوقی)'));

  const updateScript = generateDashboardUpdateScript({
    serverIp: '185.43.33.11',
    mqttPort: 1883,
    webPort: 3000,
    mqttUser: 'silentsho_admin',
    mqttPass: 'FallbackPass12',
  });
  assert.ok(updateScript.includes('/opt/silentsho-server/creds.json'));
  assert.ok(updateScript.includes('pm2 restart silentsho-server'));
  const updSrvMatch = updateScript.match(/cat << 'SRV_EOF' > \/opt\/silentsho-server\/server\.js\n([\s\S]*?)\nSRV_EOF/);
  assert.ok(updSrvMatch, 'update script should write server.js');
  assert.doesNotThrow(() => new vm.Script(updSrvMatch[1]));

  const updHtmlMatch = updateScript.match(/cat << 'HTML_EOF' > \/opt\/silentsho-server\/public\/index\.html\n([\s\S]*?)\nHTML_EOF/);
  assert.ok(updHtmlMatch, 'update script should write public/index.html');
  const updHtmlScriptMatch = updHtmlMatch[1].match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(updHtmlScriptMatch, 'update script HTML should contain <script>');
  assert.doesNotThrow(() => new vm.Script(updHtmlScriptMatch[1]));

  // Verify v6 firmware & backend capabilities:
  const v6Ino = generateEsp32Firmware({
    serverIp: '185.43.33.11',
    mqttPort: 1883,
    mqttUser: 'silentsho_admin',
    mqttPass: 'TestPass987654',
    deviceId: 'box-99',
    phaseMode: '3phase',
    voltageSenseMode: '5v_divider',
    relayActiveHigh: true,
  });
  assert.ok(v6Ino.includes('uint16_t voltRestoreSec = 15;'), 'Firmware must include configurable voltage stabilization timer');
  assert.ok(v6Ino.includes('bool clearThermalLockout(bool forceIgnoreHot)'), 'Firmware must require explicit unlock for latched thermal fault');
  assert.ok(v6Ino.includes('saveFlag("thLock", true);'), 'Thermal lockout must persist in NVS across power cycles');
  assert.ok(v6Ino.includes('void serviceScheduler()'), 'Firmware must include local calendar/daily scheduler engine');
  assert.ok(v6Ino.includes('void proxyWorkerTask(void* param)'), 'Firmware must include Core-0 proxy worker for remote miner Web UI');
  assert.ok(v6Ino.includes('/api/device-miners'), 'Firmware must upload deep miner telemetry to /api/device-miners');
  assert.ok(v6Ino.includes('/api/device-proxy-res'), 'Firmware must stream remote miner proxy responses to /api/device-proxy-res');
  assert.ok(v6Ino.includes('get_psu') && v6Ino.includes('/user/machine') && v6Ino.includes('/mcb/status') && v6Ino.includes('/api/v1/summary'));
  assert.ok(v6Ino.includes('executeMinerPoolsUpdate'), 'Firmware must support universal pool updates');
  assert.ok(v6Ino.includes('buildDigestAuthHeader'), 'Firmware remote proxy must support HTTP Digest auth for Antminer stock UI');

  // Verify v8 backend routes, OTA upload, config lock & auto-user provisioning (username = deviceId, password = silentsho)
  assert.ok(updSrvMatch[1].includes("const DEFAULT_BOX_USER_PASS = 'silentsho';"));
  assert.ok(updSrvMatch[1].includes('function ensureBoxUserAccount(devId)'));
  assert.ok(updSrvMatch[1].includes('const boxConfigLockUntil = {};'));
  assert.ok(updSrvMatch[1].includes("client.subscribe('silentsho/+/ota');"));
  assert.ok(updSrvMatch[1].includes("app.post('/api/ota/upload'"));
  assert.ok(updSrvMatch[1].includes("app.get('/api/device-ota/:tokenFile'"));
  assert.ok(updSrvMatch[1].includes("app.post('/api/device-miners'"));
  assert.ok(updSrvMatch[1].includes("app.post('/api/schedule'"));
  assert.ok(updSrvMatch[1].includes("app.get('/miner-viewer/:deviceId/:minerIp'"));
  assert.ok(updSrvMatch[1].includes("app.all('/miner-proxy/:deviceId/:minerIp/*'"));
  assert.ok(updSrvMatch[1].includes("app.post('/api/device-proxy-res'"));
  assert.ok(updSrvMatch[1].includes("'TEST_60S'"), 'Server must publish TEST_60S MQTT payload for bench relay test');
  assert.ok(updSrvMatch[1].includes('function isValidLanMinerIp(ip)'), 'Proxy must enforce strict private LAN IPv4 validation against SSRF');

  // Verify v8 dashboard UI elements without leaking default passwords on login screen
  assert.ok(!authSectionMatch[0].includes('silentsho'), 'Login screen must NOT reveal default customer password hint');
  assert.ok(html.includes('renderSchedulePanel(id, d, rules)'));
  assert.ok(html.includes('renderProtectionForm(id, d)'));
  assert.ok(html.includes('pr-rellogic-'));
  assert.ok(html.includes('dirtyFormCache'));
  assert.ok(html.includes('data-act="relaytest"'));
  assert.ok(!html.includes('pr-vimb-'), 'Phase imbalance form field must stay removed in v8 dashboard');
  assert.ok(html.includes('/miner-viewer/'));
  assert.ok(html.includes('miner-pool-form'));
  assert.ok(html.includes('id="user-guide-box"'));
  assert.ok(html.includes('id="guide-toggle-btn"'));
});

import {
  collectLayerTeardrops,
  generatePcbDesign,
  getPcbSheetPhysicalSizeMm,
  getPrintablePilotDrillMm,
  injectPngDpiChunk,
  setPngDpiDataUrl,
} from './pcbGenerator';
import { generatePcbA4PdfBytes, getMaxBoardCopiesPerA4 } from './pcbPdfGenerator';
import { generatePcbFiberInverseSvg, generatePcbLaserDxf } from './pcbDxfGenerator';

test('ESP32 38-pin CP2102 silkscreen map matches physical board photo (USB Top: Left CLK..GND, Right V5..3V3)', () => {
  assert.equal(ESP32_38PIN_LEFT.length, 19);
  assert.equal(ESP32_38PIN_RIGHT.length, 19);
  assert.equal(ESP32_38PIN_LEFT.length + ESP32_38PIN_RIGHT.length, 38);

  assert.deepEqual(
    ESP32_38PIN_LEFT.map((p) => p.label),
    ['CLK', 'SD0', 'SD1', 'G15', 'G2', 'G0', 'G4', 'G16', 'G17', 'G5', 'G18', 'G19', 'GND', 'G21', 'RXD', 'TXD', 'G22', 'G23', 'GND']
  );
  assert.deepEqual(
    ESP32_38PIN_RIGHT.map((p) => p.label),
    ['V5', 'CMD', 'SD3', 'SD2', 'G13', 'GND', 'G12', 'G14', 'G27', 'G26', 'G25', 'G33', 'G32', 'G35', 'G34', 'SN', 'SP', 'EN', '3V3']
  );

  // Verify key pin numbers match schematic & PCB coordinates
  assert.equal(ESP32_38PIN_RIGHT.find((p) => p.label === 'V5')?.pinNum, 1);
  assert.equal(ESP32_38PIN_RIGHT.find((p) => p.label === 'GND')?.pinNum, 6);
  assert.equal(ESP32_38PIN_RIGHT.find((p) => p.label === 'G32')?.pinNum, 13);
  assert.equal(ESP32_38PIN_RIGHT.find((p) => p.label === 'G35')?.pinNum, 14);
  assert.equal(ESP32_38PIN_RIGHT.find((p) => p.label === 'G34')?.pinNum, 15);
  assert.equal(ESP32_38PIN_RIGHT.find((p) => p.label === '3V3')?.pinNum, 19);

  assert.equal(ESP32_38PIN_LEFT.find((p) => p.label === 'G2')?.pinNum, 5);
  assert.equal(ESP32_38PIN_LEFT.find((p) => p.label === 'G0')?.pinNum, 6);
  assert.equal(ESP32_38PIN_LEFT.find((p) => p.label === 'G4')?.pinNum, 7);
  assert.equal(ESP32_38PIN_LEFT.find((p) => p.label === 'G23')?.pinNum, 18);
  assert.equal(ESP32_38PIN_LEFT.filter((p) => p.role === 'flash_no_touch').length, 3);
  assert.equal(ESP32_38PIN_RIGHT.filter((p) => p.role === 'flash_no_touch').length, 4);
});

test('Universal single-model PCB (146.0x90.2mm, enlarged printable drills, 3 simplified terminals, internal AC/snubber copper) passes strict DIY DRC across all 36 configs', () => {
  const defaultPcb = generatePcbDesign({ layerMode: 'single_layer' });
  assert.equal(defaultPcb.espWidthMode, '25.4', 'Default ESP32 row width must match user 38-pin CP2102 board (25.4mm / 10 pitches)');
  assert.equal(defaultPcb.widthMm, 146);
  assert.equal(defaultPcb.heightMm, 90.2);

  // Verify enlarged printable pilot drill centers (>= 0.90mm) for easy manual drilling
  for (const pad of defaultPcb.pads) {
    assert.ok(getPrintablePilotDrillMm(pad) >= 0.9, `Printable drill center for ${pad.id} must be >= 0.90mm`);
  }

  // Check trace thickness & elongated anti-burr pads + teardrops
  const minSignalWidth = Math.min(...defaultPcb.traces.map((t) => t.width));
  assert.ok(minSignalWidth >= 1.0, `All traces must remain sturdy DIY (>=1.00mm), got ${minSignalWidth}mm`);
  const maxTraceWidth = Math.max(...defaultPcb.traces.map((t) => t.width));
  assert.ok(maxTraceWidth <= 1.8, `Traces must stay balanced without crowding neighbors (<=1.80mm), got ${maxTraceWidth}mm`);
  const espActivePad = defaultPcb.pads.find((p) => p.id === 'esp-R-15-G34');
  assert.ok(espActivePad && espActivePad.diameter >= 2.7 && (espActivePad.height ?? 0) >= 1.5, 'Active ESP32 pads must be elongated anti-burr ovals');
  const teardrops = collectLayerTeardrops(defaultPcb, 'bottom');
  assert.ok(teardrops.length >= 12, `Expected teardrop anchor fillets on copper pads, got ${teardrops.length}`);

  for (const layerMode of ['single_layer', 'double_layer'] as const) {
    for (const espWidthMode of ['27.94', '25.4', '22.86'] as const) {
      for (const phaseMode of ['3phase', '2phase', '1phase'] as const) {
        for (const voltageSenseMode of ['5v_divider', '3v3_direct'] as const) {
          const pcb = generatePcbDesign({ layerMode, espWidthMode, phaseMode, voltageSenseMode });
          assert.equal(
            pcb.drc.passed,
            true,
            `DRC failed for ${layerMode}/${espWidthMode}/${phaseMode}/${voltageSenseMode}: shorts=[${pcb.drc.shortCircuits.join('; ')}] disc=[${pcb.drc.disconnectedNets.join('; ')}]`
          );
          assert.equal(pcb.drc.shortCircuits.length, 0);
          assert.equal(pcb.drc.disconnectedNets.length, 0);
          assert.ok(pcb.drc.minClearanceMm >= 0.6, `Clearance too tight for DIY etching / stencil: ${pcb.drc.minClearanceMm}mm`);

          // Universal single-model board always exposes all 3 ZMPT positions + simplified 3 terminals
          assert.ok(pcb.components.find((c) => c.id === 'mod-zmpt-1' && c.active));
          assert.ok(pcb.components.find((c) => c.id === 'mod-zmpt-2' && c.active));
          assert.ok(pcb.components.find((c) => c.id === 'mod-zmpt-3' && c.active));

          const terminals = pcb.components.filter((c) => c.kind === 'terminal');
          assert.equal(terminals.length, 3, 'Universal PCB must have strictly 3 simplified bottom terminals');
          assert.ok(terminals.find((c) => c.id === 'conn-5v' && c.active));
          assert.ok(terminals.find((c) => c.id === 'conn-ac-in' && c.active));
          assert.ok(terminals.find((c) => c.id === 'conn-contactor-out' && c.active));

          // Verify integrated AC Snubber (X2 104K + 100R 1W/2W + 14D431K + internal NO->A1 / N->A2 copper)
          assert.ok(pcb.components.find((c) => c.id === 'comp-snub-cap' && c.active));
          const mov = pcb.components.find((c) => c.id === 'comp-snub-mov' && c.kind === 'varistor' && c.active);
          assert.ok(mov && mov.label.includes('14D431K'));
          const rSnub = pcb.components.find((c) => c.id === 'comp-snub-res' && c.active);
          assert.ok(rSnub && rSnub.width >= 18.0, 'R_SNUB must support compact 15.0mm flat 1W/2W mounting');
          assert.ok(pcb.activeNets.includes('SNUB_A'));
          assert.ok(pcb.activeNets.includes('SNUB_MID'));
          assert.ok(pcb.activeNets.includes('AC_L1'));
          assert.ok(pcb.activeNets.includes('AC_N'));

          // Verify Fadak Box FB80005 Fit (146.0x90.2mm FR4 + 50mm Center Tall Dome + +8.2mm Protruding Apron):
          assert.equal(pcb.enclosureOuterBottomY, 82.0, 'FB80005 outer wall sits at y=82.0mm');
          assert.equal(Number((pcb.heightMm - pcb.enclosureOuterBottomY).toFixed(1)), 8.2, 'PCB must protrude +8.2mm past FB80005 wall');
          const tallDome = pcb.heightZones.find((z) => z.id === 'zone-center-tall');
          assert.ok(tallDome && tallDome.clearanceMm >= 45 && tallDome.y === 15.0 && tallDome.height === 50.0);

          const protrudingIds = new Set(['conn-5v', 'conn-ac-in', 'conn-contactor-out']);
          for (const comp of pcb.components) {
            assert.ok(comp.x >= 0 && comp.x + comp.width <= pcb.widthMm, `${comp.id} exceeds board width`);
            assert.ok(comp.y >= 0 && comp.y + comp.height <= pcb.heightMm, `${comp.id} exceeds board height`);
            assert.equal(comp.overhang, undefined, `${comp.id} must sit directly on larger 146x90.2mm FR4 without virtual overhang`);
            if (protrudingIds.has(comp.id)) {
              assert.equal(comp.kind, 'terminal');
              assert.ok(comp.y >= 80.0 && comp.y + comp.height <= pcb.heightMm, `${comp.id} must sit on protruding apron`);
              assert.ok(comp.y + comp.height > pcb.enclosureOuterBottomY, `${comp.id} must extend outside 82.0mm box wall`);
            }
          }

          // Verify >= 2.0mm spacing between ZMPT modules and Relay
          const orderedModules = ['mod-zmpt-1', 'mod-zmpt-2', 'mod-zmpt-3', 'mod-relay'].map(
            (id) => pcb.components.find((c) => c.id === id)!
          );
          for (let bi = 0; bi < orderedModules.length - 1; bi++) {
            const gap = orderedModules[bi + 1].x - (orderedModules[bi].x + orderedModules[bi].width);
            assert.ok(gap >= 2.0, `Expected >= 2.0mm gap between ${orderedModules[bi].id} and ${orderedModules[bi + 1].id}, got ${gap.toFixed(2)}mm`);
          }

          // Verify tall HV/module bodies sit centered around the 50mm tall dome
          const cSnub = pcb.components.find((c) => c.id === 'comp-snub-cap')!;
          const movCheck = pcb.components.find((c) => c.id === 'comp-snub-mov')!;
          const rSnubCheck = pcb.components.find((c) => c.id === 'comp-snub-res')!;
          for (const tallPart of [cSnub, movCheck, rSnubCheck]) {
            assert.ok(
              tallPart.y >= tallDome!.y && tallPart.y + tallPart.height <= tallDome!.y + tallDome!.height,
              `Tall part ${tallPart.id} must sit inside 50mm center tall dome`
            );
          }

          // Verify DS18B20 has NO connector (solder_pads only) above Snubber
          const dsConn = pcb.components.find((c) => c.id === 'conn-ds18b20');
          const rTemp = pcb.components.find((c) => c.id === 'res-temp-4k7');
          assert.ok(dsConn && dsConn.kind === 'solder_pads', 'DS18B20 must be direct solder pads without connector');
          assert.ok(dsConn.y <= 3.0 && dsConn.x >= 123.5, 'DS18B20 solder pads must sit in TOP-RIGHT bay above Snubber');
          assert.ok(rTemp && rTemp.x >= 123.5 && rTemp.y + rTemp.height < cSnub.y, 'R_TEMP must sit cleanly above Snubber');

          if (pcb.pourEnabled) {
            const koHv = pcb.pourKeepouts.find((k) => k.id === 'ko-hv-snubber');
            const koTerm = pcb.pourKeepouts.find((k) => k.id === 'ko-ac-terminal-bay');
            const acInL1Pad = pcb.pads.find((p) => p.id === 'ac-in-l1')!;
            const conn5vComp = pcb.components.find((c) => c.id === 'conn-5v')!;
            assert.ok(koHv && koHv.x <= pcb.hvIsolationLineX && koHv.y <= pcb.hvIsolationLineY, 'Dynamic HV keepout must cover SNUBBER pocket');
            assert.ok(
              koTerm && koTerm.x <= acInL1Pad.x - 4.5 && koTerm.x > conn5vComp.x + conn5vComp.width && koTerm.y < pcb.enclosureOuterBottomY,
              'Dynamic AC terminal keepout must isolate AC bridge & terminal bay (>=4.5mm) while leaving 5V GND grounded'
            );
          }

          // Verify strictly 2 diagonal corner M3 mounting holes inside box floor (Ø3.2mm, Top-Right + Bottom-Left)
          assert.equal(pcb.alignmentMarks.length, 2, 'PCB must have strictly 2 diagonal corner mounting holes');
          const mTr = pcb.alignmentMarks.find((m) => m.id === 'M_TR');
          const mBl = pcb.alignmentMarks.find((m) => m.id === 'M_BL');
          assert.ok(mTr && mTr.x > pcb.widthMm - 6 && mTr.y < 6, 'M_TR must be in top-right corner');
          assert.ok(mBl && mBl.x < 6 && mBl.y > 70 && mBl.y < pcb.enclosureOuterBottomY - 5, 'M_BL must sit inside FB80005 floor (< 82mm)');
          assert.equal(mTr.drill, 3.2);
          assert.equal(mBl.drill, 3.2);

          // Verify 100% Bottom-Only Component Soldering:
          const topTraces = pcb.traces.filter((t) => t.layer === 'top');
          const nonViaPads = pcb.pads.filter((p) => p.label !== 'VIA');
          for (const tt of topTraces) {
            for (const endPt of [tt.points[0], tt.points[tt.points.length - 1]]) {
              const hitsNonVia = nonViaPads.some((p) => Math.hypot(p.x - endPt.x, p.y - endPt.y) < 1.2);
              assert.equal(hitsNonVia, false, `Top trace ${tt.id} terminates on component pad instead of open VIA`);
            }
          }

          if (layerMode === 'single_layer') {
            assert.equal(topTraces.length, 0, '1-Layer PCB must have zero top-copper traces');
            // Universal board routes 3 ZMPT jumpers in direct_3v3 mode regardless of phaseMode
            const expectedJumpers = voltageSenseMode === '5v_divider' ? 3 : 7;
            assert.equal(
              pcb.jumpers.length,
              expectedJumpers,
              `1-Layer (${voltageSenseMode}/${phaseMode}) should have exactly ${expectedJumpers} jumper(s), got ${pcb.jumpers.length}`
            );
            assert.equal(
              pcb.jumpers.filter((j) => j.net === 'GND').length,
              0,
              'GND must be 100% routed with 0 jumpers'
            );
          } else {
            assert.equal(pcb.jumpers.length, 0, '2-Layer PCB must have 0 wire jumpers');
            const vias = pcb.pads.filter((p) => p.label === 'VIA');
            assert.ok(vias.length >= 2);
            for (const v of vias) {
              assert.ok(v.diameter >= 3.0, `Manual DIY via pad ${v.id} must be >= 3.0mm`);
            }
            const ka = pcb.keepoutAntennaRect;
            for (const t of topTraces) {
              for (let s = 0; s < t.points.length - 1; s++) {
                const a = t.points[s];
                const b = t.points[s + 1];
                const segMinX = Math.min(a.x, b.x);
                const segMaxX = Math.max(a.x, b.x);
                const segMinY = Math.min(a.y, b.y);
                const segMaxY = Math.max(a.y, b.y);
                const overlapsAntenna =
                  segMaxX > ka.x + 3.0 &&
                  segMinX < ka.x + ka.width - 0.5 &&
                  segMaxY > ka.y + 1.5 &&
                  segMinY < ka.y + ka.height - 0.5;
                assert.equal(
                  overlapsAntenna,
                  false,
                  `Top trace ${t.id} enters Wi-Fi antenna keepout box [${ka.x}..${ka.x + ka.width}, ${ka.y}..${ka.y + ka.height}]`
                );
              }
            }
          }

          // Explicit guard: NO trace may cross ESP32 Left or Right header row corridors except from its own pin!
          const espPads = pcb.pads.filter((p) => p.id.startsWith('esp-L-') || p.id.startsWith('esp-R-'));
          const espLeftX = Math.min(...espPads.map((p) => p.x));
          const espRightX = Math.max(...espPads.map((p) => p.x));
          const minRowY = Math.min(...espPads.map((p) => p.y));
          const maxRowY = Math.max(...espPads.map((p) => p.y));
          for (const t of pcb.traces) {
            for (let s = 0; s < t.points.length - 1; s++) {
              const a = t.points[s];
              const b = t.points[s + 1];
              for (const rowX of [espLeftX, espRightX]) {
                const crossesRowX =
                  (a.x < rowX - 0.01 && b.x > rowX + 0.01) ||
                  (b.x < rowX - 0.01 && a.x > rowX + 0.01);
                if (crossesRowX) {
                  const frac = (rowX - a.x) / (b.x - a.x);
                  const crossY = a.y + frac * (b.y - a.y);
                  assert.ok(
                    crossY < minRowY - 1.5 || crossY > maxRowY + 1.5,
                    `Trace ${t.id} (${t.net}, ${t.layer}) crosses ESP32 header row x=${rowX} at y=${crossY.toFixed(2)} in ${layerMode}/${espWidthMode}`
                  );
                }
              }
            }
          }
        }
      }
    }
  }
});

test('Exported PCB PNG embeds 600 DPI pHYs chunk and 1:1 Vector A4 PDF embeds exact A4 MediaBox with copper + guide slots', () => {
  const minimalPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const withDpi = setPngDpiDataUrl(`data:image/png;base64,${minimalPngBase64}`, 600);
  const raw = Buffer.from(withDpi.replace('data:image/png;base64,', ''), 'base64');

  assert.equal(raw.toString('ascii', 37, 41), 'pHYs');
  assert.equal(raw.readUInt32BE(33), 9);
  assert.equal(raw.readUInt32BE(41), 23622);
  assert.equal(raw.readUInt32BE(45), 23622);
  assert.equal(raw[49], 1);

  const rawFake = new Uint8Array([1, 2, 3, 4]);
  assert.equal(injectPngDpiChunk(rawFake, 600), rawFake);

  const pcb1L = generatePcbDesign({ layerMode: 'single_layer', espWidthMode: '25.4' });
  const sheet1L = getPcbSheetPhysicalSizeMm(pcb1L);
  assert.equal(sheet1L.totalWidthMm, 192);
  assert.equal(sheet1L.totalHeightMm, 136.2);

  const pdfBytes = generatePcbA4PdfBytes(pcb1L, 'bottom_plus_guide');
  const pdfText = Buffer.from(pdfBytes).toString('latin1');
  assert.ok(pdfText.startsWith('%PDF-1.4\n'), 'PDF header must be %PDF-1.4');
  assert.ok(pdfText.includes('/MediaBox [0 0 595.276 841.890]'), 'PDF page must have exact A4 MediaBox (210x297mm)');
  assert.ok(pdfText.includes('endstream'), 'PDF must contain valid vector page stream');
  assert.ok(pdfText.includes('/Count 1'), 'bottom_plus_guide A4 PDF packs bottom copper + cut line + drill guide on 1 page');
  assert.ok(pdfText.includes('%%EOF'), 'PDF must terminate cleanly with %%EOF');

  const doublePdfBytes = generatePcbA4PdfBytes(pcb1L, 'double_bottom');
  const doublePdfText = Buffer.from(doublePdfBytes).toString('latin1');
  assert.ok(doublePdfText.includes('/Count 1'), 'Double-bottom A4 PDF packs 2 copies on 1 page');
  assert.ok(doublePdfText.length > 50000, 'Double-bottom A4 PDF must contain full copper geometry');

  const pcb2L = generatePcbDesign({ layerMode: 'double_layer', espWidthMode: '25.4' });
  const twoLayerPdfText = Buffer.from(generatePcbA4PdfBytes(pcb2L, 'two_layer_combo')).toString('latin1');
  assert.ok(twoLayerPdfText.includes('/Count 2'), '2-layer combo A4 PDF outputs copper sheet + guide sheet');

  // Verify 3-up board-only 1:1 A4 PDF (exact 3 copies of 146.0x90.2mm on 210x297mm A4, no guide clutter)
  assert.equal(getMaxBoardCopiesPerA4(pcb1L), 3);
  const triplePdfText = Buffer.from(generatePcbA4PdfBytes(pcb1L, 'triple_bottom')).toString('latin1');
  assert.ok(triplePdfText.includes('/PrintScaling /None'), 'PDF catalog must request PrintScaling None for exact 1:1 printing');
  assert.ok(triplePdfText.includes('/MediaBox [0 0 595.276 841.890]'), '3-up PDF must have exact A4 MediaBox');
  assert.ok(triplePdfText.includes('/Count 1'), '1-Layer 3-up PDF packs 3 copies on 1 single A4 page');
  const boardOutlineRect = `${(146 * 72 / 25.4).toFixed(3)} ${(90.2 * 72 / 25.4).toFixed(3)} re S`;
  const outlineMatches = triplePdfText.split(boardOutlineRect).length - 1;
  assert.equal(outlineMatches, 3, '3-up A4 PDF must draw exactly 3 full-scale 146.0x90.2mm board outlines');
  assert.ok(!triplePdfText.includes('GUIDE LAYER'), '3-up board-only PDF must not include assembly drill guide');
  assert.ok(!triplePdfText.includes('CHECK 14.0 CM'), '3-up board-only PDF must omit bulky 14cm rulers');

  const triple2LPdfText = Buffer.from(generatePcbA4PdfBytes(pcb2L, 'triple_bottom')).toString('latin1');
  assert.ok(triple2LPdfText.includes('/Count 2'), '2-Layer 3-up board-only PDF outputs 3 bottom boards on page 1 + 3 mirrored top boards on page 2');
});

test('Laser-Cutter DXF Generator exports exact 1:1 mm scale, 2-panel cut separator, 2 diagonal holes, and smooth circular arcs (no polygonal bloat)', () => {
  const pcb = generatePcbDesign({ layerMode: 'single_layer', espWidthMode: '25.4', phaseMode: '3phase', voltageSenseMode: '5v_divider' });

  const combo = generatePcbLaserDxf(pcb, 'stencil_combo');
  assert.ok(!combo.dxfText.includes('NaN'), 'DXF output must never contain NaN');
  assert.ok(combo.dxfText.includes('$INSUNITS\n70\n4'), 'DXF must declare millimeter units ($INSUNITS = 4)');
  assert.ok(combo.dxfText.includes('$MEASUREMENT\n70\n1'), 'DXF must declare metric system ($MEASUREMENT = 1)');
  assert.ok(combo.dxfText.includes('$EXTMIN\n10\n-4.0000\n20\n-9.0000'), 'Combo DXF EXTMIN should start cleanly at (-4, -9)');
  assert.ok(combo.dxfText.includes('$EXTMAX\n10\n150.0000\n20\n196.4000'), 'Combo DXF EXTMAX should match 146mm board + 4mm cut margin and 90.2+16+90.2mm height');
  assert.ok(combo.dxfText.trimEnd().endsWith('0\nEOF'), 'DXF must terminate cleanly with 0\\nEOF');

  // Verify CAD layers & 2-panel cut separator line
  assert.ok(combo.stats.layerNames.includes('CUT_BORDER'));
  assert.ok(combo.stats.layerNames.includes('CUT_COPPER'));
  assert.ok(combo.stats.layerNames.includes('CUT_DRILL_HOLES'));
  assert.ok(combo.stats.layerNames.includes('CUT_SEPARATOR'));
  assert.ok(combo.stats.layerNames.includes('ENGRAVE_GUIDE'));
  assert.ok(combo.stats.layerNames.includes('SCALE_REF_100MM'));
  assert.ok(combo.dxfText.includes('0\nLINE\n8\nCUT_SEPARATOR\n10\n-4.0000\n20\n98.2000'), 'Midline cut separator line must sit cleanly at y=98.2mm between panels');

  // Verify true smooth circular arcs & native circles (no faceted polygon vertices)
  assert.ok(combo.stats.arcSegmentCount >= 180, `Expected smooth circular bulge arcs across traces & pads, got ${combo.stats.arcSegmentCount}`);
  assert.ok(combo.stats.circleCount >= pcb.pads.length + 4, 'All drill holes & mounting holes must be native DXF CIRCLE entities');

  // Check that CUT_BORDER has strictly 2 corner hole CIRCLEs per panel (4 total in combo)
  const borderCircleMatches = combo.dxfText.match(/0\nCIRCLE\n8\nCUT_BORDER\n/g) ?? [];
  assert.equal(borderCircleMatches.length, 4, 'Combo DXF must contain 2 diagonal corner hole CIRCLEs per panel (4 total)');

  // Check single-board DXF mode
  const single = generatePcbLaserDxf(pcb, 'stencil_single');
  assert.ok(!single.stats.layerNames.includes('CUT_SEPARATOR'), 'Single DXF must not contain separator line');
  const singleBorderCircles = single.dxfText.match(/0\nCIRCLE\n8\nCUT_BORDER\n/g) ?? [];
  assert.equal(singleBorderCircles.length, 2, 'Single DXF must contain strictly 2 diagonal corner hole CIRCLEs');
  assert.equal(single.stats.circleCount, pcb.pads.length + 2, 'Single DXF circles must equal component drills + 2 diagonal corner holes');

  // Check every LWPOLYLINE on CUT_COPPER has low vertex count and uses circular arc bulges (group 42)
  const lwMatches = combo.dxfText.split('0\nLWPOLYLINE\n').slice(1);
  const copperPolys = lwMatches.filter((block) => block.startsWith('8\nCUT_COPPER\n'));
  assert.ok(copperPolys.length >= 10, 'Expected unified CUT_COPPER net contours');
  for (const block of copperPolys) {
    const vCountMatch = block.match(/90\n(\d+)\n/);
    assert.ok(vCountMatch, 'LWPOLYLINE must carry vertex count group 90');
    const vCount = Number(vCountMatch[1]);
    assert.ok(vCount <= 360, `Copper contour vertex count (${vCount}) looks un-compressed / polygonal`);
    const bulgeCount = (block.match(/\n42\n/g) ?? []).length;
    const minBulges = vCount >= 8 ? 2 : 1;
    assert.ok(bulgeCount >= minBulges, `Every curved copper contour must carry DXF circular bulge arcs (got ${bulgeCount} for ${vCount} verts)`);
  }
});

test('Anti-noise connected GND copper pour, thick traces & thick isolation moats work safely across Fiber Laser DXF and A4 PDF', () => {
  const pcb = generatePcbDesign({
    layerMode: 'single_layer',
    espWidthMode: '25.4',
    phaseMode: '3phase',
    voltageSenseMode: '5v_divider',
  });

  // 1. Verify thick traces & default thick isolation moat
  const minWidth = Math.min(...pcb.traces.map((t) => t.width));
  const maxWidth = Math.max(...pcb.traces.map((t) => t.width));
  assert.ok(minWidth >= 1.25, `Expected widened traces >= 1.25mm, got ${minWidth}mm`);
  assert.ok(maxWidth <= 1.80, `Expected max trace width <= 1.80mm, got ${maxWidth}mm`);
  assert.equal(pcb.pourEnabled, true);
  assert.equal(pcb.pourClearanceMm, 1.15);
  assert.equal(pcb.pourThermalRelief, false);
  assert.ok(pcb.groundPours.length >= 1, 'Expected at least 1 connected GND pour region');
  assert.ok(pcb.pourFillPercent >= 25 && pcb.pourFillPercent <= 75, `Unexpected GND pour fill percentage: ${pcb.pourFillPercent}%`);
  assert.equal(pcb.drc.passed, true, `DRC failed with GND pour: ${pcb.drc.shortCircuits.join('; ')}`);
  assert.ok(pcb.drc.minClearanceMm >= 0.6, `Expected min clearance >= 0.60mm, got ${pcb.drc.minClearanceMm}mm`);

  // Optional 4-spoke thermal relief mode also passes DRC cleanly
  const pcbThermal = generatePcbDesign({ layerMode: 'single_layer', pourThermalRelief: true });
  assert.equal(pcbThermal.pourThermalRelief, true);
  assert.equal(pcbThermal.drc.passed, true);

  // 2. Wider moat (1.35mm) shrinks GND pour area relative to narrower moat (0.95mm)
  const pcbTightMoat = generatePcbDesign({ layerMode: 'single_layer', pourClearanceMm: 0.95 });
  const pcbWideMoat = generatePcbDesign({ layerMode: 'single_layer', pourClearanceMm: 1.35 });
  assert.equal(pcbTightMoat.drc.passed, true);
  assert.equal(pcbWideMoat.drc.passed, true);
  assert.ok(
    pcbWideMoat.pourFillPercent < pcbTightMoat.pourFillPercent,
    `Wider moat (${pcbWideMoat.pourFillPercent}%) should leave slightly less pour copper than tighter moat (${pcbTightMoat.pourFillPercent}%)`
  );

  // 3. Disabling GND pour removes all pour polygons cleanly
  const pcbNoPour = generatePcbDesign({ layerMode: 'single_layer', groundPour: false });
  assert.equal(pcbNoPour.pourEnabled, false);
  assert.equal(pcbNoPour.groundPours.length, 0);
  assert.equal(pcbNoPour.pourFillPercent, 0);
  assert.equal(pcbNoPour.drc.passed, true);

  // 4a. Explicit EZCAD2 single-layer inverse DXF (`ablate_only`): ONLY LASER_ABLATE layer, zero overlapping CUT_COPPER/CUT_BORDER/drill circles/HATCH
  const pureInverseDxf = generatePcbLaserDxf(pcb, 'fiber_laser_bottom', {
    mirrorX: true,
    laserLayerScope: 'ablate_only',
  });
  assert.deepEqual(pureInverseDxf.stats.layerNames, ['LASER_ABLATE']);
  assert.equal(pureInverseDxf.stats.circleCount, 0);
  assert.equal(pureInverseDxf.stats.hatchCount, 0);
  assert.ok(pureInverseDxf.stats.polylineCount >= 1);
  assert.ok(pureInverseDxf.dxfText.includes('9\n$EXTMIN\n10\n0.0000\n20\n0.0000'));
  assert.ok(pureInverseDxf.dxfText.includes('9\n$EXTMAX\n10\n146.0000\n20\n90.2000'));

  // 4b. Default ready Fiber Laser mirrored DXF emits LASER_ABLATE + CUT_COPPER + SOLID HATCH fills + CUT_DRILL_HOLES + CUT_BORDER
  const laserDxf = generatePcbLaserDxf(pcb, 'fiber_laser_bottom', {
    mirrorX: true,
  });
  assert.ok(laserDxf.stats.layerNames.includes('LASER_ABLATE'));
  assert.ok(laserDxf.stats.layerNames.includes('CUT_COPPER'));
  assert.ok(laserDxf.stats.layerNames.includes('CUT_BORDER'));
  assert.ok(laserDxf.stats.layerNames.includes('CUT_DRILL_HOLES'));
  assert.ok(laserDxf.stats.layerNames.includes('SCALE_REF_100MM'));
  assert.ok(laserDxf.stats.hatchCount >= 2, 'Default multi-layer DXF must include SOLID HATCH fills for visual CAD separation');
  assert.ok(!laserDxf.dxfText.includes('NaN'));

  // 4c. 1:1 mm Inverse SVG for Fiber Laser (LightBurn/Corel/EZCAD2)
  const inverseSvg = generatePcbFiberInverseSvg(pcb, { mirrorX: true });
  assert.ok(inverseSvg.includes('width="146.0mm" height="90.2mm" viewBox="0 0 146.0 90.2"'));
  assert.ok(inverseSvg.includes('fill="#000000" fill-rule="evenodd"'));

  // Mirrored diagonal mounting holes: original M_TR (142.4, y_dxf=86.6) mirrors to top-left (3.6, 86.6), M_BL (3.6, y_dxf=16.8) mirrors to (142.4, 16.8)
  const borderCircleMatches = laserDxf.dxfText.match(/0\nCIRCLE\n8\nCUT_BORDER\n10\n([\d.]+)\n20\n([\d.]+)/g) ?? [];
  assert.equal(borderCircleMatches.length, 2);
  const coords = borderCircleMatches.map((m) => {
    const parts = m.split('\n');
    return { cx: Number(parts[5]), cy: Number(parts[7]) };
  });
  const topHole = coords.find((c) => c.cy > 80);
  const botHole = coords.find((c) => c.cy < 20);
  assert.ok(topHole && topHole.cx < 10.0, `Expected mirrored M_TR near top-left (cx<10), got ${JSON.stringify(topHole)}`);
  assert.ok(botHole && botHole.cx > 136.0, `Expected mirrored M_BL near bottom-right (cx>136), got ${JSON.stringify(botHole)}`);

  const laserLws = laserDxf.dxfText.split('0\nLWPOLYLINE\n').slice(1);
  const ablatePolys = laserLws.filter((b) => b.startsWith('8\nLASER_ABLATE\n'));
  const copperPolys = laserLws.filter((b) => b.startsWith('8\nCUT_COPPER\n'));
  assert.ok(ablatePolys.length >= 1, 'Expected LASER_ABLATE negative ablation polygons');
  assert.ok(copperPolys.length >= 1, 'Expected CUT_COPPER polygons with merged GND pour');
  for (const block of [...ablatePolys, ...copperPolys]) {
    const tokens = block.split('\n');
    const vCount = Number((block.match(/90\n(\d+)\n/) ?? [])[1] ?? 0);
    assert.ok(vCount > 0 && vCount <= 320, `Contour vertex count out of range: ${vCount}`);
    // Parse vertices and ensure no straight edge > 3.5mm is mistakenly turned into a shallow pinch arc
    const verts: { x: number; y: number; bulge: number }[] = [];
    for (let ti = 0; ti < tokens.length; ti++) {
      if (tokens[ti] === '10') {
        const x = Number(tokens[ti + 1]);
        const y = Number(tokens[ti + 3]);
        const bulge = tokens[ti + 4] === '42' ? Number(tokens[ti + 5]) : 0;
        verts.push({ x, y, bulge });
      }
    }
    for (let vi = 0; vi < verts.length; vi++) {
      const a = verts[vi];
      const b = verts[(vi + 1) % verts.length];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen >= 5.0 && Math.abs(a.bulge) > 1e-3) {
        assert.ok(
          Math.abs(a.bulge) >= 0.25,
          `Bogus shallow arc pinch detected on ${segLen.toFixed(2)}mm segment: bulge=${a.bulge.toFixed(4)}`
        );
      }
    }
  }

  // 5. PDF uses even-odd fill operator f* for holed GND copper pour
  const pdfText = Buffer.from(generatePcbA4PdfBytes(pcb, 'single_bottom')).toString('latin1');
  assert.ok(pdfText.includes('\nf*\n'), 'PDF stream must emit even-odd fill (f*) for GND pour outer ring and holes');
});

test('DXF Non-Zero winding rule, HATCH SOLID boundaries, isolation moats, 220V copper & through-holes are geometrically exact', () => {
  const expandBulgeRing = (verts: { x: number; y: number; bulge: number }[]): [number, number][] => {
    const ring: [number, number][] = [];
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      ring.push([a.x, a.y]);
      if (Math.abs(a.bulge) > 1e-6) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d > 1e-6) {
          const theta = 4 * Math.atan(a.bulge);
          const r = d / (2 * Math.sin(Math.abs(theta) / 2));
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
          const sign = a.bulge > 0 ? 1 : -1;
          const ux = -dy / d;
          const uy = dx / d;
          const side = Math.abs(theta) > Math.PI ? -sign : sign;
          const cx = mx + side * h * ux;
          const cy = my + side * h * uy;
          const a0 = Math.atan2(a.y - cy, a.x - cx);
          for (let s = 1; s < 16; s++) {
            const ang = a0 + (s / 16) * theta;
            ring.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
          }
        }
      }
    }
    return ring;
  };

  const ringSignedArea = (ring: [number, number][]): number => {
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      area += x1 * y2 - x2 * y1;
    }
    return area / 2;
  };

  const windingNumber = (pt: [number, number], ring: [number, number][]): number => {
    let wn = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      if (y1 <= pt[1]) {
        if (y2 > pt[1] && (x2 - x1) * (pt[1] - y1) - (pt[0] - x1) * (y2 - y1) > 0) wn++;
      } else {
        if (y2 <= pt[1] && (x2 - x1) * (pt[1] - y1) - (pt[0] - x1) * (y2 - y1) < 0) wn--;
      }
    }
    return wn;
  };

  const parseDxfEntities = (dxfText: string) => {
    const tokens = dxfText.trim().split('\n');
    const polylines: { layer: string; ring: [number, number][]; area: number }[] = [];
    const hatches: { layer: string; pathCount: number; paths: { flags: number; area: number }[] }[] = [];
    let inEntities = false;
    let i = 0;
    while (i + 1 < tokens.length) {
      const code = tokens[i].trim();
      const val = tokens[i + 1].trim();
      i += 2;
      if (code === '2' && val === 'ENTITIES') {
        inEntities = true;
        continue;
      }
      if (inEntities && code === '0' && val === 'ENDSEC') break;
      if (inEntities && code === '0' && val === 'LWPOLYLINE') {
        let layer = '';
        const verts: { x: number; y: number; bulge: number }[] = [];
        let cur: { x: number; y: number; bulge: number } | null = null;
        while (i + 1 < tokens.length) {
          const c = tokens[i].trim();
          const v = tokens[i + 1].trim();
          if (c === '0') break;
          i += 2;
          if (c === '8') layer = v;
          else if (c === '10') {
            if (cur) verts.push(cur);
            cur = { x: Number(v), y: 0, bulge: 0 };
          } else if (c === '20' && cur) cur.y = Number(v);
          else if (c === '42' && cur) cur.bulge = Number(v);
        }
        if (cur) verts.push(cur);
        const ring = expandBulgeRing(verts);
        polylines.push({ layer, ring, area: ringSignedArea(ring) });
      } else if (inEntities && code === '0' && val === 'HATCH') {
        let layer = '';
        let pathCount = 0;
        const paths: { flags: number; area: number }[] = [];
        while (i + 1 < tokens.length) {
          const c = tokens[i].trim();
          const v = tokens[i + 1].trim();
          if (c === '0') break;
          i += 2;
          if (c === '8') layer = v;
          else if (c === '91') pathCount = Number(v);
          else if (c === '92') {
            const flags = Number(v);
            let vertsCount = 0;
            const verts: { x: number; y: number; bulge: number }[] = [];
            let cur: { x: number; y: number; bulge: number } | null = null;
            while (i + 1 < tokens.length) {
              const pc = tokens[i].trim();
              const pv = tokens[i + 1].trim();
              if (pc === '97') {
                i += 2;
                break;
              }
              i += 2;
              if (pc === '93') vertsCount = Number(pv);
              else if (pc === '10') {
                if (cur) verts.push(cur);
                cur = { x: Number(pv), y: 0, bulge: 0 };
              } else if (pc === '20' && cur) cur.y = Number(pv);
              else if (pc === '42' && cur) cur.bulge = Number(pv);
            }
            if (cur) verts.push(cur);
            assert.equal(verts.length, vertsCount, 'HATCH boundary group 93 must match vertex count');
            paths.push({ flags, area: ringSignedArea(expandBulgeRing(verts)) });
          }
        }
        hatches.push({ layer, pathCount, paths });
      }
    }
    return { polylines, hatches };
  };

  const pcb = generatePcbDesign({ layerMode: 'single_layer', espWidthMode: '25.4', phaseMode: '3phase', voltageSenseMode: '5v_divider' });

  for (const mirrorX of [true, false]) {
    const dx = (x: number) => (mirrorX ? pcb.widthMm - x : x);
    const dy = (y: number) => pcb.heightMm - y;
    const dxf = generatePcbLaserDxf(pcb, 'fiber_laser_bottom', { mirrorX });
    const parsed = parseDxfEntities(dxf.dxfText);

    const copperPolys = parsed.polylines.filter((p) => p.layer === 'CUT_COPPER');
    const ablatePolys = parsed.polylines.filter((p) => p.layer === 'LASER_ABLATE');

    // Outer loop of LASER_ABLATE is CCW (+area); inner copper island cutouts are CW (-area)
    const ablateCcw = ablatePolys.filter((p) => p.area > 0);
    const ablateCw = ablatePolys.filter((p) => p.area < 0);
    assert.ok(ablateCcw.length >= 1, 'Expected at least 1 CCW outer ring in LASER_ABLATE');
    assert.ok(ablateCw.length >= 30, `Expected CW copper island cutouts in LASER_ABLATE, got ${ablateCw.length}`);

    // Outer loops of CUT_COPPER are CCW (+area); GND pour moat holes are CW (-area)
    const copperCcw = copperPolys.filter((p) => p.area > 0);
    const copperCw = copperPolys.filter((p) => p.area < 0);
    assert.ok(copperCcw.length >= 25, 'Expected CCW copper net islands in CUT_COPPER');
    assert.ok(copperCw.length >= 1, 'Expected CW GND pour hole loops in CUT_COPPER');

    // Verify SOLID HATCH boundary structure: external paths = flags 3 (+area CCW), hole paths = flags 2 (-area CW)
    const ablateHatches = parsed.hatches.filter((h) => h.layer === 'LASER_ABLATE');
    const copperHatches = parsed.hatches.filter((h) => h.layer === 'CUT_COPPER');
    assert.ok(ablateHatches.length >= 1 && copperHatches.length >= 25);
    for (const h of [...ablateHatches, ...copperHatches]) {
      assert.equal(h.paths.length, h.pathCount, 'HATCH group 91 must match number of boundary paths');
      assert.equal(h.paths[0].flags, 3, 'HATCH outer path must use flag 3 (External+Polyline)');
      assert.ok(h.paths[0].area > 0, 'HATCH outer boundary must wind CCW (+area)');
      for (const inner of h.paths.slice(1)) {
        assert.equal(inner.flags, 2, 'HATCH inner island/hole path must use flag 2 (Polyline)');
        assert.ok(inner.area < 0, 'HATCH inner island/hole boundary must wind CW (-area)');
      }
    }

    // Verify Non-Zero winding fill contains EVERY pad and EVERY trace midpoint inside CUT_COPPER and OUTSIDE LASER_ABLATE
    const inNonZero = (pt: [number, number], list: { ring: [number, number][] }[]) =>
      list.reduce((acc, p) => acc + windingNumber(pt, p.ring), 0) !== 0;

    for (const pad of pcb.pads) {
      const pt: [number, number] = [dx(pad.x), dy(pad.y)];
      assert.ok(inNonZero(pt, copperPolys), `Pad ${pad.id} (${pad.net}) missing from Non-Zero CUT_COPPER (mirrorX=${mirrorX})`);
      assert.ok(!inNonZero(pt, ablatePolys), `Pad ${pad.id} (${pad.net}) burned by Non-Zero LASER_ABLATE (mirrorX=${mirrorX})`);
    }

    for (const tr of pcb.traces) {
      if (tr.layer !== 'bottom') continue;
      for (let k = 0; k < tr.points.length - 1; k++) {
        const a = tr.points[k];
        const b = tr.points[k + 1];
        const pt: [number, number] = [dx((a.x + b.x) / 2), dy((a.y + b.y) / 2)];
        assert.ok(inNonZero(pt, copperPolys), `Trace ${tr.id} (${tr.net}) missing from Non-Zero CUT_COPPER (mirrorX=${mirrorX})`);
        assert.ok(!inNonZero(pt, ablatePolys), `Trace ${tr.id} (${tr.net}) burned by Non-Zero LASER_ABLATE (mirrorX=${mirrorX})`);
      }
    }

    const distToSeg = (pt: [number, number], a: [number, number], b: [number, number]) => {
      const dxS = b[0] - a[0];
      const dyS = b[1] - a[1];
      const len2 = dxS * dxS + dyS * dyS;
      if (len2 < 1e-12) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
      const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dxS + (pt[1] - a[1]) * dyS) / len2));
      return Math.hypot(pt[0] - (a[0] + t * dxS), pt[1] - (a[1] + t * dyS));
    };
    const minDistToPolys = (pt: [number, number], list: { ring: [number, number][] }[]) => {
      let minD = Infinity;
      for (const p of list) {
        for (let k = 0; k < p.ring.length; k++) {
          const d = distToSeg(pt, p.ring[k], p.ring[(k + 1) % p.ring.length]);
          if (d < minD) minD = d;
        }
      }
      return minD;
    };

    // Verify Non-Zero partition across board interior (zero double-cut overlap, zero uncut void)
    for (let x = 3.0; x < pcb.widthMm - 3.0; x += 2.0) {
      for (let y = 3.0; y < pcb.heightMm - 3.0; y += 2.0) {
        const pt: [number, number] = [x, y];
        if (minDistToPolys(pt, copperPolys) < 0.06 || minDistToPolys(pt, ablatePolys) < 0.06) continue;
        const c = inNonZero(pt, copperPolys);
        const a = inNonZero(pt, ablatePolys);
        assert.notEqual(c, a, `Board point (${x}, ${y}) must belong to EXACTLY ONE of CUT_COPPER or LASER_ABLATE under Non-Zero winding`);
      }
    }
  }
});

test('ESP32 v9 firmware and VPS server v9 enforce always-online MQTT stability, rc diagnostics, 18s disconnect watchdog, connHistoryByDevice, and relay refusal feedback', () => {
  const ino = generateEsp32Firmware({
    serverIp: '185.43.33.11',
    mqttPort: 1883,
    mqttUser: 'silentsho_admin',
    mqttPass: 'TestPass987654',
    deviceId: 'silentsho-01',
    phaseMode: '1phase',
    voltageSenseMode: '5v_divider',
    relayActiveHigh: false,
    relayLogicMode: 0,
  });

  // Firmware v9 MQTT & Wi-Fi hardening assertions
  assert.ok(ino.includes('volatile bool mqttIsUpForCore0 = false;'), 'Core 0 scanner must track live MQTT state');
  assert.ok(ino.includes('uint32_t mqttDropCount = 0;'), 'Firmware must count MQTT connection drops');
  assert.ok(ino.includes('lastFullScanMs >= 180000UL'), 'Auto miner scan interval must be relaxed to 3 min to preserve sockets');
  assert.ok(ino.includes('now - lastWifiAttemptMs >= 12000UL'), 'Wi-Fi STA retry timeout must allow 12s for weak-signal DHCP');
  assert.ok(ino.includes('doc["drops"] = mqttDropCount;'), 'Telemetry must report cumulative MQTT drop count');
  assert.ok(ino.includes('doc["mqttDrops"] = mqttDropCount;'), '/api/tech-state must expose MQTT drop count');
  assert.ok(ino.includes('xSemaphoreTake(stateMutex, pdMS_TO_TICKS(150))'), 'Async Wi-Fi scan writes must lock stateMutex');
  assert.ok(ino.includes('function explainMqttRc(rc)'), '/tech page must translate PubSubClient rc codes into clear causes');
  assert.ok(ino.includes('Refused ON: VoltLock'), 'Firmware must record explicit cmdNote when VoltLock rejects relay ON');
  assert.ok(ino.includes('mqttNetClient.setNoDelay(true)'), 'TCP NoDelay must be enabled for instant MQTT packets');

  // Root / page remains stealth even with new VoltLock/ThermalLock tiles
  const htmlMatch = ino.match(/R"SILENTSHO_HTML\(([\s\S]*?)\)SILENTSHO_HTML"/);
  assert.ok(htmlMatch);
  assert.ok(!htmlMatch[1].includes('185.43.33.11'));
  assert.ok(!htmlMatch[1].includes('explainMqttRc'));

  // VPS server v9 disconnect watchdog & persistent connection history assertions
  const updateScript = generateDashboardUpdateScript({
    serverIp: '185.43.33.11',
    mqttPort: 1883,
    webPort: 3000,
    mqttUser: 'silentsho_admin',
    mqttPass: 'FallbackPass12',
  });
  const srvMatch = updateScript.match(/cat << 'SRV_EOF' > \/opt\/silentsho-server\/server\.js\n([\s\S]*?)\nSRV_EOF/);
  assert.ok(srvMatch, 'Update script must contain server.js heredoc');
  assert.doesNotThrow(() => new vm.Script(srvMatch[1]));

  const srvCode = srvMatch[1];
  assert.ok(srvCode.includes('const OFFLINE_TIMEOUT_MS = 18000;'), 'Server watchdog timeout must be 18 seconds');
  assert.ok(srvCode.includes('const connHistoryByDevice = {};'), 'Server must persist connection drop/reconnect history');
  assert.ok(srvCode.includes('function markDeviceOffline(devId, ts, reason)'), 'Server must record exact disconnect timestamps & reasons');
  assert.ok(srvCode.includes('function isDeviceOnline(devId)'), 'Server must check freshness + status consistently');
  assert.ok(srvCode.includes('offlineWarning: true'), '/api/relay must warn dashboard when sending commands to offline box');
  assert.ok(srvCode.includes('voltLockWarning: true'), '/api/relay must warn dashboard when VoltLock blocks normal ON');
  assert.ok(srvCode.includes('offlineWarning: !online'), '/api/config must warn dashboard when box is offline');

  // Ensure LWT status handler calls markDeviceOffline instead of blindly bumping lastSeen
  const lwtIdx = srvCode.indexOf("if (kind === 'status')");
  assert.ok(lwtIdx !== -1);
  const lwtSlice = srvCode.slice(lwtIdx, lwtIdx + 350);
  assert.ok(lwtSlice.includes('markDeviceOffline('), 'LWT offline handler must mark device offline immediately');
  assert.ok(!lwtSlice.includes('devices[devId].lastSeen = Date.now()'), 'LWT handler must not overwrite lastSeen blindly for offline payload');

  // Dashboard HTML v9 UI assertions
  const dashHtml = buildDashboardHtml();
  const dashScriptMatch = dashHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(dashScriptMatch);
  assert.doesNotThrow(() => new vm.Script(dashScriptMatch[1]));
  assert.ok(dashHtml.includes('const actionNoticeByDev = {};'), 'Dashboard must preserve command warnings across 3s polls');
  assert.ok(dashHtml.includes('connHistoryByDevice'), 'Dashboard must render exact HH:MM:SS connection drop history');
  assert.ok(dashHtml.includes('آفلاین است') || dashHtml.includes('قطع ارتباط'), 'Dashboard must render prominent offline alert banner');
});



