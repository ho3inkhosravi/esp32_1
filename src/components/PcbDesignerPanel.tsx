import React, { useMemo, useState } from 'react';
import { PhaseMode, VoltageSenseMode } from '../utils/wiringModel';
import {
  collectLayerTeardrops,
  EspWidthMode,
  generatePcbDesign,
  getPcbSheetPhysicalSizeMm,
  type PcbCopperPour,
  PcbLayerMode,
  renderTonerTransferPngDataUrl,
} from '../utils/pcbGenerator';
import {
  generatePcbA4PdfBytes,
  getMaxBoardCopiesPerA4,
  PcbPdfSheetPreset,
} from '../utils/pcbPdfGenerator';
import {
  buildFiberInverseSvgPathData,
  type DxfLaserLayerScope,
  DxfStencilMode,
  generatePcbFiberInverseSvg,
  generatePcbLaserDxf,
} from '../utils/pcbDxfGenerator';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileCode2,
  FileText,
  Layers,
  Printer,
  Ruler,
  ShieldCheck,
  Sparkles,
  Wrench,
  Zap,
} from 'lucide-react';

interface PcbDesignerPanelProps {
  phaseMode: PhaseMode;
  onChangePhaseMode: (mode: PhaseMode) => void;
  voltageSenseMode: VoltageSenseMode;
  onChangeVoltageSenseMode: (mode: VoltageSenseMode) => void;
}

type PreviewViewMode =
  | 'assembly'
  | 'bottom_copper'
  | 'top_copper'
  | 'fiber_laser'
  | 'toner_bw'
  | 'drill_guide';

function pourToSvgPath(pour: PcbCopperPour): string {
  const ringToPath = (pts: { x: number; y: number }[]) => {
    if (pts.length < 3) return '';
    return `M ${pts[0].x} ${pts[0].y} ` + pts.slice(1).map((p) => `L ${p.x} ${p.y}`).join(' ') + ' Z';
  };
  return [ringToPath(pour.outerRing), ...pour.holes.map(ringToPath)].filter(Boolean).join(' ');
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, b64] = dataUrl.split(',');
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export const PcbDesignerPanel: React.FC<PcbDesignerPanelProps> = ({
  phaseMode,
  onChangePhaseMode,
  voltageSenseMode,
  onChangeVoltageSenseMode,
}) => {
  const [layerMode, setLayerMode] = useState<PcbLayerMode>('single_layer');
  const [espWidthMode, setEspWidthMode] = useState<EspWidthMode>('25.4');
  const [viewMode, setViewMode] = useState<PreviewViewMode>('assembly');
  const [groundPour, setGroundPour] = useState<boolean>(true);
  const [pourClearanceMm, setPourClearanceMm] = useState<number>(1.15);
  const [pourThermalRelief, setPourThermalRelief] = useState<boolean>(false);
  const [laserMirrorX, setLaserMirrorX] = useState<boolean>(true);
  const [laserLayerScope, setLaserLayerScope] = useState<DxfLaserLayerScope>('ablate_only');
  const [lastExportName, setLastExportName] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const aiWidthPrompt = `I have an ESP-WROOM-32 DevKit 38-Pin board with CP2102 USB chip, Micro-USB port, RST & BOOT buttons, 4 corner mounting holes, and pinout V5..3V3 on one side and CLK..GND on the other (yellow 2.54mm headers). What is the exact center-to-center distance between the two 19-pin header rows (25.4mm / 1.0in vs 27.94mm / 1.1in vs 22.86mm / 0.9in)?`;

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(aiWidthPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2200);
    } catch {
      // ignore
    }
  };

  const pcb = useMemo(
    () =>
      generatePcbDesign({
        layerMode,
        espWidthMode,
        phaseMode,
        voltageSenseMode,
        groundPour,
        pourClearanceMm,
        pourThermalRelief,
      }),
    [layerMode, espWidthMode, phaseMode, voltageSenseMode, groundPour, pourClearanceMm, pourThermalRelief]
  );

  const sheetSize = useMemo(() => getPcbSheetPhysicalSizeMm(pcb), [pcb]);
  const a4BoardCopies = useMemo(() => getMaxBoardCopiesPerA4(pcb), [pcb]);
  const bottomTeardrops = useMemo(() => collectLayerTeardrops(pcb, 'bottom'), [pcb]);
  const topTeardrops = useMemo(() => collectLayerTeardrops(pcb, 'top'), [pcb]);

  const inverseAblationPaths = useMemo(
    () => buildFiberInverseSvgPathData(pcb, { mirrorX: false }),
    [pcb]
  );

  const effectiveViewMode: PreviewViewMode =
    layerMode === 'single_layer' && viewMode === 'top_copper' ? 'assembly' : viewMode;

  const handleDownloadSheet = (
    sheet: 'bottom_transfer' | 'top_transfer' | 'silkscreen_guide' | 'fiber_inverse_ablate'
  ) => {
    const dataUrl = renderTonerTransferPngDataUrl(pcb, sheet, 600, { mirrorX: laserMirrorX });
    if (!dataUrl) return;
    const suffix =
      sheet === 'fiber_inverse_ablate'
        ? `fiber-laser-INVERSE-burn-${laserMirrorX ? 'mirrored' : 'normal'}`
        : sheet;
    const filename = `silentsho-pcb-${pcb.layerMode}-esp${pcb.espWidthMode}-${pcb.phaseMode}-${suffix}-600dpi.png`;
    triggerBlobDownload(dataUrlToBlob(dataUrl), filename);
    setLastExportName(filename);
  };

  const handleDownloadFiberInverseSvg = () => {
    const svgText = generatePcbFiberInverseSvg(pcb, { mirrorX: laserMirrorX });
    const filename = `silentsho-pcb-${pcb.layerMode}-esp${pcb.espWidthMode}-${pcb.phaseMode}-fiber-laser-INVERSE-${laserMirrorX ? 'mirrored' : 'normal'}-1to1mm.svg`;
    triggerBlobDownload(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }), filename);
    setLastExportName(filename);
  };

  const handleDownloadA4Pdf = (preset: PcbPdfSheetPreset) => {
    const pdfBytes = generatePcbA4PdfBytes(pcb, preset);
    const filename = `silentsho-pcb-${pcb.layerMode}-esp${pcb.espWidthMode}-${pcb.phaseMode}-${preset}-A4-1to1.pdf`;
    const copy = new Uint8Array(pdfBytes.byteLength);
    copy.set(pdfBytes);
    triggerBlobDownload(new Blob([copy], { type: 'application/pdf' }), filename);
    setLastExportName(filename);
  };

  const handleDownloadDxf = (mode: DxfStencilMode) => {
    const { dxfText } = generatePcbLaserDxf(
      pcb,
      mode,
      mode === 'fiber_laser_bottom'
        ? { mirrorX: laserMirrorX, laserLayerScope }
        : { mirrorX: false, laserLayerScope: 'copper_only' }
    );
    const suffix =
      mode === 'fiber_laser_bottom'
        ? `fiber-laser-${laserLayerScope === 'ablate_only' ? 'INVERSE-ablate-only' : 'multi-layer'}-${laserMirrorX ? 'mirrored' : 'normal'}`
        : mode === 'stencil_combo'
        ? 'laser-stencil-2panel-cut'
        : 'laser-stencil-single';
    const filename = `silentsho-pcb-${pcb.layerMode}-esp${pcb.espWidthMode}-${pcb.phaseMode}-${suffix}-1to1mm.dxf`;
    triggerBlobDownload(new Blob([dxfText], { type: 'application/dxf' }), filename);
    setLastExportName(filename);
  };

  const showTopCopper =
    layerMode === 'double_layer' &&
    (effectiveViewMode === 'assembly' || effectiveViewMode === 'top_copper');
  const showBottomCopper =
    effectiveViewMode === 'assembly' ||
    effectiveViewMode === 'bottom_copper' ||
    effectiveViewMode === 'fiber_laser' ||
    effectiveViewMode === 'toner_bw';
  const showSilkscreen =
    effectiveViewMode === 'assembly' || effectiveViewMode === 'drill_guide';
  const isFiberLaser = effectiveViewMode === 'fiber_laser';
  const isTonerBw = effectiveViewMode === 'toner_bw';
  const isDrillGuide = effectiveViewMode === 'drill_guide';
  const isLightCanvas = isTonerBw || isDrillGuide;

  return (
    <div className="max-w-7xl mx-auto space-y-5" dir="rtl">
      {/* Control & Architecture Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-extrabold text-slate-900">
                طراحی PCB صنعتی ضدنویز و آماده چاپ لیزر فایبر (۱:۱ mm + GND Plane)
              </h1>
              {pcb.drc.passed ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>DRC تایید شد · ۰ اتصالی · فاصله مس {pcb.drc.minClearanceMm} mm</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-bold text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                  <span>خطای DRC ({pcb.drc.shortCircuits.length + pcb.drc.disconnectedNets.length})</span>
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-slate-600 leading-6">
              نسخه مهندسی مخصوص <strong>لیزر فایبر مستقیم (<span className="font-mono" dir="ltr">LASER_ABLATE</span>)</strong> و باکس ریل‌دار <strong>فدک <span className="font-mono" dir="ltr">FB80005</span> ({pcb.widthMm}×{pcb.heightMm}mm)</strong>: مسیرهای سیم‌کشی فوق‌ضخیم (<strong>۱.۳۵ تا ۱.۸۰mm</strong>)، لاین عایق ضخیم دور همه مسیرها (<strong>{pcb.pourClearanceMm.toFixed(2)}mm</strong>) و سطح‌های خالی متصل به <strong>GND ضدنویز</strong> با ایزولاسیون کامل بخش ۲۲۰V و حریم آنتن Wi-Fi.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="btn-export-dxf-fiber-laser"
              onClick={() => handleDownloadDxf('fiber_laser_bottom')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold text-amber-950 bg-amber-400 hover:bg-amber-300 border border-amber-500 rounded-lg cursor-pointer transition-colors"
            >
              <Zap className="w-4 h-4 shrink-0" />
              <span>
                {laserLayerScope === 'ablate_only'
                  ? 'دانلود DXF معکوس لیزر (فقط حذف مس · آماده هاچ)'
                  : 'دانلود DXF کامل لیزر (حذف مس + مس + برش)'}
              </span>
            </button>
            <button
              type="button"
              data-testid="btn-export-svg-fiber-inverse"
              onClick={handleDownloadFiberInverseSvg}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-bold text-fuchsia-950 bg-fuchsia-100 hover:bg-fuchsia-200 border border-fuchsia-300 rounded-lg cursor-pointer transition-colors"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>SVG معکوس لیزر (۱:۱ mm · فقط حذف مس)</span>
            </button>
            <button
              type="button"
              data-testid="btn-export-png-fiber-inverse"
              onClick={() => handleDownloadSheet('fiber_inverse_ablate')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-bold text-white bg-fuchsia-800 hover:bg-fuchsia-900 rounded-lg cursor-pointer transition-colors"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>PNG ۶۰۰DPI معکوس (فقط حذف مس)</span>
            </button>
            <button
              type="button"
              data-testid="btn-export-dxf-combo"
              onClick={() => handleDownloadDxf('stencil_combo')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold text-white bg-sky-700 hover:bg-sky-800 rounded-lg cursor-pointer transition-colors"
            >
              <FileCode2 className="w-4 h-4 shrink-0" />
              <span>دانلود DXF ۲پنل (مس + راهنمای مونتاژ · ۱:۱ mm)</span>
            </button>
            <button
              type="button"
              data-testid="btn-export-dxf-single"
              onClick={() => handleDownloadDxf('stencil_single')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-bold text-sky-950 bg-sky-100 hover:bg-sky-200 border border-sky-300 rounded-lg cursor-pointer transition-colors"
            >
              <FileCode2 className="w-4 h-4 shrink-0" />
              <span>DXF تک‌برد (مس + سوراخ‌ها)</span>
            </button>
            <button
              type="button"
              data-testid="btn-export-pdf-triple-board"
              onClick={() => handleDownloadA4Pdf('triple_bottom')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer transition-colors"
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span>
                دانلود PDF فقط برد ({a4BoardCopies} عدد روی یک A4 · مقیاس ۱:۱)
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                handleDownloadA4Pdf(
                  layerMode === 'single_layer' ? 'bottom_plus_guide' : 'two_layer_combo'
                )
              }
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-bold text-emerald-950 bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 rounded-lg cursor-pointer transition-colors"
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span>
                {layerMode === 'single_layer'
                  ? 'PDF A4 (مس زیر + راهنمای سوراخ‌کاری)'
                  : 'PDF A4 کامل (۲ طرفه + راهنما)'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleDownloadSheet('bottom_transfer')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer transition-colors"
            >
              <Printer className="w-4 h-4 shrink-0" />
              <span>PNG ۶۰۰DPI لایه زیر</span>
            </button>
            {layerMode === 'double_layer' && (
              <button
                type="button"
                onClick={() => handleDownloadSheet('top_transfer')}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-bold text-amber-950 bg-amber-300 hover:bg-amber-400 rounded-lg cursor-pointer transition-colors"
              >
                <Layers className="w-4 h-4 shrink-0" />
                <span>PNG ۶۰۰DPI لایه رو (آینه)</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => handleDownloadSheet('silkscreen_guide')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg cursor-pointer transition-colors"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>PNG راهنمای سوراخ‌کاری و مونتاژ</span>
            </button>
          </div>
        </div>

        {lastExportName && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              فایل خروجی دقیق ۱:۱ آماده و دانلود شد:{' '}
              <code className="font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-emerald-200" dir="ltr">
                {lastExportName}
              </code>
            </span>
            <span className="font-semibold">
              {lastExportName.includes('INVERSE-ablate-only')
                ? `فایل معکوس خالص لیزر (فقط لایه LASER_ABLATE) دانلود شد! در EZCAD2 یا LightBurn کل فایل را انتخاب (Ctrl+A) و هاچ (Hatch) بزنید — فقط جاهای لازم می‌سوزد و تمام مسیرها و GND دست‌نخورده می‌ماند.`
                : lastExportName.includes('fiber-laser-INVERSE')
                ? `تصویر/وکتور معکوس خالص (مشکی = بخش حذف مس توسط لیزر | سفید = مس سالم باقی‌مانده) آماده حکاکی است.`
                : lastExportName.includes('fiber-laser')
                ? `فایل چندلایه لیزر فایبر آماده است! لایه LASER_ABLATE (بنفش) را هاچ بزنید تا فقط لاین‌های عایق ضخیم و فضای غیرمس بسوزد.`
                : lastExportName.endsWith('.dxf')
                ? `فایل DXF با واحد دقیق میلی‌متر (۱:۱ · ابعاد برد ${pcb.widthMm}×${pcb.heightMm}mm) و کمان‌های دایره‌ای نرم (بدون چندضلعی) آماده ارسال به لیزر است!`
                : lastExportName.includes('triple_bottom')
                ? `${a4BoardCopies} عدد برد دقیق ${pcb.widthMm}×${pcb.heightMm}mm فقط مس زیر در یک برگه A4 آماده است — پرینت روی Actual Size (100%) بگذارید و خط‌کش ۱۰.۰ سانتی بالای صفحه را چک کنید.`
                : `هنگام پرینت PDF حتماً Actual Size (100%) را بزنید و خط‌کش افقی ۱۴.۰ سانتی و عمودی ${(pcb.heightMm / 10).toFixed(1)} سانتی را چک کنید!`}
            </span>
          </div>
        )}

        {/* Controls Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 pt-1">
          {/* 1. Single Layer vs Double Layer */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-700" />
              <span>نوع برد مسی (تمرکز روی ۱ رو خانگی)</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setLayerMode('single_layer')}
                aria-pressed={layerMode === 'single_layer'}
                className={`px-2.5 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  layerMode === 'single_layer'
                    ? 'bg-emerald-700 text-white border-emerald-800'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                ۱ رو · پیشنهادی ({pcb.jumpers.length} جامپر)
              </button>
              <button
                type="button"
                onClick={() => setLayerMode('double_layer')}
                aria-pressed={layerMode === 'double_layer'}
                className={`px-2.5 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  layerMode === 'double_layer'
                    ? 'bg-amber-600 text-white border-amber-700'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                ۲ رو (بدون جامپر)
              </button>
            </div>
            <p className="text-[11px] text-emerald-800 leading-5 font-medium">
              نسخه <strong>۱ رو</strong> با مسیرهای ضخیم و حاشیه زیاد برای اسیدکاری سریع و بدون دردسر روی فیبر تک‌لایه بهینه‌سازی شده است.
            </p>
          </div>

          {/* 2. ESP32 Row Width (25.4mm default vs 27.94mm vs 22.86mm) */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-sky-700" />
              <span>عرض پین‌های ESP32 (گام ۲.۵۴mm)</span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={() => setEspWidthMode('25.4')}
                aria-pressed={espWidthMode === '25.4'}
                className={`px-1.5 py-2 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  espWidthMode === '25.4'
                    ? 'bg-emerald-700 text-white border-emerald-800'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                <span className="font-mono block" dir="ltr">25.4mm</span>
                <span className="text-[10px] opacity-90">۱۰ خانه (دقیق)</span>
              </button>
              <button
                type="button"
                onClick={() => setEspWidthMode('27.94')}
                aria-pressed={espWidthMode === '27.94'}
                className={`px-1.5 py-2 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  espWidthMode === '27.94'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                <span className="font-mono block" dir="ltr">27.94mm</span>
                <span className="text-[10px] opacity-90">۱۱ خانه (پهن)</span>
              </button>
              <button
                type="button"
                onClick={() => setEspWidthMode('22.86')}
                aria-pressed={espWidthMode === '22.86'}
                className={`px-1.5 py-2 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  espWidthMode === '22.86'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                <span className="font-mono block" dir="ltr">22.86mm</span>
                <span className="text-[10px] opacity-90">۹ خانه (باریک)</span>
              </button>
            </div>
            <p className="text-[11px] text-emerald-800 leading-5 font-medium">
              <strong>تطبیق‌شده با عکس برد واقعی شما:</strong> فاصله استاندارد <span dir="ltr">25.4mm</span> (۱۰ خانه · ۱.۰ اینچ)، یک گام جمع‌تر از <span dir="ltr">27.94mm</span> قبلی تا پین‌هدر دقیقاً وسط سوراخ بنشیند.
            </p>
          </div>

          {/* 3. Phase Count */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-sky-700" />
              <span>تعداد فاز (تطبیق ماژول‌های ZMPT)</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['3phase', '2phase', '1phase'] as const).map((pm) => (
                <button
                  key={pm}
                  type="button"
                  onClick={() => onChangePhaseMode(pm)}
                  aria-pressed={phaseMode === pm}
                  className={`px-2 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                    phaseMode === pm
                      ? 'bg-sky-700 text-white border-sky-800'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {pm === '3phase' ? '۳ فاز' : pm === '2phase' ? '۲ فاز' : 'تک‌فاز'}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500 leading-5">
              برق‌دهی برد فقط با کابل <strong>Micro-USB</strong> انجام می‌شود و کانکتور اضافه <span dir="ltr">5V IN</span> به‌طور کامل حذف شده است.
            </p>
          </div>

          {/* 4. Divider Mode */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-sky-700" />
              <span>مدار تغذیه سنسور ولتاژ</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChangeVoltageSenseMode('5v_divider')}
                aria-pressed={voltageSenseMode === '5v_divider'}
                className={`px-2 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  voltageSenseMode === '5v_divider'
                    ? 'bg-emerald-700 text-white border-emerald-800'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                5V + تقسیم 4.7k
              </button>
              <button
                type="button"
                onClick={() => onChangeVoltageSenseMode('3v3_direct')}
                aria-pressed={voltageSenseMode === '3v3_direct'}
                className={`px-2 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  voltageSenseMode === '3v3_direct'
                    ? 'bg-amber-600 text-white border-amber-700'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                3.3V مستقیم
              </button>
            </div>
            <p className="text-[11px] text-emerald-800 leading-5 font-medium">
              <strong>انتخاب پیشنهادی: 5V + تقسیم 4.7k</strong> (موج دقیق‌تر LM358 و محافظت از پین ADC).
            </p>
          </div>
        </div>

        {/* Fiber Laser & Anti-Noise GND Copper Pour Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-amber-50/70 border border-amber-300 rounded-lg p-3">
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-amber-950 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-700" />
              <span>اتصال سطح خالی به زمین (GND Pour ضدنویز)</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="btn-pour-on"
                onClick={() => setGroundPour(true)}
                aria-pressed={groundPour}
                className={`px-2.5 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  groundPour
                    ? 'bg-emerald-700 text-white border-emerald-800'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                فعال ({pcb.pourFillPercent}% مس GND)
              </button>
              <button
                type="button"
                data-testid="btn-pour-off"
                onClick={() => setGroundPour(false)}
                aria-pressed={!groundPour}
                className={`px-2.5 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                  !groundPour
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                خاموش (مس خالی)
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                data-testid="btn-pour-solid"
                onClick={() => setPourThermalRelief(false)}
                disabled={!groundPour}
                aria-pressed={!pourThermalRelief}
                className={`px-2 py-1.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  !pourThermalRelief
                    ? 'bg-amber-800 text-white border-amber-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                اتصال کامل پدهای GND
              </button>
              <button
                type="button"
                data-testid="btn-pour-thermal"
                onClick={() => setPourThermalRelief(true)}
                disabled={!groundPour}
                aria-pressed={pourThermalRelief}
                className={`px-2 py-1.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  pourThermalRelief
                    ? 'bg-amber-800 text-white border-amber-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                پل حرارتی ۴پره
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-amber-950 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-700" />
              <span>ضخامت لاین جداسازی مس از GND (Moat ضداتصالی)</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[0.95, 1.15, 1.35].map((gap) => (
                <button
                  key={gap}
                  type="button"
                  data-testid={`btn-pour-gap-${gap}`}
                  onClick={() => setPourClearanceMm(gap)}
                  disabled={!groundPour}
                  aria-pressed={pourClearanceMm === gap}
                  className={`px-2 py-2 rounded-md text-xs font-bold border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    pourClearanceMm === gap
                      ? 'bg-amber-700 text-white border-amber-800'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  <span className="font-mono" dir="ltr">{gap.toFixed(2)}mm</span>
                  {gap === 1.15 && <span className="block text-[9px] opacity-90">ضخیم پیشنهادی</span>}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-amber-950 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-700" />
              <span>حالت معکوس (فقط حذف مس) و جهت لیزر</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="btn-laser-scope-ablate"
                onClick={() => setLaserLayerScope('ablate_only')}
                aria-pressed={laserLayerScope === 'ablate_only'}
                className={`px-2 py-1.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  laserLayerScope === 'ablate_only'
                    ? 'bg-fuchsia-800 text-white border-fuchsia-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                معکوس: فقط حذف مس (آماده هاچ)
              </button>
              <button
                type="button"
                data-testid="btn-laser-scope-both"
                onClick={() => setLaserLayerScope('both')}
                aria-pressed={laserLayerScope === 'both'}
                className={`px-2 py-1.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  laserLayerScope === 'both'
                    ? 'bg-slate-900 text-amber-300 border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                چندلایه (حذف مس + مس + برش)
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                data-testid="btn-laser-mirror-on"
                onClick={() => setLaserMirrorX(true)}
                aria-pressed={laserMirrorX}
                className={`px-2 py-1.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  laserMirrorX
                    ? 'bg-slate-900 text-amber-300 border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                آینه‌شده (مس رو به بالا)
              </button>
              <button
                type="button"
                data-testid="btn-laser-mirror-off"
                onClick={() => setLaserMirrorX(false)}
                aria-pressed={!laserMirrorX}
                className={`px-2 py-1.5 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  !laserMirrorX
                    ? 'bg-slate-900 text-amber-300 border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                بدون آینه (دید از بالا)
              </button>
            </div>
          </div>
        </div>

        {/* Physical Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          <div className="border border-slate-200 rounded-lg px-3.5 py-2.5 bg-white">
            <div className="text-[11px] text-slate-500">ابعاد دقیق برش فیبر (باکس FB80005)</div>
            <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5 tabular-nums" dir="ltr">
              {pcb.widthMm} × {pcb.heightMm} mm
            </div>
          </div>
          <div className="border border-slate-200 rounded-lg px-3.5 py-2.5 bg-white">
            <div className="text-[11px] text-slate-500">مساحت کل (بدون بیرون‌زدگی)</div>
            <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5 tabular-nums" dir="ltr">
              {pcb.areaCm2} cm²
            </div>
          </div>
          <div className="border border-slate-200 rounded-lg px-3.5 py-2.5 bg-white">
            <div className="text-[11px] text-slate-500">سپر GND ضدنویز / اتصال پدها</div>
            <div
              data-testid="pcb-pour-fill-stat"
              className="font-extrabold text-sm text-slate-900 mt-0.5 tabular-nums"
            >
              {pcb.pourEnabled
                ? `${pcb.pourFillPercent}% متصل به GND (${pcb.pourThermalRelief ? '۴پره حرارتی' : 'اتصال کامل'})`
                : 'خاموش (بدون GND Pour)'}
            </div>
          </div>
          <div className="border border-slate-200 rounded-lg px-3.5 py-2.5 bg-white">
            <div className="text-[11px] text-slate-500">مسیرهای ضخیم / لاین جداسازی / عایق</div>
            <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5 tabular-nums" dir="ltr">
              1.35–1.80mm · {pcb.pourClearanceMm.toFixed(2)}mm · HV&gt;=4.5mm
            </div>
          </div>
        </div>
      </section>

      {/* Interactive PCB Canvas Card */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'assembly', label: 'نمای کامل مونتاژ و مس (از بالا)' },
                { id: 'fiber_laser', label: 'شبیه‌ساز حکاکی لیزر فایبر' },
                { id: 'bottom_copper', label: 'فقط مس لایه زیر (ضد‌پلیسه)' },
                ...(layerMode === 'double_layer'
                  ? [{ id: 'top_copper', label: 'فقط مس لایه رو (Top)' }]
                  : []),
                { id: 'toner_bw', label: 'پیش‌نمایش چاپ تونر سیاه‌وسفید' },
                { id: 'drill_guide', label: 'نقشه دایره‌های سوراخ‌کاری و مونتاژ' },
              ] as { id: PreviewViewMode; label: string }[]
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                data-testid={`btn-view-${btn.id}`}
                onClick={() => setViewMode(btn.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                  effectiveViewMode === btn.id
                    ? 'bg-slate-900 text-amber-300'
                    : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-100'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold">
            {isFiberLaser && laserLayerScope === 'ablate_only' ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-fuchsia-800">
                  <span className="w-3 h-3 rounded-sm bg-fuchsia-600 border border-fuchsia-400 inline-block" />
                  <span>بخش‌هایی که لیزر می‌خورد (مس حذف می‌شود)</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-amber-800">
                  <span className="w-3 h-3 rounded-sm bg-amber-200 border border-amber-500 inline-block" />
                  <span>مس سالم باقی‌مانده (بدون برخورد لیزر)</span>
                </span>
              </>
            ) : (
              <>
                {pcb.pourEnabled && (
                  <span className="inline-flex items-center gap-1.5 text-sky-800">
                    <span
                      className={`w-3 h-3 rounded-sm inline-block ${
                        isFiberLaser ? 'bg-amber-500 border border-amber-300' : 'bg-sky-500'
                      }`}
                    />
                    <span>{isFiberLaser ? 'مس باقی‌مانده (GND + مسیر)' : 'صفحه GND ضدنویز'}</span>
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5 text-emerald-700">
                  <span
                    className={`w-3 h-3 rounded-sm inline-block ${
                      isFiberLaser ? 'bg-stone-800 border border-stone-500' : 'bg-emerald-500'
                    }`}
                  />
                  <span>{isFiberLaser ? 'فضای سوخته‌شده توسط لیزر (عایق)' : 'مس لایه زیر (Bottom)'}</span>
                </span>
              </>
            )}
            {layerMode === 'double_layer' && (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <span className="w-3 h-3 rounded-sm bg-amber-500 inline-block" />
                <span>مس لایه رو (Top)</span>
              </span>
            )}
            {pcb.jumpers.length > 0 && !isFiberLaser && (
              <span className="inline-flex items-center gap-1.5 text-rose-700">
                <span className="w-3 h-0.5 bg-rose-600 inline-block" />
                <span>جامپر سیمی رو</span>
              </span>
            )}
          </div>
        </div>

        {/* SVG Viewer */}
        <div className="p-3 sm:p-4 bg-slate-100 overflow-x-auto" dir="ltr">
          <svg
            data-testid="pcb-svg"
            viewBox={`-15 -14 ${pcb.widthMm + 22} ${pcb.heightMm + 25}`}
            className="w-full max-w-[960px] mx-auto h-auto block rounded-lg shadow-sm"
            style={{ backgroundColor: isLightCanvas ? '#ffffff' : '#0b1510' }}
          >
            {/* Top HORIZONTAL Calibration Ruler in mm */}
            <g data-testid="pcb-ruler-horizontal">
              <line x1={0} y1={-4.2} x2={pcb.widthMm} y2={-4.2} stroke={isLightCanvas ? '#334155' : '#94a3b8'} strokeWidth={0.28} />
              {[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, pcb.widthMm].map((tickMm) => (
                <g key={`h-tick-${tickMm}`}>
                  <line
                    x1={tickMm}
                    y1={-5.6}
                    x2={tickMm}
                    y2={-2.8}
                    stroke={isLightCanvas ? '#334155' : '#94a3b8'}
                    strokeWidth={0.28}
                  />
                  {(tickMm % 20 === 0 || tickMm === pcb.widthMm) && (
                    <text
                      x={tickMm}
                      y={-6.4}
                      textAnchor="middle"
                      fontSize={1.85}
                      fontFamily="JetBrains Mono, monospace"
                      fill={isLightCanvas ? '#334155' : '#94a3b8'}
                    >
                      {tickMm}
                    </text>
                  )}
                </g>
              ))}
              <text
                x={pcb.widthMm / 2}
                y={-9.5}
                textAnchor="middle"
                fontSize={2.4}
                fontWeight="bold"
                fontFamily="JetBrains Mono, monospace"
                fill={isLightCanvas ? '#0f172a' : '#e2e8f0'}
              >
                FB80005 FIT: {pcb.widthMm.toFixed(1)} × {pcb.heightMm.toFixed(1)} mm ({pcb.layerMode === 'double_layer' ? '2-LAYER' : '1-LAYER DIY'}) · ESP32 {pcb.espWidthMode}mm
              </text>
            </g>

            {/* Left VERTICAL Calibration Ruler in mm */}
            <g data-testid="pcb-ruler-vertical">
              <line x1={-4.2} y1={0} x2={-4.2} y2={pcb.heightMm} stroke={isLightCanvas ? '#334155' : '#94a3b8'} strokeWidth={0.28} />
              {[0, 10, 20, 30, 40, 50, 60, 70, pcb.heightMm].map((tickMm) => (
                <g key={`v-tick-${tickMm}`}>
                  <line
                    x1={-5.6}
                    y1={tickMm}
                    x2={-2.8}
                    y2={tickMm}
                    stroke={isLightCanvas ? '#334155' : '#94a3b8'}
                    strokeWidth={0.28}
                  />
                  {(tickMm % 20 === 0 || tickMm === pcb.heightMm) && (
                    <text
                      x={-6.4}
                      y={tickMm + 0.6}
                      textAnchor="end"
                      fontSize={1.85}
                      fontFamily="JetBrains Mono, monospace"
                      fill={isLightCanvas ? '#334155' : '#94a3b8'}
                    >
                      {tickMm}
                    </text>
                  )}
                </g>
              ))}
              <text
                x={-11.2}
                y={pcb.heightMm / 2}
                textAnchor="middle"
                fontSize={2.2}
                fontWeight="bold"
                fontFamily="JetBrains Mono, monospace"
                fill={isLightCanvas ? '#0f172a' : '#e2e8f0'}
                transform={`rotate(-90 -11.2 ${pcb.heightMm / 2})`}
              >
                VERTICAL: {pcb.heightMm.toFixed(1)} mm
              </text>
            </g>

            {/* PCB Substrate Outline */}
            <rect
              x={0}
              y={0}
              width={pcb.widthMm}
              height={pcb.heightMm}
              rx={1.5}
              fill={isLightCanvas ? '#ffffff' : isFiberLaser ? '#1c1917' : '#0f291e'}
              stroke={isLightCanvas ? '#000000' : isFiberLaser ? '#fbbf24' : '#34d399'}
              strokeWidth={0.4}
            />

            <g
              transform={
                isFiberLaser && laserMirrorX ? `translate(${pcb.widthMm}, 0) scale(-1, 1)` : undefined
              }
            >
              {/* Wi-Fi Antenna Keep-Out & HV Isolation Zone Borders */}
              {!isLightCanvas && (
                <>
                  <rect
                    x={pcb.keepoutAntennaRect.x}
                    y={pcb.keepoutAntennaRect.y}
                    width={pcb.keepoutAntennaRect.width}
                    height={pcb.keepoutAntennaRect.height}
                    fill="#0284c7"
                    fillOpacity={isFiberLaser ? 0.08 : 0.14}
                    stroke="#38bdf8"
                    strokeWidth={0.25}
                    strokeDasharray="1.2 0.8"
                  />

                  {/* HV 220VAC Snubber + Contactor Coil Isolation Pocket (Right-Bottom Zone below DS18B20/R_TEMP) */}
                  <path
                    d={`M ${pcb.hvIsolationLineX} ${pcb.heightMm - 1.0} L ${pcb.hvIsolationLineX} ${pcb.hvIsolationLineY} L ${pcb.widthMm - 1.0} ${pcb.hvIsolationLineY}`}
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth={0.35}
                    strokeDasharray="1.8 1.2"
                    opacity={0.9}
                  />
                </>
              )}

              {/* Connected Anti-Noise GND Copper Pour (Bottom Layer) */}
              {showBottomCopper && pcb.pourEnabled && pcb.groundPours.length > 0 && (
                <g data-testid="pcb-gnd-pour-layer">
                  {pcb.groundPours.map((pour) => (
                    <path
                      key={pour.id}
                      data-testid="pcb-gnd-pour-path"
                      d={pourToSvgPath(pour)}
                      fillRule="evenodd"
                      fill={
                        isTonerBw
                          ? '#000000'
                          : isFiberLaser
                          ? '#d97706'
                          : '#0284c7'
                      }
                      fillOpacity={isTonerBw ? 1 : isFiberLaser ? 0.92 : 0.28}
                      stroke={isTonerBw ? 'none' : isFiberLaser ? '#fbbf24' : '#38bdf8'}
                      strokeWidth={isTonerBw ? 0 : 0.22}
                    />
                  ))}
                </g>
              )}

              {/* Inverse Fiber Laser Ablation Highlight Overlay (when ablate_only is selected in Fiber Laser view) */}
              {isFiberLaser && laserLayerScope === 'ablate_only' && (
                <g data-testid="pcb-fiber-inverse-layer">
                  {inverseAblationPaths.map((d, idx) => (
                    <path
                      key={`ablate-vis-${idx}`}
                      d={d}
                      fill="#c026d3"
                      fillOpacity={0.84}
                      fillRule="evenodd"
                      stroke="#f0abfc"
                      strokeWidth={0.14}
                    />
                  ))}
                </g>
              )}

              {/* Keep-Out Zone Labels (rendered over pour with dark stroke halo for crisp legibility) */}
              {!isLightCanvas && (
                <>
                  <text
                    x={pcb.keepoutAntennaRect.x + pcb.keepoutAntennaRect.width / 2}
                    y={pcb.keepoutAntennaRect.y + 5.6}
                    textAnchor="middle"
                    fontSize={1.55}
                    fontFamily="JetBrains Mono, monospace"
                    fill="#7dd3fc"
                    stroke={isFiberLaser ? '#1c1917' : '#0b1510'}
                    strokeWidth={0.85}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                    transform={
                      isFiberLaser && laserMirrorX
                        ? `translate(${2 * (pcb.keepoutAntennaRect.x + pcb.keepoutAntennaRect.width / 2)}, 0) scale(-1, 1)`
                        : undefined
                    }
                  >
                    WIFI ANTENNA KEEPOUT
                  </text>
                  <text
                    x={(pcb.hvIsolationLineX + pcb.widthMm) / 2}
                    y={pcb.hvIsolationLineY - 1.4}
                    textAnchor="middle"
                    fontSize={1.5}
                    fontWeight="bold"
                    fontFamily="JetBrains Mono, monospace"
                    fill="#fda4af"
                    stroke={isFiberLaser ? '#1c1917' : '#0b1510'}
                    strokeWidth={0.85}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                    transform={
                      isFiberLaser && laserMirrorX
                        ? `translate(${pcb.hvIsolationLineX + pcb.widthMm}, 0) scale(-1, 1)`
                        : undefined
                    }
                  >
                    HV 220V (&gt;=4.5mm)
                  </text>
                </>
              )}

              {/* Bottom Copper Traces + Anti-Tear Teardrops */}
              {showBottomCopper && (
                <>
                  {pcb.traces
                    .filter((t) => t.layer === 'bottom')
                    .map((trace) => {
                      const pts = trace.points.map((p) => `${p.x},${p.y}`).join(' ');
                      const color = isTonerBw
                        ? '#000000'
                        : isFiberLaser
                        ? '#fbbf24'
                        : trace.net === '5V'
                        ? '#ef4444'
                        : trace.net === 'GND'
                        ? '#38bdf8'
                        : trace.net === '3V3'
                        ? '#f97316'
                        : trace.net.startsWith('SNUB_')
                        ? '#fb7185'
                        : '#34d399';
                      return (
                        <polyline
                          key={trace.id}
                          points={pts}
                          fill="none"
                          stroke={color}
                          strokeWidth={trace.width}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity={isTonerBw || isFiberLaser ? 1 : 0.9}
                        />
                      );
                    })}
                  {bottomTeardrops.map((td, idx) => (
                    <polygon
                      key={`td-bot-${idx}`}
                      points={td.points.map((p) => `${p.x},${p.y}`).join(' ')}
                      fill={isTonerBw ? '#000000' : isFiberLaser ? '#fbbf24' : '#a7f3d0'}
                      opacity={isTonerBw || isFiberLaser ? 1 : 0.88}
                    />
                  ))}
                </>
              )}

              {/* Top Copper Traces + Teardrops (2-Layer Only) */}
              {showTopCopper && (
                <>
                  {pcb.traces
                    .filter((t) => t.layer === 'top')
                    .map((trace) => {
                      const pts = trace.points.map((p) => `${p.x},${p.y}`).join(' ');
                      return (
                        <polyline
                          key={trace.id}
                          points={pts}
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth={trace.width}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity={0.95}
                        />
                      );
                    })}
                  {topTeardrops.map((td, idx) => (
                    <polygon
                      key={`td-top-${idx}`}
                      points={td.points.map((p) => `${p.x},${p.y}`).join(' ')}
                      fill="#f59e0b"
                      opacity={0.92}
                    />
                  ))}
                </>
              )}

              {/* Elongated Anti-Burr Pads & Drill Circles */}
              {pcb.pads.map((pad) => {
                if (
                  effectiveViewMode === 'top_copper' &&
                  pad.layers !== 'both' &&
                  pad.layers !== 'top'
                ) {
                  return null;
                }
                const w = pad.diameter;
                const h = pad.height ?? pad.diameter;
                const isVia = pad.label === 'VIA';

                if (isDrillGuide) {
                  const outerR = Math.max(0.85, Math.min(w, h) / 2);
                  return (
                    <g key={pad.id}>
                      <circle cx={pad.x} cy={pad.y} r={outerR} fill="#ffffff" stroke="#0f172a" strokeWidth={0.15} />
                      <circle cx={pad.x} cy={pad.y} r={pad.drill / 2} fill="none" stroke="#0f172a" strokeWidth={0.14} />
                      <circle cx={pad.x} cy={pad.y} r={0.1} fill="#0f172a" />
                    </g>
                  );
                }

                const padFill = isTonerBw
                  ? '#000000'
                  : isFiberLaser
                  ? '#fbbf24'
                  : isVia
                  ? '#fbbf24'
                  : pad.net === '5V'
                  ? '#f87171'
                  : pad.net === 'GND'
                  ? '#38bdf8'
                  : pad.net === '3V3'
                  ? '#fb923c'
                  : pad.net.startsWith('SNUB_')
                  ? '#fb7185'
                  : pad.net === 'NC'
                  ? '#64748b'
                  : '#4ade80';

                const cornerR =
                  pad.shape === 'rect' ? 0.22 : Math.min(w, h) / 2;

                return (
                  <g key={pad.id}>
                    {pad.shape === 'circle' || Math.abs(w - h) < 0.05 ? (
                      pad.shape === 'rect' ? (
                        <rect x={pad.x - w / 2} y={pad.y - h / 2} width={w} height={h} rx={0.22} fill={padFill} />
                      ) : (
                        <circle cx={pad.x} cy={pad.y} r={w / 2} fill={padFill} />
                      )
                    ) : (
                      <rect
                        x={pad.x - w / 2}
                        y={pad.y - h / 2}
                        width={w}
                        height={h}
                        rx={cornerR}
                        ry={cornerR}
                        fill={padFill}
                      />
                    )}
                    <circle
                      cx={pad.x}
                      cy={pad.y}
                      r={isTonerBw ? Math.min(pad.drill, 0.58) / 2 : pad.drill / 2}
                      fill={isTonerBw ? '#ffffff' : isFiberLaser ? '#1c1917' : '#090d0b'}
                    />
                  </g>
                );
              })}

            {/* Overhanging Module Bodies (Assembly View Only — Shows Outward ZMPT & Relay Bodies!) */}
            {showSilkscreen &&
              pcb.components.map((comp) => {
                if (!comp.active || !comp.overhang) return null;
                const oh = comp.overhang;
                return (
                  <g key={`${comp.id}-overhang`} opacity={0.85}>
                    <rect
                      x={oh.x}
                      y={oh.y}
                      width={oh.width}
                      height={oh.height}
                      rx={1.0}
                      fill="#1e293b"
                      fillOpacity={0.35}
                      stroke="#94a3b8"
                      strokeWidth={0.3}
                      strokeDasharray="1.4 0.9"
                    />
                    <text
                      x={oh.x + oh.width / 2 + (oh.width > oh.height ? 2.5 : 0)}
                      y={oh.y + oh.height / 2 + (oh.height > oh.width ? 4.0 : 0.7)}
                      textAnchor="middle"
                      fontSize={1.9}
                      fontWeight="bold"
                      fontFamily="JetBrains Mono, monospace"
                      fill="#cbd5e1"
                    >
                      {oh.width > oh.height ? oh.label : 'RELAY'}
                    </text>
                    {oh.height > oh.width && (
                      <text
                        x={oh.x + oh.width / 2}
                        y={oh.y + oh.height / 2 + 7.5}
                        textAnchor="middle"
                        fontSize={1.5}
                        fontFamily="JetBrains Mono, monospace"
                        fill="#94a3b8"
                      >
                        NO/COM/NC
                      </text>
                    )}
                  </g>
                );
              })}

            {/* Component Silkscreen Outlines & Non-Overlapping Labels (ON TOP) */}
            {showSilkscreen &&
              pcb.components.map((comp) => {
                if (!comp.active) {
                  return (
                    <g key={comp.id} opacity={0.22}>
                      <rect
                        x={comp.x}
                        y={comp.y}
                        width={comp.width}
                        height={comp.height}
                        fill="none"
                        stroke="#94a3b8"
                        strokeWidth={0.25}
                        strokeDasharray="1 1"
                      />
                    </g>
                  );
                }
                const isSnubPart = comp.id.includes('snub');
                const borderCol = isDrillGuide
                  ? comp.kind === 'varistor' || isSnubPart
                    ? '#9f1239'
                    : '#1e293b'
                  : comp.kind === 'varistor' || isSnubPart
                  ? '#fb7185'
                  : comp.kind === 'zmpt' || comp.kind === 'relay'
                  ? '#cbd5e1'
                  : comp.kind === 'resistor'
                  ? '#fbbf24'
                  : comp.kind === 'cap'
                  ? '#38bdf8'
                  : '#e2e8f0';

                const isVerticalRes = comp.kind === 'resistor' && comp.height > comp.width;
                const isRightDivRes = isVerticalRes && comp.id.endsWith('-g');
                const isLeftDivRes = isVerticalRes && comp.id.endsWith('-s');

                let labelX = comp.x + comp.width / 2;
                let labelY = comp.y + comp.height - 6.5;
                let anchor: 'middle' | 'start' | 'end' = 'middle';

                if (comp.kind === 'esp32') {
                  labelX = comp.x + comp.width * 0.55;
                  labelY = comp.y + 18.0;
                } else if (comp.kind === 'zmpt') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y + 18.0;
                } else if (comp.id === 'mod-relay') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y + 18.0;
                } else if (comp.id === 'conn-snubber') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y - 1.2;
                  anchor = 'middle';
                } else if (comp.id === 'conn-ds18b20') {
                  labelX = comp.x - 1.2;
                  labelY = comp.y + 3.0;
                  anchor = 'end';
                } else if (comp.id === 'comp-cap100n') {
                  labelX = comp.x - 1.0;
                  labelY = comp.y + 2.5;
                  anchor = 'end';
                } else if (comp.id === 'comp-cap1000') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y + 2.8;
                  anchor = 'middle';
                } else if (comp.id === 'comp-snub-cap') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y - 1.1;
                  anchor = 'middle';
                } else if (comp.kind === 'varistor') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y - 1.1;
                  anchor = 'middle';
                } else if (comp.kind === 'cap') {
                  labelY = comp.y + comp.height + 1.8;
                } else if (comp.id === 'res-temp-4k7') {
                  labelX = comp.x - 1.0;
                  labelY = comp.y + 1.9;
                  anchor = 'end';
                } else if (comp.id === 'res-relay-pd') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y + 4.8;
                  anchor = 'middle';
                } else if (comp.id === 'comp-snub-res') {
                  labelX = comp.x + comp.width / 2;
                  labelY = comp.y - 1.1;
                  anchor = 'middle';
                } else if (isLeftDivRes) {
                  labelX = comp.x - 0.7;
                  labelY = comp.y + 5.6;
                  anchor = 'end';
                } else if (isRightDivRes) {
                  labelX = comp.x + comp.width + 0.7;
                  labelY = comp.y + 5.6;
                  anchor = 'start';
                } else if (comp.kind === 'resistor') {
                  labelY = comp.y - 0.7;
                }

                return (
                  <g key={comp.id}>
                    <rect
                      x={comp.x}
                      y={comp.y}
                      width={comp.width}
                      height={comp.height}
                      rx={
                        comp.kind === 'cap' && comp.id === 'comp-cap1000'
                          ? comp.width / 2
                          : comp.kind === 'varistor'
                          ? 2.0
                          : 0.7
                      }
                      fill={
                        isDrillGuide
                          ? 'none'
                          : isSnubPart || comp.kind === 'varistor'
                          ? '#f43f5e'
                          : comp.kind === 'resistor'
                          ? '#f59e0b'
                          : '#ffffff'
                      }
                      fillOpacity={
                        isDrillGuide
                          ? 0
                          : isSnubPart || comp.kind === 'varistor'
                          ? 0.14
                          : comp.kind === 'resistor'
                          ? 0.12
                          : 0.03
                      }
                      stroke={borderCol}
                      strokeWidth={0.3}
                    />
                    {/* Bottom screw-terminal visual markers for ZMPT & Relay inside FB80005 bottom bay */}
                    {!isDrillGuide && (comp.kind === 'zmpt' || comp.id === 'mod-relay') && (
                      <rect
                        x={comp.x + 2.0}
                        y={comp.y + comp.height - 9.0}
                        width={comp.width - 4.0}
                        height={8.2}
                        rx={0.4}
                        fill={comp.kind === 'zmpt' ? '#10b981' : '#3b82f6'}
                        fillOpacity={0.22}
                        stroke={comp.kind === 'zmpt' ? '#34d399' : '#60a5fa'}
                        strokeWidth={0.25}
                      />
                    )}
                    <text
                      x={labelX}
                      y={labelY}
                      textAnchor={anchor}
                      fontSize={
                        comp.kind === 'resistor' || comp.id === 'comp-cap100n'
                          ? 1.35
                          : comp.kind === 'esp32' || comp.kind === 'zmpt' || comp.id === 'mod-relay' || isSnubPart || comp.kind === 'varistor'
                          ? 1.65
                          : 1.8
                      }
                      fontWeight="bold"
                      fontFamily="JetBrains Mono, monospace"
                      fill={
                        isDrillGuide
                          ? isSnubPart || comp.kind === 'varistor'
                            ? '#9f1239'
                            : '#0f172a'
                          : isSnubPart || comp.kind === 'varistor'
                          ? '#fecdd3'
                          : comp.kind === 'resistor'
                          ? '#fde68a'
                          : '#f8fafc'
                      }
                    >
                      {comp.kind === 'esp32' ? 'ESP32 (USB TOP)' : comp.label}
                    </text>
                    {comp.subLabel &&
                      !isSnubPart &&
                      comp.kind !== 'varistor' && (
                        <text
                          x={
                            comp.kind === 'esp32' || comp.kind === 'zmpt' || comp.id === 'mod-relay'
                              ? labelX
                              : comp.id === 'conn-ds18b20'
                              ? comp.x - 1.2
                              : comp.id === 'comp-cap100n'
                              ? comp.x - 1.0
                              : comp.x + comp.width / 2
                          }
                          y={
                            comp.kind === 'esp32'
                              ? comp.y + 20.6
                              : comp.kind === 'zmpt'
                              ? comp.y + 20.6
                              : comp.id === 'mod-relay'
                              ? comp.y + 20.6
                              : comp.id === 'conn-ds18b20'
                              ? comp.y + 4.8
                              : comp.id === 'comp-cap100n'
                              ? comp.y + 4.0
                              : comp.id === 'comp-cap1000'
                              ? comp.y + 8.0
                              : comp.kind === 'cap'
                              ? comp.y + comp.height + 3.4
                              : comp.y + comp.height - 1.2
                          }
                          textAnchor={
                            comp.id === 'conn-ds18b20' || comp.id === 'comp-cap100n'
                              ? 'end'
                              : 'middle'
                          }
                          fontSize={
                            comp.id === 'comp-cap1000'
                              ? 0.85
                              : comp.id === 'conn-ds18b20' || comp.id === 'comp-cap100n'
                              ? 1.0
                              : 1.3
                          }
                          fontFamily="JetBrains Mono, monospace"
                          fill={
                            isDrillGuide
                              ? '#334155'
                              : comp.isEdgeConnector
                              ? '#fda4af'
                              : '#94a3b8'
                          }
                        >
                          {comp.kind === 'esp32'
                            ? comp.subLabel
                            : comp.id === 'comp-cap1000'
                            ? '- LEFT / + RIGHT'
                            : comp.subLabel}
                        </text>
                      )}
                  </g>
                );
              })}

            {/* Jumper Wires (Single Layer Only) */}
            {showSilkscreen &&
              pcb.jumpers.map((j) => {
                const isVerticalJmp = Math.abs(j.x1 - j.x2) < 1.0;
                const midX = (j.x1 + j.x2) / 2;
                const midY = (j.y1 + j.y2) / 2;
                let lblX = midX;
                let lblY = midY - 1.2;
                let lblAnchor: 'start' | 'middle' | 'end' = 'middle';
                if (j.id === 'J3V3') {
                  lblX = midX + 2.0;
                  lblY = midY + 2.6;
                  lblAnchor = 'start';
                } else if (j.id === 'J_3V3_Z') {
                  lblX = midX - 2.0;
                  lblY = midY - 1.6;
                  lblAnchor = 'end';
                } else if (isVerticalJmp) {
                  lblX = j.x1 + 1.4;
                  lblY = midY + 0.6;
                  lblAnchor = 'start';
                }
                return (
                  <g key={j.id}>
                    <line
                      x1={j.x1}
                      y1={j.y1}
                      x2={j.x2}
                      y2={j.y2}
                      stroke={isDrillGuide ? '#dc2626' : '#fb7185'}
                      strokeWidth={0.6}
                      strokeDasharray="1.4 0.9"
                    />
                    <circle cx={j.x1} cy={j.y1} r={0.65} fill={isDrillGuide ? '#dc2626' : '#fb7185'} />
                    <circle cx={j.x2} cy={j.y2} r={0.65} fill={isDrillGuide ? '#dc2626' : '#fb7185'} />
                    <text
                      x={lblX}
                      y={lblY}
                      textAnchor={lblAnchor}
                      fontSize={1.55}
                      fontWeight="bold"
                      fontFamily="JetBrains Mono, monospace"
                      fill={isDrillGuide ? '#b91c1c' : '#fda4af'}
                    >
                      {j.id}
                    </text>
                  </g>
                );
              })}

            {/* 2 Diagonal Corner M3 Mounting Holes */}
            {pcb.alignmentMarks.map((m) => (
              <g key={m.id} data-testid={`pcb-corner-hole-${m.id}`}>
                <circle
                  cx={m.x}
                  cy={m.y}
                  r={Math.max(2.3, m.drill / 2 + 0.7)}
                  fill={
                    isTonerBw
                      ? '#000000'
                      : isFiberLaser
                      ? '#1c1917'
                      : isDrillGuide
                      ? '#ffffff'
                      : '#e2e8f0'
                  }
                  stroke={isDrillGuide ? '#0f172a' : isFiberLaser ? '#fbbf24' : 'none'}
                  strokeWidth={isDrillGuide ? 0.25 : isFiberLaser ? 0.2 : 0}
                />
                <circle
                  cx={m.x}
                  cy={m.y}
                  r={m.drill / 2}
                  fill={isTonerBw ? '#ffffff' : isDrillGuide ? '#0f172a' : '#090d0b'}
                />
              </g>
            ))}
            </g>

            {/* Compact Edge Callout */}
            {!isLightCanvas && (
              <text
                x={pcb.widthMm / 2}
                y={pcb.heightMm + 6.8}
                textAnchor="middle"
                fontSize={1.85}
                fontWeight="bold"
                fontFamily="JetBrains Mono, monospace"
                fill="#cbd5e1"
              >
                {isFiberLaser
                  ? `FIBER LASER VIEW (${laserMirrorX ? 'MIRRORED COPPER-UP' : 'TOP-DOWN'}) · LAYER: LASER_ABLATE = DARK CARVED ZONES · GOLD = COPPER`
                  : 'TOP BAY: MICRO-USB + DS18B20  |  BOTTOM BAY: 3x ZMPT · RELAY (NO/COM/NC) · 4P COIL/SNUB  |  FB80005 ZERO-OVERHANG'}
              </text>
            )}
          </svg>
        </div>
      </section>

      {/* Engineering Notes + DIY Acid Etching & Soldering Guide */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Column 1: PCB Design Details & Jumpers */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-bold text-slate-900 text-base">
            <Ruler className="w-5 h-5 text-sky-700" />
            <h2>جزئیات فنی و نکات ضدنویز این برد</h2>
          </div>
          <ul className="list-disc pr-5 space-y-2 text-xs sm:text-sm text-slate-700 leading-6">
            {pcb.notes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>

          {pcb.jumpers.length > 0 && (
            <div className="bg-rose-50 border border-rose-200 rounded-lg p-3.5 space-y-2">
              <div className="text-xs font-bold text-rose-950">
                لیست سیم جامپرهای روی برد ({pcb.jumpers.length} عدد ساده از پایه بریده‌شده مقاومت):
              </div>
              <ul className="space-y-1 text-xs text-rose-900">
                {pcb.jumpers.map((j) => (
                  <li key={j.id} className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{j.label}</span>
                    <span className="font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-rose-200" dir="ltr">
                      {j.net}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Column 2: Fiber Laser (EZCAD2 / LightBurn) + DIY Acid Etching Tutorial */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-bold text-slate-900 text-base">
            <Zap className="w-5 h-5 text-amber-600" />
            <h2>مراحل دقیق حکاکی با لیزر فایبر (EZCAD2 / LightBurn) و برش</h2>
          </div>
          <ol className="list-decimal pr-5 space-y-2 text-xs sm:text-sm text-slate-700 leading-6">
            <li>
              <strong>واردکردن فایل لیزر فایبر (<span className="font-mono" dir="ltr">DXF 1:1 mm</span>):</strong> فایل <span className="font-mono font-bold" dir="ltr">fiber-laser-gnd-pour...dxf</span> را در <span dir="ltr">EZCAD2</span> یا <span dir="ltr">LightBurn</span> باز کنید. ابتدا طول لایه <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">SCALE_REF_100MM</code> (آبی) را چک کنید که دقیقاً <strong>۱۰۰.۰۰mm</strong> باشد.
            </li>
            <li>
              <strong>تنظیم هاچ روی لایه <code className="font-mono bg-fuchsia-100 text-fuchsia-950 px-1 rounded" dir="ltr">LASER_ABLATE</code> (بنفش):</strong> فقط به لایه بنفش هاچ دوطرفه (<span dir="ltr">Cross-Hatch 0.03–0.05mm</span>) بدهید. لیزر تمام لاین‌های جداسازی <strong>{pcb.pourClearanceMm.toFixed(2)}mm</strong>، فضای ۲۲۰V اسنابر و حریم آنتن Wi-Fi را می‌سوزاند و <strong>مس مسیرهای ضخیم (۱.۳۵–۱.۸۰mm) + سپر GND یکپارچه</strong> دست‌نخورده و سالم باقی می‌مانند!
            </li>
            <li>
              <strong>سوراخ‌کاری و برش دور (<span className="font-mono" dir="ltr">CUT_DRILL_HOLES</span> + <span className="font-mono" dir="ltr">CUT_BORDER</span>):</strong> برای علامت‌زنی محل مته روی مرکز پدها، لایه سبز را با توان ملایم روی مس خال بزنید؛ سپس با مته <strong>۰.۹ یا ۱.۰mm</strong> (اسنابر ۱.۲mm) و ۲ سوراخ قطری <strong>M3 (۳.۲mm)</strong> را سوراخ کنید. از اسپری تمیزکننده پس از حکاکی و شست‌وشو با استون استفاده کنید.
            </li>
            <li>
              <strong>چاپ اسید خانگی (PDF A4 1:1):</strong> اگر با چاپگر لیزری و اتو می‌زنید، فایل PDF را با <strong>Actual Size (100%)</strong> چاپ کنید و خط‌کش ۱۴.۰ سانتی را بررسی کنید؛ تمام مسیرهای ضخیم و پدهای اشکی + صفحه GND با {pcb.pourThermalRelief ? '۴ پل حرارتی' : 'اتصال کامل یکپارچه'} آماده اسیدکاری سریع هستند.
            </li>
            {layerMode === 'double_layer' && (
              <li className="text-amber-950 bg-amber-50 border border-amber-200 rounded p-2">
                <strong>نکته برد ۲ رو:</strong> اول ۲ سوراخ قطری گوشه (بالا-راست و پایین-چپ) را سوراخ کنید، سوزن‌ها را داخل سوراخ‌های کاغذ لایه دوم بیندازید و در پایان ویاهای زرد را با تکه‌سیم لحیم کنید.
              </li>
            )}
          </ol>
        </div>
      </section>

      {/* Dedicated Single-Layer DIY Tip Card OR 2-Layer Alignment Guide + Micro-USB Clarification */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {layerMode === 'single_layer' ? (
          <div className="lg:col-span-2 bg-emerald-50/70 border-2 border-emerald-300 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-emerald-950 flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                <span>چرا این نسخه ۱ رو برای برش لیزر شابلون و چاپ خانگی بی‌نقص است؟</span>
              </h2>
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded bg-emerald-200 text-emerald-950">
                ابعاد جمع‌وجور {pcb.widthMm}×{pcb.heightMm}mm · ۲ سوراخ قطری
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-emerald-950 leading-6">
              <div className="bg-white border border-emerald-200 rounded-lg p-3.5 space-y-1">
                <div className="font-bold text-slate-900">۱. فایل DXF برش لیزر ۱:۱ mm با کمان دایره‌ای واقعی</div>
                <p>
                  تمامی سوراخ‌ها <span className="font-mono font-bold" dir="ltr">CIRCLE</span> و تمام مسیرها و پیچ‌های مس دارای کمان گرد (<span className="font-mono font-bold" dir="ltr">Arc Bulge</span>) هستند تا دستگاه لیزر بدون توقف روی چندضلعی، نرم و تمیز برش بزند.
                </p>
              </div>
              <div className="bg-white border border-emerald-200 rounded-lg p-3.5 space-y-1">
                <div className="font-bold text-slate-900">۲. سایز جمع‌وجور ({pcb.widthMm}×{pcb.heightMm}mm) + ۲ سوراخ پیچ ۳ میل (M3)</div>
                <p>
                  طول و عرض برد جمع‌وجور طراحی شده (بخش اسنابر هم جمع‌تر شده و سنسور DS18B20 و مقاومتش بالای اسنابر رفته‌اند تا خطوط زیرشان کاملاً باز باشند) و به‌جای ۴ سوراخ، فقط <strong>۲ سوراخ قطری</strong> (بالا-راست و پایین-چپ) مخصوص پیچ <strong>۳ میل (<span dir="ltr">Ø3.2mm</span>)</strong> قرار داده شده است.
                </p>
              </div>
              <div className="bg-white border border-emerald-200 rounded-lg p-3.5 space-y-1">
                <div className="font-bold text-slate-900">۳. پدهای کشیده ضد‌پلیسه + تقویتی اشکی (Teardrop)</div>
                <p>
                  ردیف‌های ESP32 دقیقاً روی <span className="font-mono font-bold" dir="ltr">25.4mm</span> تنظیم شده و پدهای بیضی کشیده + گوشواره مس تقویتی مانع کنده‌شدن مس هنگام مته‌کاری دستی می‌شوند.
                </p>
              </div>
              <div className="bg-white border border-emerald-200 rounded-lg p-3.5 space-y-1">
                <div className="font-bold text-slate-900">۴. فایل دوتایی با خط برش (مس زیر + راهنمای سوراخ‌کاری)</div>
                <p>
                  خروجی DXF دوتایی بالا شابلون مس زیر و پایین شابلون سوراخ‌کاری/مونتاژ را در ۱ فایل دقیقاً با یک خط برش افقی (<span className="font-mono" dir="ltr">CUT_SEPARATOR</span>) از هم جدا می‌کند.
                </p>
              </div>
            </div>
          </div>
        ) : (
        <div className="lg:col-span-2 bg-amber-50/70 border-2 border-amber-300 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-extrabold text-amber-950 flex items-center gap-2">
              <Layers className="w-5 h-5 text-amber-700 shrink-0" />
              <span>راهنمای تضمینی تراز ۲ طرفه با ۲ سوراخ قطری</span>
            </h2>
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded bg-amber-200 text-amber-950">
              ۲ سوراخ قطری گوشه‌ها (بالا-راست + پایین-چپ)
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
            <ol className="list-decimal pr-5 space-y-2 text-xs text-amber-950 leading-6">
              <li>
                <strong>تنظیم پرینتر (خیلی مهم!):</strong> هر دو فایل «لایه زیر» و «لایه رو (آینه‌شده)» را <strong>بدون هیچ‌گونه Flip/Mirror در تنظیمات پرینتر</strong> چاپ کنید. آینه‌کردن لایه رو را ما داخل خودِ فایل انجام داده‌ایم! فقط مقیاس را روی <strong dir="ltr">Actual Size (100%)</strong> بگذارید.
              </li>
              <li>
                <strong>اتو زدن سمت اول (لایه زیر):</strong> کاغذ فایل <em>لایه زیر</em> را به‌طوری‌که <strong>سمت چاپ سیاه (تونر) به سمت مس بچسبد</strong> روی یک روی فیبر ۲طرفه قرار دهید و اتو بزنید و کاغذ را با آب ولرم جدا کنید.
              </li>
              <li>
                <strong>سوراخ‌کردن ۲ سوراخ قطری پیچ M3:</strong> قبل از چسباندن کاغذ دوم، ۲ سوراخ قطری گوشه (بالا-راست و پایین-چپ) را با مته ۳.۲mm (یا مته ۱.۵mm راهنما و سپس ۳.۲mm) سوراخ کنید تا از پشت فیبر بیرون بزند و تراز کاغذ دوم را قفل کند.
              </li>
              <li>
                <strong>قفل‌کردن کاغذ دوم (لایه رو) با پین:</strong> فیبر را برگردانید به روی مسِ دست‌نخورده و ۲ پین یا مته را از روی ۲ سوراخ قطری رد کنید تا کاملاً تراز شود. سپس لبه‌های بیرون کاغذ را با چسب کاغذی ببندید، پین‌ها را بکشید و اتو بزنید.
              </li>
              <li>
                <strong>لحیم‌کردن ویاها (<span dir="ltr">VIA</span> زردرنگ):</strong> پس از اسیدکاری و سوراخ‌کردن کل برد، داخل سوراخ‌های ویاهای درشت <span dir="ltr">3.4mm</span> یک تکه‌سیم لخت (پایه بریده‌شده مقاومت) رد کنید و دو سر آن را در بالا و پایین برد لحیم کنید تا مسیر تکمیل شود.
              </li>
            </ol>

            {/* Visual Sandwich Diagram for 2-Layer Alignment */}
            <div className="bg-white border border-amber-200 rounded-lg p-3" dir="ltr">
              <svg viewBox="0 0 360 225" className="w-full h-auto block" role="img" aria-label="2-Layer PCB Alignment Diagram">
                <rect x="0" y="0" width="360" height="225" rx="8" fill="#fffbeb" />
                <text x="180" y="18" textAnchor="middle" fontSize="10.5" fontWeight="bold" fill="#78350f" fontFamily="JetBrains Mono, monospace">
                  2-LAYER DIAGONAL PIN ALIGNMENT
                </text>

                {/* Top Paper (Auto-Mirrored) */}
                <rect x="18" y="30" width="324" height="44" rx="4" fill="#ffffff" stroke="#d97706" strokeWidth="1.5" strokeDasharray="4 2" />
                <text x="180" y="47" textAnchor="middle" fontSize="9.5" fontWeight="bold" fill="#b45309" fontFamily="JetBrains Mono, monospace">
                  1. TOP PAPER (AUTO-MIRRORED PNG)
                </text>
                <text x="180" y="62" textAnchor="middle" fontSize="8.5" fill="#92400e" fontFamily="JetBrains Mono, monospace">
                  Toner Face-DOWN onto TOP copper (Pin M_TR &amp; M_BL)
                </text>
                <circle cx="34" cy="52" r="3.2" fill="#dc2626" />
                <circle cx="326" cy="52" r="3.2" fill="#dc2626" />

                {/* Middle FR4 Copper Board */}
                <rect x="18" y="92" width="324" height="36" rx="3" fill="#065f46" stroke="#047857" strokeWidth="1.5" />
                <rect x="18" y="89" width="324" height="3" fill="#f59e0b" />
                <rect x="18" y="128" width="324" height="3" fill="#34d399" />
                <text x="180" y="113" textAnchor="middle" fontSize="10" fontWeight="bold" fill="#ffffff" fontFamily="JetBrains Mono, monospace">
                  DOUBLE-SIDED FR4 BOARD ({pcb.widthMm} x {pcb.heightMm} mm)
                </text>

                {/* Registration Pins passing straight through all 3 layers */}
                <line x1="34" y1="26" x2="34" y2="196" stroke="#dc2626" strokeWidth="1.4" strokeDasharray="3 2" />
                <line x1="326" y1="26" x2="326" y2="196" stroke="#dc2626" strokeWidth="1.4" strokeDasharray="3 2" />
                <text x="180" y="146" textAnchor="middle" fontSize="8.5" fontWeight="bold" fill="#b91c1c" fontFamily="JetBrains Mono, monospace">
                  2 DIAGONAL CORNER ALIGNMENT PINS
                </text>

                {/* Bottom Paper (Normal PNG) */}
                <rect x="18" y="154" width="324" height="44" rx="4" fill="#ffffff" stroke="#059669" strokeWidth="1.5" />
                <text x="180" y="171" textAnchor="middle" fontSize="9.5" fontWeight="bold" fill="#065f46" fontFamily="JetBrains Mono, monospace">
                  2. BOTTOM PAPER (NORMAL PNG, NO MIRROR)
                </text>
                <text x="180" y="186" textAnchor="middle" fontSize="8.5" fill="#047857" fontFamily="JetBrains Mono, monospace">
                  Toner Face-DOWN onto BOTTOM copper (Iron FIRST + Drill 2 Corners)
                </text>
                <circle cx="34" cy="176" r="3.2" fill="#dc2626" />
                <circle cx="326" cy="176" r="3.2" fill="#dc2626" />

                <text x="180" y="214" textAnchor="middle" fontSize="9" fontWeight="bold" fill="#78350f" fontFamily="JetBrains Mono, monospace">
                  RULE: Print 100% Actual Size -&gt; Never check Mirror in Printer!
                </text>
              </svg>
            </div>
          </div>
        </div>
        )}

        {/* Column 3: Micro-USB Power + Contactor/Snubber Technical Verification */}
        <div className="bg-sky-50/70 border-2 border-sky-300 rounded-xl p-5 space-y-3">
          <h2 className="text-base font-extrabold text-sky-950">
            چک تخصصی تغذیه Micro-USB و سیم‌کشی کنتاکتور/اسنابر
          </h2>
          <p className="text-xs text-slate-800 leading-6">
            <strong>۱. تغذیه مستقیم Micro-USB (کانکتور اضافه حذف شد):</strong> پورت Micro-USB از دیود <code className="font-mono bg-white px-1 rounded" dir="ltr">J107</code> به پایه <code className="font-mono bg-white px-1 rounded" dir="ltr">V5</code> برق می‌دهد و خازن <strong>1000µF</strong> جریان لحظه‌ای رله و وای‌فای را تامین می‌کند (حتماً آداپتور ۵V ۱A/۲A سالم و کابل USB کوتاه باکیفیت استفاده کنید).
          </p>
          <ul className="list-disc pr-4 space-y-1.5 text-xs text-slate-700 leading-6">
            <li>
              <strong>۲. اتصال دقیق بوبین کنتاکتور و اسنابر (موازی با بوبین):</strong> فاز اصلی (<span dir="ltr">L</span>) را به ترمینال <code className="font-mono" dir="ltr">COM</code> رله بزنید. سپس از <code className="font-mono" dir="ltr">NO</code> رله (درست کنار آن در ردیف پایین باکس) یک سیم کوتاه به پایه <code className="font-mono" dir="ltr">NO</code> ترمینال ۴پین پایین-راست بکشید و نول (<span dir="ltr">N</span>) را به پایه <code className="font-mono" dir="ltr">N</code> بزنید؛ دو پایه وسط (<code className="font-mono" dir="ltr">A1 / A2</code>) مستقیماً به بوبین کنتاکتور می‌روند و اسنابر روی همین خط موازی است.
            </li>
            <li>
              <strong>۳. انطباق کامل با قطعات واقعی شما:</strong> خازن زرد <strong>X2 104K (100nF 275/310VAC)</strong> سری با مقاومت <strong>100Ω 1W/2W</strong> (گام جمع‌وجور <strong>15.4mm</strong> در سمت راست‌ترین بخش برد) + وریستور آبی <strong>14D431K</strong> (۲۷۵VAC) — با فیوز مینیاتوری ۲A/۶A سر خط تغذیه بوبین کاملاً ایمن است.
            </li>
          </ul>
        </div>
      </section>

      {/* Complete PCB Soldering & Assembly Order + DT832 Test + Optional AI Prompt */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <Wrench className="w-5 h-5 text-emerald-700 shrink-0" />
              <span>راهنمای گام‌به‌گام مونتاژ و لحیم‌کاری از زیر برد (مخصوص باکس FB80005)</span>
            </h2>
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded bg-emerald-100 text-emerald-900">
              ۱۰۰٪ پایه‌ها از زیر لحیم می‌شوند
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-700 leading-6">
            {layerMode === 'single_layer' ? (
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3.5 space-y-1.5">
                <div className="font-bold text-emerald-950">گام ۱ — لحیم {pcb.jumpers.length} جامپر روکش‌دار روی برد</div>
                <p>
                  پیش از گذاشتن ماژول‌ها، {pcb.jumpers.length} سیم جامپر کوتاه طبق نقشه راهنما (از پایه بریده‌شده مقاومت یا سیم روکش‌دار) از روی برد عبور داده و از <strong>زیر برد</strong> لحیم کنید.
                </p>
              </div>
            ) : (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5">
                <div className="font-bold text-slate-900">گام ۱ — اتصال ویاهای ۳.۴mm (فقط در نسخه ۲ رو)</div>
                <p>
                  قبل از گذاشتن هر قطعه، داخل هر سوراخ زرد <code className="font-mono bg-white px-1 rounded" dir="ltr">VIA</code> (که همگی آزاد و بیرون از بدنه قطعات هستند) یک تکه سیم لخت رد کنید، از رو و زیر لحیم کنید و تست بوق بگیرید.
                </p>
              </div>
            )}

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5">
              <div className="font-bold text-slate-900">گام ۲ — لحیم مقاومت‌های 4.7kΩ + مقاومت 100Ω 1W/2W</div>
              <p>
                مقاومت‌های <code className="font-mono" dir="ltr">R1S..R3G</code>، <code className="font-mono" dir="ltr">R_TEMP 4.7k</code>، <code className="font-mono" dir="ltr">R_REL 4.7k</code> و مقاومت اسنابر <code className="font-mono" dir="ltr">R_SNUB (100Ω 1W/2W)</code> را از بالا جا بزنید و ۱۰۰٪ از <strong>زیر برد</strong> لحیم کنید.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5">
              <div className="font-bold text-slate-900">گام ۳ — هدرهای محفظه بالا و پایین باکس FB80005</div>
              <p>
                ۲ ردیف هدر ۱۹ پین <strong>ESP32</strong> (عرض <span className="font-mono font-bold" dir="ltr">{pcb.espWidthMode}mm</span>، با پورت Micro-USB رو به لبه بالا)، هدر ۳پین <strong>DS18B20</strong> در لبه بالا، و ۳ ماژول <strong>ZMPT101B</strong> + ماژول <strong>رله</strong> (ترمینال پیچ‌خور رو به لبه پایین) همگی از <strong>زیر برد</strong> لحیم شوند.
              </p>
            </div>

            <div className="bg-rose-50/70 border border-rose-200 rounded-lg p-3.5 space-y-1.5">
              <div className="font-bold text-rose-950">گام ۴ — مونتاژ اسنابر ۲۲۰V (سمت راست) + جاگذاری در باکس</div>
              <p>
                وریستور <code className="font-mono" dir="ltr">14D431K</code>، خازن <code className="font-mono" dir="ltr">X2 104K</code> و ترمینال ۴پین <code className="font-mono" dir="ltr">COIL/SNUB</code> (ردیف پایین کنار رله) را از <strong>زیر برد</strong> لحیم کنید. پس از قرارگیری در <span dir="ltr">FB80005</span> همه ترمینال‌ها و پورت USB کاملاً در دسترس هستند.
              </p>
            </div>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 text-xs text-emerald-950 leading-6">
            <strong>گام ۵ — خازن 1000µF + تست ۵۰ ثانیه‌ای DT832 قبل از زدن برق ۲۲۰V:</strong>
            {' '}پایه بلندتر <span dir="ltr">1000µF</span> (+) در پد مربع و خط (–) در دایره باشد. با مولتی‌متر بین <span dir="ltr">V5</span> و <span dir="ltr">GND</span> اتصالی نباشد و بین بخش <span dir="ltr">COIL/SNUB</span> و بخش ۵V هیچ ارتباطی نباشد؛ سپس با کابل Micro-USB (بدون ۲۲۰V) روی <span dir="ltr">G34/G35/G32</span> ولتاژ <strong><span dir="ltr">1.15–1.35V</span></strong> ببینید.
          </div>
        </div>

        {/* Column 3: Verified Result + Fadak Box FB80005 Compatibility */}
        <div className="bg-slate-900 text-slate-100 rounded-xl p-5 space-y-3 flex flex-col justify-between">
          <div className="space-y-2.5">
            <div className="text-xs font-bold text-emerald-400">
              تطبیق با باکس ریل‌دار فدک FB80005 ({pcb.widthMm}×{pcb.heightMm}mm):
            </div>
            <p className="text-xs text-slate-300 leading-6">
              کل ماژول‌ها (<span dir="ltr">ESP32 + 3×ZMPT + Relay + Snubber</span>) بدون بیرون‌زدگی روی فیبر <strong className="text-emerald-300" dir="ltr">{pcb.widthMm}×{pcb.heightMm}mm</strong> جای می‌گیرند تا داخل <strong className="text-white" dir="ltr">FB80005 (157×87×58mm)</strong> با دسترسی کامل پیچ‌گوشتی به تمام ترمینال‌ها بنشیند. همه پایه‌ها ۱۰۰٪ از <strong className="text-white">زیر برد</strong> لحیم می‌شوند.
            </p>
            <div className="bg-slate-950/90 border border-slate-800 rounded-lg p-2.5 text-[11px] text-slate-300 space-y-1 leading-5">
              <div className="font-bold text-amber-300">مقایسه مدل‌های مشابه در fadakpcb.ir:</div>
              <div>• <strong className="text-emerald-300" dir="ltr">FB80005 (157×87×58)</strong>: بهترین انتخاب ریل‌دار؛ جاشدن کامل ۳ فاز + اسنابر با دو حفره ترمینال باز بالا/پایین.</div>
              <div>• <strong className="text-rose-300" dir="ltr">FB80004 (106×88×59) / FB8008 (115×90×63)</strong>: برای ۳ فاز کوچک است (فقط تک‌فاز یا بدون ماژول).</div>
              <div>• <strong className="text-rose-300" dir="ltr">FB80007 (145×90×40)</strong>: ارتفاع ۴۰mm برای ESP32 سوکت‌خور و ZMPT خیلی کم‌عمق است.</div>
              <div>• <strong className="text-sky-300" dir="ltr">FB9004 (180×100) / FB40006 (160×150)</strong>: باکس‌های جادار صنعتی غیرریلی برای فضای بیشتر.</div>
            </div>
            <pre className="bg-slate-950 border border-slate-800 rounded-lg p-2 text-[10px] font-mono text-sky-200 whitespace-pre-wrap leading-4" dir="ltr">
              {aiWidthPrompt}
            </pre>
          </div>
          <button
            type="button"
            onClick={handleCopyPrompt}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg cursor-pointer transition-colors"
          >
            {copiedPrompt ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            <span>{copiedPrompt ? 'پرامپت استعلام کپی شد!' : 'کپی پرامپت استعلام عرض ESP32'}</span>
          </button>
        </div>
      </section>
    </div>
  );
};
