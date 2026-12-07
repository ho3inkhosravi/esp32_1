import { useState } from 'react';
import {
  generateStandaloneHtml,
  PhaseMode,
  PowerFeedMode,
  VoltageSenseMode,
} from './utils/wiringModel';
import { generateRandomMqttPassword } from './utils/serverSetupGenerator';
import { WiringSchematic } from './components/WiringSchematic';
import { AssemblyChecklist } from './components/AssemblyChecklist';
import { PcbDesignerPanel } from './components/PcbDesignerPanel';
import { FirmwarePanel } from './components/FirmwarePanel';
import { ServerSetupPanel } from './components/ServerSetupPanel';
import { GuidancePanel } from './components/GuidancePanel';
import { Download } from 'lucide-react';

type ActiveTab = 'wiring' | 'assembly' | 'pcb' | 'firmware' | 'server' | 'guidance';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('wiring');
  const [phaseMode, setPhaseMode] = useState<PhaseMode>('3phase');
  const [voltageSenseMode, setVoltageSenseMode] = useState<VoltageSenseMode>('5v_divider');
  const [powerFeedMode, setPowerFeedMode] = useState<PowerFeedMode>('micro_usb');

  // Shared server & MQTT configuration synced between ESP32 Firmware and VPS Installer
  const [serverIp, setServerIp] = useState('185.43.33.11');
  const [mqttPort, setMqttPort] = useState(1883);
  const [mqttUser, setMqttUser] = useState('silentsho_admin');
  const [mqttPass, setMqttPass] = useState(() => {
    try {
      const saved = window.localStorage.getItem('silentsho_mqtt_pass');
      if (saved && saved.trim()) return saved;
      const fresh = generateRandomMqttPassword(14);
      window.localStorage.setItem('silentsho_mqtt_pass', fresh);
      return fresh;
    } catch {
      return generateRandomMqttPassword(14);
    }
  });

  const handleSetMqttPass = (val: string) => {
    setMqttPass(val);
    try {
      window.localStorage.setItem('silentsho_mqtt_pass', val);
    } catch {
      // ignore storage errors
    }
  };

  const handleDownloadStandaloneHtml = () => {
    const html = generateStandaloneHtml(phaseMode, voltageSenseMode, powerFeedMode);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `silentsho-wiring-${phaseMode}.html`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const navTabs: { id: ActiveTab; label: string }[] = [
    { id: 'wiring', label: 'نقشه سیم‌کشی' },
    { id: 'assembly', label: 'چک‌لیست و تست' },
    { id: 'pcb', label: 'طراحی PCB و چاپ اسید' },
    { id: 'firmware', label: 'کدنویسی ESP32' },
    { id: 'server', label: 'راه‌اندازی سرور و MQTT' },
    { id: 'guidance', label: 'پاسخ‌ها و عیب‌یابی' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* 3-Zone Top Bar Contract (wraps cleanly into 2 compact rows on narrow mobile) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 sm:py-0 sm:h-16 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-4 gap-y-2 sm:gap-8">
          {/* Zone 1: Brand Wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('wiring');
            }}
            className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            SilentSho Pro
          </a>

          {/* Zone 2: 5 Single-line Nav Links/Tabs (wrap cleanly on narrow mobile) */}
          <nav
            className="order-last sm:order-none w-full sm:w-auto flex flex-wrap sm:flex-nowrap items-center justify-center sm:justify-start gap-x-3 gap-y-1 sm:gap-5 border-t border-slate-100 sm:border-t-0 pt-1.5 sm:pt-0"
            aria-label="ناوبری اصلی"
          >
            {navTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`py-1.5 sm:py-2 text-[11px] sm:text-sm font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                    isActive
                      ? 'border-sky-700 text-sky-800'
                      : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={handleDownloadStandaloneHtml}
              className="inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 sm:py-2 text-[11px] sm:text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>دانلود نقشه HTML</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content (unconstrained width on wiring canvas, crisp padding on other tabs) */}
      <main className="flex-1 w-full px-2 sm:px-5 py-5">
        {activeTab === 'wiring' && (
          <WiringSchematic
            phaseMode={phaseMode}
            onChangePhaseMode={setPhaseMode}
            voltageSenseMode={voltageSenseMode}
            onChangeVoltageSenseMode={setVoltageSenseMode}
            powerFeedMode={powerFeedMode}
            onChangePowerFeedMode={setPowerFeedMode}
          />
        )}

        {activeTab === 'assembly' && (
          <div className="max-w-7xl mx-auto">
            <AssemblyChecklist
              phaseMode={phaseMode}
              voltageSenseMode={voltageSenseMode}
            />
          </div>
        )}

        {activeTab === 'pcb' && (
          <PcbDesignerPanel
            phaseMode={phaseMode}
            onChangePhaseMode={setPhaseMode}
            voltageSenseMode={voltageSenseMode}
            onChangeVoltageSenseMode={setVoltageSenseMode}
          />
        )}

        {activeTab === 'firmware' && (
          <FirmwarePanel
            serverIp={serverIp}
            onChangeServerIp={setServerIp}
            mqttPort={mqttPort}
            onChangeMqttPort={setMqttPort}
            mqttUser={mqttUser}
            onChangeMqttUser={setMqttUser}
            mqttPass={mqttPass}
            onChangeMqttPass={handleSetMqttPass}
            onRegenerateMqttPass={() => handleSetMqttPass(generateRandomMqttPassword(14))}
            phaseMode={phaseMode}
            voltageSenseMode={voltageSenseMode}
          />
        )}

        {activeTab === 'server' && (
          <ServerSetupPanel
            serverIp={serverIp}
            onChangeServerIp={setServerIp}
            mqttPort={mqttPort}
            onChangeMqttPort={setMqttPort}
            mqttUser={mqttUser}
            onChangeMqttUser={setMqttUser}
            mqttPass={mqttPass}
            onChangeMqttPass={handleSetMqttPass}
            onRegenerateMqttPass={() => handleSetMqttPass(generateRandomMqttPassword(14))}
          />
        )}

        {activeTab === 'guidance' && (
          <GuidancePanel
            serverIp={serverIp}
            mqttPort={mqttPort}
            mqttUser={mqttUser}
            mqttPass={mqttPass}
            phaseMode={phaseMode}
            voltageSenseMode={voltageSenseMode}
          />
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-white mt-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-3 text-xs text-slate-500">
          <span>SilentSho Pro · سیستم تجاری کنترل برق، دما و ماینرها (ESP32 + MQTT)</span>
        </div>
      </footer>
    </div>
  );
}
