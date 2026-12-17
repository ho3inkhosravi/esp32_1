import React, { useEffect, useRef, useState } from 'react';
import {
  buildHardwareSpec,
  ESP32_38PIN_LEFT,
  ESP32_38PIN_RIGHT,
  Esp32HeaderPin,
  PhaseMode,
  PowerFeedMode,
  validateAdc1Safety,
  VoltageSenseMode,
} from '../utils/wiringModel';
import {
  AlertTriangle,
  Cable,
  CheckCircle2,
  Cpu,
  Eye,
  Maximize2,
  Minimize2,
  MousePointerClick,
  RotateCcw,
  ShieldAlert,
  Wrench,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface WiringSchematicProps {
  phaseMode: PhaseMode;
  onChangePhaseMode: (mode: PhaseMode) => void;
  voltageSenseMode: VoltageSenseMode;
  onChangeVoltageSenseMode: (mode: VoltageSenseMode) => void;
  powerFeedMode: PowerFeedMode;
  onChangePowerFeedMode: (mode: PowerFeedMode) => void;
}

export type HighlightTarget =
  | 'all'
  | 'usb_power'
  | 'cap_1000'
  | 'zmpt_1'
  | 'zmpt_2'
  | 'zmpt_3'
  | 'ds18b20'
  | 'relay'
  | 'contactor'
  | 'esp32';

interface TargetMeta {
  title: string;
  summary: string;
}

const TARGET_INFO: Record<HighlightTarget, TargetMeta> = {
  all: {
    title: 'نمای کامل تمام مسیرها',
    summary: 'روی هر قطعه در نقشه (سنسورها، رله، خازن، آداپتور، کنتاکتور یا ESP32) کلیک کنید تا فقط سیم‌کشی آن هایلایت و بقیه تار شود.',
  },
  usb_power: {
    title: 'مسیر تغذیه ۵ ولت و آداپتور (Micro-USB / V5)',
    summary: 'برق 5V پس از ورود (از Micro-USB یا مستقیم روی ریل V5) به خازن 1000µF، پایه VCC رله آبی و VCC ماژول‌های ZMPT می‌رسد و GND بین همه قطعات مشترک است.',
  },
  cap_1000: {
    title: 'خازن الکترولیتی 1000µF',
    summary: 'پایه بلندتر (+) مستقیم به ریل قرمز V5 (5V) و پایه سمت نوار سفید/نقره‌ای (-) به ریل مشکی GND وصل می‌شود تا هنگام تحریک رله و وای‌فای ولتاژ افت نکند.',
  },
  zmpt_1: {
    title: 'سنسور ولتاژ فاز ۱ (ZMPT101B #1)',
    summary: 'ورودی AC فقط به L1 و نول (N). خروجی OUT از طریق ۲ عدد مقاومت 4.7kΩ (تقسیم ۱:۲) به پین G34 (ADC1_CH6) روی ESP32 می‌رود.',
  },
  zmpt_2: {
    title: 'سنسور ولتاژ فاز ۲ (ZMPT101B #2)',
    summary: 'ورودی AC فقط به L2 و نول (N). خروجی OUT از طریق ۲ عدد مقاومت 4.7kΩ به پین G35 (ADC1_CH7) روی ESP32 می‌رود.',
  },
  zmpt_3: {
    title: 'سنسور ولتاژ فاز ۳ (ZMPT101B #3)',
    summary: 'ورودی AC فقط به L3 و نول (N). خروجی OUT از طریق ۲ عدد مقاومت 4.7kΩ به پین G32 (ADC1_CH4) روی ESP32 می‌رود.',
  },
  ds18b20: {
    title: 'سنسور دمای ضدآب DS18B20',
    summary: 'سیم قرمز به 3V3، سیم مشکی به GND، سیم زرد به G4 (1-Wire) و یک عدد مقاومت 4.7kΩ بین G4 و 3V3 قرار می‌گیرد.',
  },
  relay: {
    title: 'ماژول رله 5V (JQC3F-05VDC-C)',
    summary: 'پایه COM به‌صورت داخلی روی مس برد از L1* تغذیه می‌شود و خروجی NO پس از عبور از اسنابر داخلی به ترمینال A1 می‌رود. حالت تحریک (Hi-Z 2TY / Active-LOW / Active-HIGH) از /tech قابل انتخاب است.',
  },
  contactor: {
    title: 'کنتاکتور صنعتی برق اصلی ماینرها',
    summary: 'فقط ۲ سیم A1/A2 از ترمینال CONTACTOR به بوبین کنتاکتور می‌روند (اسنابر 104K + 100Ω + 14D431K موازی A1/A2 روی برد لحیم شده است).',
  },
  esp32: {
    title: 'برد مرکزی ESP-WROOM-32 (CP2102 38-Pin)',
    summary: 'مغز سیستم: خواندن ADC1 (پین‌های G34, G35, G32)، سنسور دما (G4)، فرمان رله (G23)، چراغ وضعیت (G2) و ارتباط وای‌فای چندشبکه با سرور MQTT.',
  },
};

export const WiringSchematic: React.FC<WiringSchematicProps> = ({
  phaseMode,
  onChangePhaseMode,
  voltageSenseMode,
  onChangeVoltageSenseMode,
  powerFeedMode,
  onChangePowerFeedMode,
}) => {
  const [highlight, setHighlight] = useState<HighlightTarget>('all');
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);

  const spec = buildHardwareSpec(phaseMode, voltageSenseMode, powerFeedMode);
  const adcCheck = validateAdc1Safety(spec);

  const showL2 = spec.activeZmptCount >= 2;
  const showL3 = spec.activeZmptCount >= 3;
  const isDivider = voltageSenseMode === '5v_divider';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isFullscreen) setIsFullscreen(false);
        else if (highlight !== 'all') setHighlight('all');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, highlight]);

  const toggleTarget = (target: HighlightTarget, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (dragStartRef.current?.moved) return;
    setHighlight((prev) => (prev === target ? 'all' : target));
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
      moved: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragStartRef.current.moved = true;
      setPan({
        x: dragStartRef.current.panX + dx,
        y: dragStartRef.current.panY + dy,
      });
    }
  };

  const handlePointerUp = () => {
    setIsDragging(false);
    setTimeout(() => {
      if (dragStartRef.current) dragStartRef.current.moved = false;
      dragStartRef.current = null;
    }, 0);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !isFullscreen) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.14 : -0.14;
    setZoom((z) => Math.min(2.4, Math.max(0.55, Number((z + delta).toFixed(2)))));
  };

  // Focus/Dim helper for SVG groups
  const groupStyle = (
    matchTargets: HighlightTarget[],
    active = true
  ): { opacity: number; filter?: string; transition: string } => {
    if (!active) {
      return {
        opacity: highlight === 'all' ? 0.18 : 0.08,
        filter: highlight === 'all' ? undefined : 'url(#bgBlur)',
        transition: 'opacity 180ms ease',
      };
    }
    if (highlight === 'all' || matchTargets.includes(highlight)) {
      return {
        opacity: 1,
        transition: 'opacity 180ms ease',
      };
    }
    return {
      opacity: 0.14,
      filter: 'url(#bgBlur)',
      transition: 'opacity 180ms ease',
    };
  };

  const isSelected = (t: HighlightTarget) => highlight === t;

  const hardwarePhotos = [
    {
      src: '/assets/aistudio/___-_____-ESP32-WROOM-__-_______-______-_-____-CP2102-___-38-____7e6abb15.jpg',
      title: 'برد ESP32 CP2102 (۳۸ پین واقعی شما)',
      caption: 'وقتی USB بالا و چیپ‌ها روبه‌روی شماست: ردیف چپ CLK تا GND (سمت دکمه BOOT) و ردیف راست V5 تا 3V3 (سمت دکمه RST)',
    },
    {
      src: '/assets/aistudio/________________3c81089e.jpg',
      title: 'چیدمان روی برد سوراخ‌دار',
      caption: '۱ عدد رله آبی + ۳ عدد ماژول ZMPT101B در کنار ESP32',
    },
    {
      src: '/assets/aistudio/________________1773a7f5.jpg',
      title: 'پشت ماژول ولتاژ (ZMPT101B)',
      caption: 'ترمینال AC با برچسب L / N و هدر خروجی VCC / OUT / GND / GND',
    },
    {
      src: '/assets/aistudio/________________8fb7ef7b.jpg',
      title: 'ماژول رله JQC3F-05VDC-C',
      caption: 'پین‌های VCC / GND / IN و LED وضعیت (بویین 5V، کنتاکت برای کنتاکتور)',
    },
  ];

  const activeMeta = TARGET_INFO[highlight];

  return (
    <div className="space-y-5">
      {/* Control Toolbar */}
      <section className="max-w-7xl mx-auto bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900">
              نقشه تعاملی سیم‌کشی سخت‌افزار SilentSho Pro
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              برد یونیورسال تک‌مدل (قابل استفاده برای تک‌فاز تا سه‌فاز بدون نیاز به نقشه جدا): ۳ ترمینال ساده (5V IN · AC IN · CONTACTOR A1/A2) و سیم‌کشی داخلی L1*→COM و اسنابر روی برد
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Phase Mode Segmented Control */}
            <div
              className="inline-flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200"
              role="group"
              aria-label="انتخاب نوع برق ورودی"
            >
              {(
                [
                  { id: '3phase', label: '۳ فاز (L1·L2·L3)' },
                  { id: '2phase', label: '۲ فاز (L1·L2)' },
                  { id: '1phase', label: 'تک‌فاز (L1)' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangePhaseMode(item.id)}
                  className={`px-2.5 sm:px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    phaseMode === item.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Power Feed Selector (Micro-USB vs Direct V5 for <=1A adapters) */}
            <div
              className="inline-flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200"
              role="group"
              aria-label="نحوه ورود برق آداپتور 5V"
            >
              <button
                type="button"
                onClick={() => onChangePowerFeedMode('micro_usb')}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  powerFeedMode === 'micro_usb'
                    ? 'bg-rose-700 text-white'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                ورودی از Micro-USB برد
              </button>
              <button
                type="button"
                onClick={() => onChangePowerFeedMode('v5_direct')}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  powerFeedMode === 'v5_direct'
                    ? 'bg-rose-700 text-white'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                ورودی مستقیم ریل V5 (آداپتور &lt;1A)
              </button>
            </div>

            {/* ZMPT Supply / Divider Mode */}
            <div
              className="inline-flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200"
              role="group"
              aria-label="روش اتصال خروجی ZMPT101B"
            >
              <button
                type="button"
                onClick={() => onChangeVoltageSenseMode('5v_divider')}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  voltageSenseMode === '5v_divider'
                    ? 'bg-sky-700 text-white'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                تغذیه 5V + مقسم 4.7kΩ (پیشنهادی)
              </button>
              <button
                type="button"
                onClick={() => onChangeVoltageSenseMode('3v3_direct')}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  voltageSenseMode === '3v3_direct'
                    ? 'bg-sky-700 text-white'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                تغذیه 3.3V مستقیم
              </button>
            </div>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-200">
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
            <div className="text-xs text-slate-500">حالت انتخابی برق</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
              {spec.phaseLabel}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
            <div className="text-xs text-slate-500">مقاومت 4.7kΩ مورد نیاز (فقط همین مدل)</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums font-mono">
              {spec.resistors.totalRequired} عدد الزامی (+{spec.resistors.relayPulldownOptional} اختیاری)
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
            <div className="text-xs text-slate-500">وضعیت ایمنی پین‌های ADC1</div>
            <div className="flex items-center gap-1.5 text-sm font-bold text-emerald-700 mt-0.5">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{adcCheck.valid ? 'بدون تداخل با Wi-Fi (ADC1)' : 'خطا در پین'}</span>
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
            <div className="text-xs text-slate-500">خازن 1000µF و تغذیه</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5">
              {powerFeedMode === 'micro_usb' ? 'Micro-USB → V5 + خازن روی V5/GND' : 'مستقیم به ریل V5/GND + خازن'}
            </div>
          </div>
        </div>
      </section>

      {/* EXPANSIVE FULL-WIDTH ZOOMABLE & CLICK-TO-HIGHLIGHT BLUEPRINT */}
      <section
        className={
          isFullscreen
            ? 'fixed inset-0 z-50 bg-white flex flex-col'
            : 'w-full bg-white border-y sm:border sm:rounded-xl border-slate-200 overflow-hidden shadow-sm'
        }
      >
        {/* Interactive Filter + Zoom Bar */}
        <div className="px-4 sm:px-6 py-3 border-b border-slate-200 bg-slate-50 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 shrink-0">
          {/* Component Quick Selectors */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 ml-2">
              <MousePointerClick className="w-4 h-4 text-sky-700" />
              کلیک روی قطعه یا انتخاب مسیر:
            </span>
            {(
              [
                { id: 'all', label: 'نمایش همه' },
                { id: 'usb_power', label: 'تغذیه Micro-USB / 5V' },
                { id: 'cap_1000', label: 'خازن 1000µF' },
                { id: 'zmpt_1', label: 'فاز ۱ (G34)' },
                { id: 'zmpt_2', label: 'فاز ۲ (G35)', disabled: !showL2 },
                { id: 'zmpt_3', label: 'فاز ۳ (G32)', disabled: !showL3 },
                { id: 'ds18b20', label: 'دما DS18B20 (G4)' },
                { id: 'relay', label: 'رله آبی (G23)' },
                { id: 'contactor', label: 'کنتاکتور قدرت' },
              ] as const
            ).map((btn) => {
              const disabled = 'disabled' in btn && btn.disabled;
              return (
                <button
                  key={btn.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => setHighlight(btn.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                    highlight === btn.id
                      ? 'bg-sky-700 text-white border-sky-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>

          {/* Zoom & Fullscreen Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex items-center bg-white border border-slate-300 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.2).toFixed(2))))}
                className="p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="کوچک‌نمایی"
                title="کوچک‌نمایی"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="px-2.5 text-xs font-mono font-bold text-slate-800 tabular-nums border-x border-slate-200 min-w-[54px] text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(2))))}
                className="p-1.5 text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="بزرگ‌نمایی"
                title="بزرگ‌نمایی"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={resetView}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
              title="بازگشت زوم به حالت استاندارد"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>۱۰۰٪</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsFullscreen((v) => !v);
                resetView();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span>{isFullscreen ? 'بستن تمام‌صفحه' : 'نمایش تمام‌صفحه'}</span>
            </button>
          </div>
        </div>

        {/* Active Highlight Info Strip */}
        <div
          className={`px-4 sm:px-6 py-2.5 border-b text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 shrink-0 ${
            highlight === 'all'
              ? 'bg-sky-50/70 border-slate-200 text-slate-700'
              : 'bg-amber-50 border-amber-200 text-amber-950'
          }`}
        >
          <div className="flex items-center gap-2">
            <Eye className="w-4 h-4 shrink-0 text-sky-700" />
            <span>
              <strong>{activeMeta.title}:</strong> {activeMeta.summary}
            </span>
          </div>
          {highlight !== 'all' && (
            <button
              type="button"
              onClick={() => setHighlight('all')}
              className="px-2.5 py-1 text-xs font-bold bg-white border border-amber-300 text-amber-900 rounded-md hover:bg-amber-100 cursor-pointer shrink-0 self-start sm:self-auto"
            >
              نمایش همه مسیرها
            </button>
          )}
        </div>

        {/* Large Interactive Pannable / Zoomable SVG Stage */}
        <div
          className={`blueprint-grid relative overflow-hidden select-none ${
            isFullscreen ? 'flex-1' : 'h-[72vh] min-h-[580px] max-h-[860px]'
          } ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
          dir="ltr"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          onWheel={handleWheel}
          onClick={() => {
            if (!dragStartRef.current?.moved && highlight !== 'all') {
              setHighlight('all');
            }
          }}
        >
          <div className="absolute bottom-2.5 right-3 z-10 bg-white/90 backdrop-blur border border-slate-300 rounded-md px-2.5 py-1 text-[11px] font-medium text-slate-600 pointer-events-none" dir="rtl">
            با کشیدن صفحه جابه‌جا شوید · بزرگ‌نمایی با + / - یا Ctrl + اسکرول · روی هر قطعه کلیک کنید
          </div>

          <div
            className="w-full h-full flex items-center justify-center p-2 sm:p-4"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: isDragging ? 'none' : 'transform 120ms ease-out',
            }}
          >
            <svg
              viewBox="0 0 1320 820"
              className="w-full h-full max-w-[1440px]"
              role="img"
              aria-label={`نقشه سیم‌کشی ${spec.phaseLabel}`}
              data-testid="wiring-svg"
            >
              <defs>
                {/* Background blur filter for non-highlighted parts */}
                <filter id="bgBlur" x="-10%" y="-10%" width="120%" height="120%">
                  <feGaussianBlur stdDeviation="1.35" />
                </filter>
                {/* Glow filter for clicked/active component */}
                <filter id="activeGlow" x="-15%" y="-15%" width="130%" height="130%">
                  <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor="#0284c7" floodOpacity="0.45" />
                </filter>
              </defs>

              {/* ================= SECTION TITLES ================= */}
              <g style={groupStyle(['all', 'zmpt_1', 'zmpt_2', 'zmpt_3', 'esp32', 'usb_power', 'ds18b20', 'relay', 'contactor', 'cap_1000'])}>
                <text x="235" y="26" textAnchor="middle" fill="#334155" fontSize="14" fontWeight="700">
                  1. Temp Sensor (G4) + Relay (G23) + Contactor
                </text>
                <text x="643" y="26" textAnchor="middle" fill="#0f172a" fontSize="14" fontWeight="700">
                  2. ESP32 DevKit (CP2102 · USB Top) + 1000µF Cap
                </text>
                <text x="1065" y="26" textAnchor="middle" fill="#334155" fontSize="14" fontWeight="700">
                  3. 5V Power + AC Voltage Sensors (ZMPT101B)
                </text>
              </g>

              {/* ================= POWER DISTRIBUTION RAILS (V5, 3V3, GND) ================= */}
              {/* Main 5V Power Bus (Red) — Right Pin 1 (V5 @ x=776, y=114) */}
              <g
                style={groupStyle(['usb_power', 'cap_1000', 'relay', 'esp32', ...(isDivider ? (['zmpt_1', 'zmpt_2', 'zmpt_3'] as HighlightTarget[]) : [])])}
              >
                {/* Right side to 5V Adapter & ZMPTs & Bottom Cap & Left to Relay VCC */}
                <path
                  d="M 776 114 L 842 114 L 842 68 L 434 68 L 434 366 L 395 366"
                  fill="none"
                  stroke="#dc2626"
                  strokeWidth={isSelected('usb_power') ? 4.2 : 3}
                />
                <circle cx="842" cy="114" r="4" fill="#dc2626" />
                {isDivider && (
                  <path
                    d="M 842 114 L 976 114 L 976 557 M 976 137 L 998 137 M 976 347 L 998 347 M 976 557 L 998 557"
                    fill="none"
                    stroke="#dc2626"
                    strokeWidth={isSelected('usb_power') ? 3.5 : 2.5}
                  />
                )}
              </g>

              {/* 3.3V Bus (Orange) — Right Pin 19 (3V3 @ x=776, y=510) */}
              <g
                style={groupStyle([
                  'ds18b20',
                  'esp32',
                  ...(!isDivider ? (['zmpt_1', 'zmpt_2', 'zmpt_3'] as HighlightTarget[]) : []),
                ])}
              >
                <path
                  d="M 776 510 L 808 510 L 808 584 L 460 584 L 460 152 L 395 152"
                  fill="none"
                  stroke="#ea580c"
                  strokeWidth={isSelected('ds18b20') ? 3.8 : 2.6}
                />
                {!isDivider && (
                  <path
                    d="M 808 510 L 808 114 L 976 114 L 976 557 M 976 137 L 998 137 M 976 347 L 998 347 M 976 557 L 998 557"
                    fill="none"
                    stroke="#ea580c"
                    strokeWidth="2.6"
                  />
                )}
              </g>

              {/* Common GND Bus (Dark Slate) — Left Pin 13/19 + Right Pin 6 */}
              <g
                style={groupStyle(['usb_power', 'cap_1000', 'zmpt_1', 'zmpt_2', 'zmpt_3', 'ds18b20', 'relay', 'esp32'])}
              >
                {/* Right Pin 6 (GND @ x=776, y=224) -> bottom bus -> Left Relay & DS18B20 & ZMPTs */}
                <path
                  d="M 776 224 L 826 224 L 826 726 L 414 726 L 414 396 L 395 396"
                  fill="none"
                  stroke="#1e293b"
                  strokeWidth={isSelected('usb_power') || isSelected('cap_1000') ? 4 : 3}
                />
                <path d="M 414 396 L 414 226 L 395 226" fill="none" stroke="#1e293b" strokeWidth="2.6" />
                <path d="M 510 510 L 414 510" fill="none" stroke="#1e293b" strokeWidth="2.4" />
                <circle cx="414" cy="510" r="3.5" fill="#1e293b" />
                <path d="M 510 378 L 414 378" fill="none" stroke="#1e293b" strokeWidth="2" />
                <circle cx="414" cy="378" r="3.2" fill="#1e293b" />
                {/* Right-side GND rail to ZMPT GND pins & 4.7k bottom dividers */}
                <path
                  d="M 826 726 L 960 726 L 960 197 M 960 197 L 998 197 M 960 407 L 998 407 M 960 617 L 998 617"
                  fill="none"
                  stroke="#1e293b"
                  strokeWidth="2.5"
                />
                <circle cx="826" cy="726" r="4" fill="#1e293b" />
              </g>

              {/* ================= 5V ADAPTER INPUT BLOCK (Right-Top near V5) ================= */}
              <g
                className="cursor-pointer"
                onClick={(e) => toggleTarget('usb_power', e)}
                style={groupStyle(['usb_power', 'cap_1000', 'esp32'])}
                filter={isSelected('usb_power') ? 'url(#activeGlow)' : undefined}
              >
                <rect
                  x="768"
                  y="34"
                  width="206"
                  height="46"
                  rx="8"
                  fill="#fff1f2"
                  stroke="#e11d48"
                  strokeWidth={isSelected('usb_power') ? 3 : 2}
                />
                <text x="871" y="53" textAnchor="middle" fill="#9f1239" fontSize="11" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                  {powerFeedMode === 'micro_usb' ? '5V Adapter (1A) → USB' : '5V Adapter (<1A) → V5'}
                </text>
                <text x="871" y="70" textAnchor="middle" fill="#be123c" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                  {powerFeedMode === 'micro_usb' ? 'Feeds USB Port → J107 → V5' : 'Direct to V5 (+) & GND (-)'}
                </text>

                {powerFeedMode === 'micro_usb' ? (
                  <path d="M 768 50 L 643 50 L 643 83" fill="none" stroke="#e11d48" strokeWidth="3" strokeDasharray="5 2" />
                ) : (
                  <>
                    <path d="M 842 80 L 842 114" fill="none" stroke="#e11d48" strokeWidth="3.2" />
                    <circle cx="842" cy="114" r="4" fill="#e11d48" />
                    <path d="M 826 80 L 826 224" fill="none" stroke="#1e293b" strokeWidth="2.4" strokeDasharray="4 2" />
                  </>
                )}
              </g>

              {/* ================= 1000uF ELECTROLYTIC CAPACITOR ================= */}
              <g
                className="cursor-pointer"
                onClick={(e) => toggleTarget('cap_1000', e)}
                style={groupStyle(['cap_1000', 'usb_power', 'esp32'])}
                filter={isSelected('cap_1000') ? 'url(#activeGlow)' : undefined}
              >
                <rect x="640" y="626" width="102" height="60" rx="8" fill="#0f172a" stroke="#475569" strokeWidth={isSelected('cap_1000') ? 3 : 2} />
                <rect x="720" y="628" width="20" height="56" rx="4" fill="#e2e8f0" />
                <text x="730" y="662" textAnchor="middle" fill="#0f172a" fontSize="15" fontWeight="800">-</text>
                <text x="680" y="652" textAnchor="middle" fill="#ffffff" fontSize="12.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">1000µF</text>
                <text x="680" y="670" textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="JetBrains Mono, monospace">Cap (+ / -)</text>
                {/* Cap + lead to V5 */}
                <path d="M 658 626 L 658 604 L 842 604 L 842 114" fill="none" stroke="#dc2626" strokeWidth={isSelected('cap_1000') ? 3.5 : 2.5} />
                <circle cx="842" cy="114" r="4.5" fill="#dc2626" />
                <text x="646" y="618" fill="#dc2626" fontSize="13" fontWeight="800">+</text>
                {/* Cap - lead to GND */}
                <path d="M 730 686 L 730 726" fill="none" stroke="#1e293b" strokeWidth={isSelected('cap_1000') ? 3.5 : 2.5} />
                <circle cx="730" cy="726" r="4.5" fill="#1e293b" />
              </g>

              {/* ================= ESP32 38-PIN DEVKIT (EXACT 1:1 SILKSCREEN PHOTO MATCH) ================= */}
              <g
                className="cursor-pointer"
                onClick={(e) => toggleTarget('esp32', e)}
                style={groupStyle(['esp32', 'usb_power', 'cap_1000', 'zmpt_1', 'zmpt_2', 'zmpt_3', 'ds18b20', 'relay'])}
                filter={isSelected('esp32') ? 'url(#activeGlow)' : undefined}
              >
                {/* Main Black PCB */}
                <rect
                  x="509"
                  y="92"
                  width="268"
                  height="462"
                  rx="10"
                  fill="#1e293b"
                  stroke={isSelected('esp32') ? '#38bdf8' : '#0f172a'}
                  strokeWidth={isSelected('esp32') ? 3.5 : 2.5}
                />

                {/* Yellow Plastic Pin Header Strips (matching user's CP2102 photo) */}
                <rect x="505" y="103" width="16" height="418" rx="3" fill="#eab308" stroke="#a16207" strokeWidth="1" opacity="0.92" />
                <rect x="765" y="103" width="16" height="418" rx="3" fill="#eab308" stroke="#a16207" strokeWidth="1" opacity="0.92" />

                {/* Micro-USB Port + BOOT Switch (Left / CLK side) + RST Switch (Right / V5 side) */}
                <rect x="619" y="83" width="48" height="20" rx="3" fill="#cbd5e1" stroke="#64748b" />
                <text x="643" y="97" textAnchor="middle" fill="#0f172a" fontSize="9.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">USB</text>

                <text x="603" y="83" textAnchor="middle" fill="#0369a1" fontSize="7.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">BOOT</text>
                <rect x="593" y="88" width="20" height="13" rx="2" fill="#e2e8f0" stroke="#64748b" />
                <circle cx="603" cy="94.5" r="3.4" fill="#0284c7" />

                <text x="683" y="83" textAnchor="middle" fill="#475569" fontSize="7.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">RST</text>
                <rect x="673" y="88" width="20" height="13" rx="2" fill="#e2e8f0" stroke="#64748b" />
                <circle cx="683" cy="94.5" r="3.4" fill="#334155" />

                {/* J107 Diode + AMS1117 + CP2102 + Onboard LED(G2) */}
                <rect x="651" y="114" width="24" height="12" rx="2" fill="#475569" stroke="#94a3b8" strokeWidth="0.8" />
                <text x="663" y="123" textAnchor="middle" fill="#f8fafc" fontSize="6.8" fontFamily="JetBrains Mono, monospace">J107</text>

                <rect x="611" y="112" width="34" height="15" rx="2" fill="#0f172a" stroke="#64748b" strokeWidth="0.8" />
                <text x="628" y="122" textAnchor="middle" fill="#cbd5e1" fontSize="7.2" fontFamily="JetBrains Mono, monospace">1117</text>

                <rect x="623" y="148" width="40" height="32" rx="3" fill="#334155" stroke="#64748b" />
                <text x="643" y="168" textAnchor="middle" fill="#e2e8f0" fontSize="9.5" fontFamily="JetBrains Mono, monospace">CP2102</text>

                <circle cx="643" cy="204" r="5" fill="#38bdf8" stroke="#0284c7" strokeWidth="1.5" />
                <text x="643" y="221" textAnchor="middle" fill="#7dd3fc" fontSize="8.5" fontFamily="JetBrains Mono, monospace">LED(G2)</text>

                {/* ESP-WROOM-32 Metal Shield & PCB Meander Antenna */}
                <rect x="611" y="268" width="64" height="202" rx="4" fill="#94a3b8" stroke="#64748b" strokeWidth="1.5" />
                <text x="643" y="346" textAnchor="middle" fill="#0f172a" fontSize="11" fontWeight="700" fontFamily="JetBrains Mono, monospace">ESP-32</text>
                <text x="643" y="364" textAnchor="middle" fill="#1e293b" fontSize="9.5" fontWeight="600" fontFamily="JetBrains Mono, monospace">WROOM-32</text>
                <text x="643" y="382" textAnchor="middle" fill="#334155" fontSize="8.5" fontFamily="JetBrains Mono, monospace">38-PIN</text>
                <text x="643" y="400" textAnchor="middle" fill="#334155" fontSize="8" fontFamily="JetBrains Mono, monospace">Wi-Fi/BT</text>

                <rect x="611" y="476" width="64" height="62" rx="3" fill="#0f172a" stroke="#334155" strokeWidth="1" />
                <path
                  d="M 622 528 L 622 488 L 632 488 L 632 520 L 642 520 L 642 488 L 652 488 L 652 520 L 664 520 L 664 488"
                  fill="none"
                  stroke="#b45309"
                  strokeWidth="2.2"
                />
                <text x="643" y="546" textAnchor="middle" fill="#94a3b8" fontSize="7.5" fontFamily="JetBrains Mono, monospace">ANTENNA</text>

                {/* ALL 19 Left Rail Pins (Pin 1 CLK .. Pin 19 GND) */}
                {ESP32_38PIN_LEFT.map((pin: Esp32HeaderPin, idx: number) => {
                  const y = 114 + idx * 22;
                  const roleColor =
                    pin.role === 'ds18b20'
                      ? '#eab308'
                      : pin.role === 'relay'
                      ? '#16a34a'
                      : pin.role === 'led'
                      ? '#38bdf8'
                      : pin.role === 'boot_btn'
                      ? '#0ea5e9'
                      : pin.role === 'gnd'
                      ? '#0f172a'
                      : pin.role === 'flash_no_touch'
                      ? '#7f1d1d'
                      : '#475569';
                  const isActivePin =
                    pin.role === 'ds18b20' ||
                    pin.role === 'relay' ||
                    pin.role === 'led' ||
                    pin.role === 'boot_btn' ||
                    pin.role === 'gnd';

                  return (
                    <g key={`L-${pin.pinNum}-${pin.label}`}>
                      <circle cx="515" cy={y} r="4.5" fill={roleColor} stroke="#fef9c3" strokeWidth="1.2" />
                      <text
                        x="525"
                        y={y + 3}
                        fill={pin.role === 'flash_no_touch' ? '#fda4af' : isActivePin ? '#ffffff' : '#94a3b8'}
                        fontSize="8"
                        fontWeight={isActivePin ? '700' : '500'}
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {pin.pinNum} {pin.label}
                        {pin.note ? ` (${pin.note})` : ''}
                      </text>
                    </g>
                  );
                })}

                {/* ALL 19 Right Rail Pins (Pin 1 V5 .. Pin 19 3V3) */}
                {ESP32_38PIN_RIGHT.map((pin: Esp32HeaderPin, idx: number) => {
                  const y = 114 + idx * 22;
                  const roleColor =
                    pin.role === 'power5v'
                      ? '#ef4444'
                      : pin.role === 'power3v3'
                      ? '#f97316'
                      : pin.role === 'gnd'
                      ? '#0f172a'
                      : pin.role === 'adc_l1'
                      ? '#d97706'
                      : pin.role === 'adc_l2'
                      ? showL2
                        ? '#0ea5e9'
                        : '#475569'
                      : pin.role === 'adc_l3'
                      ? showL3
                        ? '#8b5cf6'
                        : '#475569'
                      : pin.role === 'flash_no_touch'
                      ? '#7f1d1d'
                      : '#475569';
                  const isActivePin =
                    pin.role === 'power5v' ||
                    pin.role === 'power3v3' ||
                    pin.role === 'gnd' ||
                    pin.role === 'adc_l1' ||
                    (pin.role === 'adc_l2' && showL2) ||
                    (pin.role === 'adc_l3' && showL3);

                  return (
                    <g key={`R-${pin.pinNum}-${pin.label}`}>
                      <circle cx="771" cy={y} r="4.5" fill={roleColor} stroke="#fef9c3" strokeWidth="1.2" />
                      <text
                        x="761"
                        y={y + 3}
                        textAnchor="end"
                        fill={pin.role === 'flash_no_touch' ? '#fda4af' : isActivePin ? '#ffffff' : '#94a3b8'}
                        fontSize="8"
                        fontWeight={isActivePin ? '700' : '500'}
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {pin.note && !(pin.role === 'adc_l2' && !showL2) && !(pin.role === 'adc_l3' && !showL3) ? `(${pin.note}) ` : ''}
                        {pin.label} {pin.pinNum}
                      </text>
                    </g>
                  );
                })}
              </g>

              {/* ================= 3x ZMPT101B MODULES + 4.7k DIVIDERS (RIGHT SIDE, FACING G34/G35/G32) ================= */}
              {[
                {
                  idx: 1,
                  target: 'zmpt_1' as HighlightTarget,
                  y: 95,
                  phase: 'L1 (R)',
                  espPinY: 422, // Right Pin 15: G34
                  wireColor: '#d97706',
                  active: true,
                },
                {
                  idx: 2,
                  target: 'zmpt_2' as HighlightTarget,
                  y: 305,
                  phase: 'L2 (S)',
                  espPinY: 400, // Right Pin 14: G35
                  wireColor: '#0284c7',
                  active: showL2,
                },
                {
                  idx: 3,
                  target: 'zmpt_3' as HighlightTarget,
                  y: 515,
                  phase: 'L3 (T)',
                  espPinY: 378, // Right Pin 13: G32
                  wireColor: '#7c3aed',
                  active: showL3,
                },
              ].map((zmpt) => {
                const vccY = zmpt.y + 42;
                const outY = zmpt.y + 72;
                const gndY = zmpt.y + 102;
                const divX = 890 - (zmpt.idx - 1) * 20;
                const selected = isSelected(zmpt.target);

                return (
                  <g
                    key={zmpt.idx}
                    className={zmpt.active ? 'cursor-pointer' : 'cursor-not-allowed'}
                    onClick={(e) => zmpt.active && toggleTarget(zmpt.target, e)}
                    style={groupStyle([zmpt.target], zmpt.active)}
                    filter={selected ? 'url(#activeGlow)' : undefined}
                  >
                    {/* AC Inputs on outer right */}
                    <path d={`M 1173 ${zmpt.y + 44} L 1235 ${zmpt.y + 44}`} fill="none" stroke={zmpt.wireColor} strokeWidth={selected ? 4 : 3} />
                    <path d={`M 1173 ${zmpt.y + 84} L 1235 ${zmpt.y + 84}`} fill="none" stroke="#0ea5e9" strokeWidth={selected ? 3.5 : 2.5} strokeDasharray="5 3" />
                    <text x="1242" y={zmpt.y + 48} textAnchor="start" fill={zmpt.wireColor} fontSize="11.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                      {zmpt.phase}
                    </text>
                    <text x="1242" y={zmpt.y + 88} textAnchor="start" fill="#0369a1" fontSize="11.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                      N
                    </text>

                    {/* ZMPT101B PCB Box */}
                    <rect
                      x="998"
                      y={zmpt.y}
                      width="175"
                      height="128"
                      rx="8"
                      fill="#eff6ff"
                      stroke={selected ? zmpt.wireColor : '#1d4ed8'}
                      strokeWidth={selected ? 3 : 2}
                    />
                    <rect x="1108" y={zmpt.y + 20} width="54" height="88" rx="4" fill="#38bdf8" stroke="#0284c7" strokeWidth="1.5" />
                    <text x="1135" y={zmpt.y + 58} textAnchor="middle" fill="#0c4a6e" fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">ZMPT</text>
                    <text x="1135" y={zmpt.y + 72} textAnchor="middle" fill="#0c4a6e" fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">101B</text>
                    <rect x="1076" y={zmpt.y + 72} width="24" height="32" rx="2" fill="#2563eb" />
                    <circle cx="1088" cy={zmpt.y + 84} r="5" fill="#fde047" />
                    <text x="1088" y={zmpt.y + 115} textAnchor="middle" fill="#1e3a8a" fontSize="9" fontFamily="JetBrains Mono, monospace">W104</text>

                    <text x="1055" y={zmpt.y + 18} textAnchor="middle" fill="#1e3a8a" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                      #{zmpt.idx} LM358_V3
                    </text>

                    <text x="1006" y={vccY + 4} textAnchor="start" fill="#dc2626" fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">VCC</text>
                    <text x="1006" y={outY + 4} textAnchor="start" fill={zmpt.wireColor} fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">OUT</text>
                    <text x="1006" y={gndY + 4} textAnchor="start" fill="#0f172a" fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">GND</text>

                    {/* Signal Trace + 4.7k Voltage Divider -> Right Pin G34/G35/G32 */}
                    {isDivider ? (
                      <>
                        <line x1="998" y1={outY} x2="942" y2={outY} stroke={zmpt.wireColor} strokeWidth={selected ? 3.8 : 2.6} />
                        <rect x="906" y={outY - 9} width="36" height="18" rx="3" fill="#fef3c7" stroke="#b45309" strokeWidth="1.5" />
                        <text x="924" y={outY + 4} textAnchor="middle" fill="#78350f" fontSize="9.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">4.7k</text>
                        <path
                          d={`M 906 ${outY} L ${divX} ${outY} L ${divX} ${zmpt.espPinY} L 776 ${zmpt.espPinY}`}
                          fill="none"
                          stroke={zmpt.wireColor}
                          strokeWidth={selected ? 3.8 : 2.6}
                        />
                        <circle cx={divX} cy={outY} r="3.5" fill={zmpt.wireColor} />
                        <line x1={divX} y1={outY} x2={divX} y2={outY + 18} stroke="#475569" strokeWidth="2" />
                        <rect x={divX - 10} y={outY + 18} width="20" height="30" rx="3" fill="#fef3c7" stroke="#b45309" strokeWidth="1.5" />
                        <text x={divX} y={outY + 36} textAnchor="middle" fill="#78350f" fontSize="8" fontWeight="700" fontFamily="JetBrains Mono, monospace">4.7k</text>
                        <path d={`M ${divX} ${outY + 48} L ${divX} ${gndY + 12} L 960 ${gndY + 12}`} fill="none" stroke="#1e293b" strokeWidth="2" />
                      </>
                    ) : (
                      <path
                        d={`M 998 ${outY} L ${divX} ${outY} L ${divX} ${zmpt.espPinY} L 776 ${zmpt.espPinY}`}
                        fill="none"
                        stroke={zmpt.wireColor}
                        strokeWidth={selected ? 3.8 : 2.6}
                      />
                    )}
                  </g>
                );
              })}

              {/* ================= DS18B20 TEMPERATURE SENSOR (LEFT SIDE, FACING G4) ================= */}
              <g
                className="cursor-pointer"
                onClick={(e) => toggleTarget('ds18b20', e)}
                style={groupStyle(['ds18b20'])}
                filter={isSelected('ds18b20') ? 'url(#activeGlow)' : undefined}
              >
                <rect x="165" y="104" width="230" height="142" rx="8" fill="#fefce8" stroke={isSelected('ds18b20') ? '#b45309' : '#ca8a04'} strokeWidth={isSelected('ds18b20') ? 3 : 2} />
                <text x="280" y="125" textAnchor="middle" fill="#713f12" fontSize="13" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                  DS18B20 Probe
                </text>
                <text x="383" y="156" textAnchor="end" fill="#ea580c" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">RED (VCC 3.3V)</text>
                <text x="383" y="194" textAnchor="end" fill="#a16207" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">YELLOW (DATA)</text>
                <text x="383" y="230" textAnchor="end" fill="#0f172a" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">BLACK (GND)</text>
                <rect x="180" y="162" width="58" height="18" rx="9" fill="#94a3b8" stroke="#475569" strokeWidth="1.5" />
                <text x="209" y="196" textAnchor="middle" fill="#713f12" fontSize="9.5">Stainless Probe</text>

                {/* Left Pin 7 (G4 @ x=510, y=246) -> DATA Wire (y=190) */}
                <path d="M 510 246 L 492 246 L 492 190 L 395 190" fill="none" stroke="#eab308" strokeWidth={isSelected('ds18b20') ? 4.2 : 3} />
                {/* 4.7k Pull-Up to 3V3 (y=152) */}
                <path d="M 492 190 L 492 152 L 484 152" fill="none" stroke="#eab308" strokeWidth="2.2" />
                <circle cx="492" cy="190" r="4" fill="#ca8a04" />
                <rect x="448" y="143" width="36" height="18" rx="3" fill="#fef3c7" stroke="#b45309" strokeWidth="1.5" />
                <text x="466" y="156" textAnchor="middle" fill="#78350f" fontSize="9.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">4.7k</text>
                <line x1="448" y1="152" x2="460" y2="152" stroke="#ea580c" strokeWidth="2.2" />
                <circle cx="460" cy="152" r="3.5" fill="#ea580c" />
              </g>

              {/* ================= 5V RELAY MODULE (LEFT SIDE, FACING G23) ================= */}
              <g
                className="cursor-pointer"
                onClick={(e) => toggleTarget('relay', e)}
                style={groupStyle(['relay', 'contactor'])}
                filter={isSelected('relay') ? 'url(#activeGlow)' : undefined}
              >
                {/* Control Wire: Left Pin 18 (G23 @ x=510, y=488) -> Relay IN (y=426) */}
                <path d="M 510 488 L 492 488 L 492 426 L 395 426" fill="none" stroke="#16a34a" strokeWidth={isSelected('relay') ? 4.2 : 3} />
                {/* Optional 4.7k Pull-Down G23 -> GND */}
                <circle cx="492" cy="426" r="3.5" fill="#16a34a" />
                <line x1="492" y1="426" x2="492" y2="356" stroke="#475569" strokeWidth="1.8" strokeDasharray="3 2" />
                <rect x="474" y="320" width="36" height="36" rx="3" fill="#fef3c7" stroke="#b45309" strokeWidth="1.5" strokeDasharray="3 2" />
                <text x="492" y="336" textAnchor="middle" fill="#78350f" fontSize="9" fontWeight="700" fontFamily="JetBrains Mono, monospace">4.7k</text>
                <text x="492" y="348" textAnchor="middle" fill="#78350f" fontSize="7.5" fontFamily="JetBrains Mono, monospace">opt PD</text>
                <path d="M 492 320 L 492 300 L 414 300" fill="none" stroke="#1e293b" strokeWidth="1.8" strokeDasharray="3 2" />
                <circle cx="414" cy="300" r="3" fill="#1e293b" />

                <rect x="205" y="340" width="190" height="118" rx="8" fill="#dbeafe" stroke={isSelected('relay') ? '#15803d' : '#1d4ed8'} strokeWidth={isSelected('relay') ? 3 : 2} />
                <rect x="255" y="354" width="90" height="72" rx="4" fill="#2563eb" stroke="#1e40af" strokeWidth="1.5" />
                <text x="300" y="386" textAnchor="middle" fill="#ffffff" fontSize="11" fontWeight="700" fontFamily="JetBrains Mono, monospace">JQC3F-5V</text>
                <text x="300" y="402" textAnchor="middle" fill="#bfdbfe" fontSize="9.5" fontFamily="JetBrains Mono, monospace">10A Coil Drive</text>

                <text x="387" y="370" textAnchor="end" fill="#dc2626" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">VCC</text>
                <text x="387" y="400" textAnchor="end" fill="#0f172a" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">GND</text>
                <text x="387" y="430" textAnchor="end" fill="#15803d" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">IN</text>

                <text x="213" y="370" textAnchor="start" fill="#0f172a" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">NO</text>
                <text x="213" y="400" textAnchor="start" fill="#0f172a" fontSize="10.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">COM</text>
                <text x="213" y="430" textAnchor="start" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">NC</text>
              </g>

              {/* ================= INDUSTRIAL CONTACTOR ================= */}
              <g
                className="cursor-pointer"
                onClick={(e) => toggleTarget('contactor', e)}
                style={groupStyle(['contactor', 'relay'])}
                filter={isSelected('contactor') ? 'url(#activeGlow)' : undefined}
              >
                {/* Relay NO -> Internal Snubber -> Contactor A1 */}
                <path d="M 205 366 L 156 366 L 156 570 L 210 570" fill="none" stroke="#dc2626" strokeWidth={isSelected('contactor') || isSelected('relay') ? 3.8 : 2.6} />
                <rect x="116" y="454" width="82" height="28" rx="4" fill="#fff1f2" stroke="#e11d48" strokeWidth="1.4" />
                <text x="157" y="466" textAnchor="middle" fill="#9f1239" fontSize="8" fontWeight="700" fontFamily="JetBrains Mono, monospace">SNUBBER داخلی</text>
                <text x="157" y="477" textAnchor="middle" fill="#be123c" fontSize="7.2" fontFamily="JetBrains Mono, monospace">104K+100R+MOV</text>
                {/* Relay COM <- Internal PCB L1* */}
                <path d="M 205 396 L 98 396 L 98 476 L 78 476" fill="none" stroke="#d97706" strokeWidth={isSelected('contactor') || isSelected('relay') ? 3.8 : 2.6} />
                <text x="72" y="474" textAnchor="end" fill="#b45309" fontSize="9.8" fontWeight="700" fontFamily="JetBrains Mono, monospace">L1* (داخلی</text>
                <text x="72" y="486" textAnchor="end" fill="#b45309" fontSize="8.8" fontFamily="JetBrains Mono, monospace">مشترک با COM)</text>

                <rect x="45" y="496" width="355" height="172" rx="10" fill="#f8fafc" stroke={isSelected('contactor') ? '#0284c7' : '#334155'} strokeWidth={isSelected('contactor') ? 3 : 2.2} />
                <text x="222" y="524" textAnchor="middle" fill="#0f172a" fontSize="13" fontWeight="700">
                  Contactor ({spec.activeZmptCount}P · ترمینال A1/A2 برد)
                </text>
                <text x="222" y="542" textAnchor="middle" fill="#475569" fontSize="10.5">
                  Main Miner Load Switch · A1/A2 از روی برد می‌آیند
                </text>

                <rect x="208" y="558" width="172" height="30" rx="4" fill="#e2e8f0" stroke="#64748b" />
                <text x="218" y="577" fill="#dc2626" fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">A1 (NO+Snub)</text>
                <text x="370" y="577" textAnchor="end" fill="#0f172a" fontSize="10" fontWeight="700" fontFamily="JetBrains Mono, monospace">A2 (N* داخلی)</text>

                <g fontFamily="JetBrains Mono, monospace" fontSize="11" fontWeight="700">
                  <rect x="70" y="604" width="94" height="46" rx="4" fill="#fef3c7" stroke="#d97706" />
                  <text x="117" y="625" textAnchor="middle" fill="#92400e">L1 IN/OUT</text>
                  <text x="117" y="641" textAnchor="middle" fill="#15803d" fontSize="9.5">ACTIVE</text>

                  <rect x="176" y="604" width="94" height="46" rx="4" fill={showL2 ? '#e0f2fe' : '#f1f5f9'} stroke={showL2 ? '#0284c7' : '#cbd5e1'} opacity={showL2 ? 1 : 0.45} />
                  <text x="223" y="625" textAnchor="middle" fill="#075985">L2 IN/OUT</text>
                  <text x="223" y="641" textAnchor="middle" fill={showL2 ? '#15803d' : '#64748b'} fontSize="9.5">{showL2 ? 'ACTIVE' : 'UNUSED'}</text>

                  <rect x="282" y="604" width="94" height="46" rx="4" fill={showL3 ? '#f3e8ff' : '#f1f5f9'} stroke={showL3 ? '#7c3aed' : '#cbd5e1'} opacity={showL3 ? 1 : 0.45} />
                  <text x="329" y="625" textAnchor="middle" fill="#5b21b6">L3 IN/OUT</text>
                  <text x="329" y="641" textAnchor="middle" fill={showL3 ? '#15803d' : '#64748b'} fontSize="9.5">{showL3 ? 'ACTIVE' : 'UNUSED'}</text>
                </g>
              </g>

              {/* ================= COLOR LEGEND BAR ================= */}
              <g transform="translate(80, 770)" fontSize="11.5" fontWeight="600">
                <line x1="0" y1="0" x2="22" y2="0" stroke="#dc2626" strokeWidth="3.5" />
                <text x="28" y="4" fill="#0f172a">5V (V5)</text>

                <line x1="95" y1="0" x2="117" y2="0" stroke="#e11d48" strokeWidth="3" strokeDasharray="4 2" />
                <text x="123" y="4" fill="#9f1239">Adapter 5V</text>

                <line x1="215" y1="0" x2="237" y2="0" stroke="#ea580c" strokeWidth="3.5" />
                <text x="243" y="4" fill="#0f172a">3.3V (3V3)</text>

                <line x1="330" y1="0" x2="352" y2="0" stroke="#1e293b" strokeWidth="3.5" />
                <text x="358" y="4" fill="#0f172a">GND</text>

                <line x1="415" y1="0" x2="437" y2="0" stroke="#d97706" strokeWidth="3.5" />
                <text x="443" y="4" fill="#0f172a">L1 (G34)</text>

                <line x1="515" y1="0" x2="537" y2="0" stroke="#0284c7" strokeWidth="3.5" />
                <text x="543" y="4" fill="#0f172a">L2 (G35)</text>

                <line x1="615" y1="0" x2="637" y2="0" stroke="#7c3aed" strokeWidth="3.5" />
                <text x="643" y="4" fill="#0f172a">L3 (G32)</text>

                <line x1="715" y1="0" x2="737" y2="0" stroke="#eab308" strokeWidth="3.5" />
                <text x="743" y="4" fill="#0f172a">DS18B20 (G4)</text>

                <line x1="850" y1="0" x2="872" y2="0" stroke="#16a34a" strokeWidth="3.5" />
                <text x="878" y="4" fill="#0f172a">Relay IN (G23)</text>

                <rect x="990" y="-7" width="18" height="14" rx="2" fill="#fef3c7" stroke="#b45309" strokeWidth="1.5" />
                <text x="1014" y="4" fill="#78350f">4.7kΩ Resistor Only</text>
              </g>
            </svg>
          </div>
        </div>
      </section>

      {/* Containerized Details Below Expansive Canvas */}
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Micro-USB vs Direct V5 & <=1A Adapter Explanation Card */}
        <section className="bg-rose-50/60 border border-rose-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-rose-900 font-bold text-base">
            <Cable className="w-5 h-5 text-rose-700 shrink-0" />
            <h2>پاسخ فنی درباره ورودی Micro-USB برد و آداپتور ۱ آمپر (یا کمتر) شما</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs sm:text-sm text-slate-800 leading-7">
            <div className="bg-white border border-rose-200 rounded-lg p-4">
              <div className="font-bold text-rose-900 mb-1">۱. چرا پایه V5 را در نقشه کشیده بودیم؟ (ارتباط Micro-USB با V5)</div>
              <p>
                روی برد ESP32 CP2102 شما، وقتی آداپتور ۵ ولت را به <strong>پورت Micro-USB</strong> وصل می‌کنید، برق از یک دیود حفاظتی کوچک (<code className="font-mono bg-slate-100 px-1 rounded">J107</code> کنار USB) عبور کرده و روی پایه <code className="font-mono bg-slate-100 px-1 rounded">V5</code> ظاهر می‌شود! پس وقتی USB وصل است، پایه <code className="font-mono bg-slate-100 px-1 rounded">V5</code> در نقش <strong>خروجی ۵ ولت</strong> عمل می‌کند تا برق بویین رله و ماژول‌های ZMPT را تامین کند (پایه <code className="font-mono bg-slate-100 px-1 rounded">3V3</code> توان روشن کردن رله ۵ ولت را ندارد).
              </p>
            </div>
            <div className="bg-white border border-rose-200 rounded-lg p-4">
              <div className="font-bold text-rose-900 mb-1">۲. آیا آداپتور ۱ آمپر (یا کمتر) جواب می‌دهد؟</div>
              <p>
                مصرف کل مدار شما: ESP32 در زمان Wi-Fi حدود <strong>250–350mA</strong> + رله آبی <strong>80mA</strong> + سه ماژول ZMPT حدود <strong>15mA</strong> = میانگین <strong>~200mA</strong> و پیک لحظه‌ای <strong>~450mA</strong>.
                پس <strong>آداپتور 5V 1A واقعی کاملاً کافی است</strong> (حتی از پورت Micro-USB). اما اگر آداپتور زیر ۱ آمپر واقعی (مثلاً ۵۰۰–۷۰۰mA) یا کابل نازک دارید، به جای Micro-USB برق آداپتور را مستقیم به ریل مشترک <strong>V5 و GND کنار خازن 1000µF</strong> بزنید تا جریان شارژ خازن و بویین رله از دیود کوچک <code className="font-mono bg-slate-100 px-1 rounded">J107</code> عبور نکند و برد ریست نشود.
              </p>
            </div>
          </div>
        </section>

        {/* Critical AC Safety Banner */}
        <section className="bg-red-50 border border-red-200 rounded-xl p-4 flex flex-col md:flex-row md:items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
          <div className="text-sm text-red-950 space-y-1">
            <div className="font-bold">دو قانون حیاتی ایمنی برق شهر (پیش از وصل برق ۲۲۰/۳۸۰ ولت حتماً رعایت شود):</div>
            <ul className="list-disc pr-5 space-y-1 text-red-900">
              <li>
                ترمینال سبز <code className="font-mono bg-red-100 px-1.5 py-0.5 rounded text-xs" dir="ltr">L / N</code> روی هر ماژول <code className="font-mono bg-red-100 px-1.5 py-0.5 rounded text-xs" dir="ltr">ZMPT101B</code> حداکثر 250VAC است؛ بنابراین هر سنسور را <strong>فقط بین فاز و نول (L1-N، L2-N، L3-N)</strong> ببندید و هرگز بین دو فاز (380V) متصل نکنید.
              </li>
              <li>
                رله آبی <code className="font-mono bg-red-100 px-1.5 py-0.5 rounded text-xs" dir="ltr">JQC3F-05VDC-C</code> توان عبور جریان بالای ماینرها را ندارد! کنتاکت‌های <code className="font-mono bg-red-100 px-1.5 py-0.5 rounded text-xs" dir="ltr">COM</code> و <code className="font-mono bg-red-100 px-1.5 py-0.5 rounded text-xs" dir="ltr">NO</code> این رله فقط باید <strong>بویین (A1/A2) کنتاکتور صنعتی</strong> ({spec.phaseLabel}) را قطع و وصل کنند.
              </li>
            </ul>
          </div>
        </section>

        {/* Pin-to-Pin Reference Table */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-slate-700" />
              <h2 className="text-base font-bold text-slate-900">
                جدول دقیق اتصالات پین به پین ({spec.phaseLabel})
              </h2>
            </div>
            <span className="text-xs text-slate-500">تطبیق‌داده‌شده با چاپ روی برد ESP32 CP2102 شما</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 text-xs">
                  <th className="py-3 px-4 font-semibold">پین روی ESP32</th>
                  <th className="py-3 px-4 font-semibold">قطعه / ماژول</th>
                  <th className="py-3 px-4 font-semibold">پین ماژول</th>
                  <th className="py-3 px-4 font-semibold">نحوه استفاده از مقاومت 4.7kΩ</th>
                  <th className="py-3 px-4 font-semibold">توضیح مهندسی و ایمنی</th>
                  <th className="py-3 px-4 font-semibold">وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {spec.pins.map((pin) => (
                  <tr
                    key={pin.id}
                    className={`transition-colors ${pin.active ? 'hover:bg-slate-50' : 'bg-slate-50/50 opacity-50'}`}
                  >
                    <td className="py-3 px-4 font-mono font-bold text-slate-900 whitespace-nowrap" dir="ltr">
                      {pin.espLabel}{' '}
                      <span className="text-xs font-normal text-slate-500">
                        (GPIO{pin.gpio}
                        {pin.adcChannel ? ` · ${pin.adcChannel}` : ''})
                      </span>
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">{pin.component}</td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700" dir="ltr">
                      {pin.componentPin}
                    </td>
                    <td className="py-3 px-4 text-xs text-amber-900 font-medium">{pin.resistorNote}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">{pin.safetyNote}</td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {pin.active ? (
                        <span className="text-xs font-semibold text-emerald-700">فعال در این حالت</span>
                      ) : (
                        <span className="text-xs text-slate-400">غیرفعال</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Engineering Rationale + Capacitor & Divider Details */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
              <Cpu className="w-4 h-4 text-sky-700" />
              <h2>چرا تغذیه 5V + دو مقاومت 4.7kΩ برای ZMPT101B بهترین انتخاب است؟</h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 leading-7">
              ماژول <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">AC_Voltage_LM358_V3</code> شما از آی‌سی اپ‌امپ{' '}
              <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">LM358</code> استفاده می‌کند. اگر با <strong>5V (پین V5)</strong> تغذیه شود، موج سینوسی تمیز با نقطه وسط 2.5V تولید می‌کند. قرار دادن <strong>۲ عدد مقاومت 4.7kΩ</strong> به عنوان مقسم ۱:۲ روی خروجی <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">OUT</code>، ولتاژ وسط را به 1.25V و حداکثر پیک ممکن را به ~2.0V کاهش می‌دهد که هم دقیقاً در خطی‌ترین محدوده ADC1 برد ESP32 است و هم ۱۰۰٪ از سوختن پین 3.3V جلوگیری می‌کند — بدون نیاز به خرید هیچ مقاومت دیگری!
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <h2>نحوه نصب خازن 1000µF و انتخاب کنتاکتور ({spec.phaseLabel})</h2>
            </div>
            <ul className="text-xs sm:text-sm text-slate-600 leading-7 space-y-1.5 list-disc pr-4">
              <li>
                <strong>خازن 1000µF:</strong> پایه بلندتر (سمت بدون خط) را به <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">V5</code> و پایه سمت نوار سفید/نقره‌ای (<code className="font-mono bg-slate-100 px-1 rounded">-</code>) را به <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">GND</code> بزنید تا افت ولتاژ لحظه‌ای هنگام تحریک رله و ارسال Wi-Fi باعث ریست شدن ESP32 نشود.
              </li>
              <li>
                <strong>مشخصات کنتاکتور:</strong> {spec.contactorSpec}
              </li>
            </ul>
          </div>
        </section>

        {/* Reference Photos Mapped to User Modules */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="text-base font-bold text-slate-900 mb-4">
            تطبیق نقشه با ماژول‌های واقعی شما (تصاویر ارسالی)
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {hardwarePhotos.map((photo) => (
              <figure key={photo.src} className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
                  <img src={photo.src} alt={photo.title} className="w-full h-full object-cover" loading="lazy" />
                </div>
                <figcaption className="p-3">
                  <div className="text-xs font-bold text-slate-900">{photo.title}</div>
                  <p className="text-[11px] text-slate-600 mt-1 leading-5">{photo.caption}</p>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
