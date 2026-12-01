'use client';

import { useState, useRef, useEffect, useCallback } from "react";
import GerberViewer from './gerber-viewer';
import ArrayLayoutCanvas from './array-layout-canvas';
import StencilPreviewCanvas from './stencil-preview-canvas';
import LayerPanel from './layer-panel';
import DesignsPanel from './designs-panel';
import PanelConfigPanel from './panel-config';
import ExportPanel from './export-panel';
import DfmPanel from './dfm-panel';
import RoutingPanel from './routing-panel';
import GcodePanel from './gcode-panel';
import StencilPanel from './stencil-panel';
import AoiPanel from './aoi-panel';
import SharingPanel from './sharing-panel';
import { Layers, LayoutGrid, Download, Cpu, ChevronLeft, ChevronRight, ShieldCheck, Scissors, Terminal, Boxes, Square, Stamp, Share2, ScanEye } from 'lucide-react';
import { useAppStore } from '../lib/store';
import { loadCamJobById } from '../lib/load-cam-job';
import { toast } from '@/hooks/use-toast';
import { C } from './portal-ui';

// The CAM tool UI, split out of portal-main.tsx so the home page and every
// page that only needs the Navbar no longer download the Gerber/CAM stack.
// Only /panelization imports this.

const SIDEBAR_MIN_W = 280;
const SIDEBAR_MAX_W = 600;

function getDefaultSidebarWidth() {
  if (typeof window === 'undefined') return 340;
  const vw = window.innerWidth;
  if (vw < 640) return vw * 0.85;      // Mobile: 85% of viewport
  if (vw < 1024) return vw * 0.4;      // Tablet: 40%
  if (vw < 1440) return 380;           // Small desktop
  return 420;                          // Large desktop
}

export function PanelizationPage() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(340);
  const resizing = useRef(false);
  const startX = useRef(0);
  const startW = useRef(0);
  const activeTab = useAppStore(s => s.activeTab);
  const setActiveTab = useAppStore(s => s.setActiveTab);
  const camMode = useAppStore(s => s.camMode);
  const setCamMode = useAppStore(s => s.setCamMode);
  const layers = useAppStore(s => s.layers);

  const onResizeStart = useCallback((e) => {
    e.preventDefault();
    resizing.current = true;
    startX.current = e.clientX;
    startW.current = sidebarWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [sidebarWidth]);

  // Set responsive sidebar width after hydration (client-side only)
  useEffect(() => {
    setSidebarWidth(getDefaultSidebarWidth());
  }, []);

  // Recalculate sidebar width on window resize (snap to responsive default if it exceeds viewport)
  useEffect(() => {
    const onWindowResize = () => {
      setSidebarWidth(prev => {
        const vw = window.innerWidth;
        const maxAllowed = vw < 640 ? vw * 0.85 : Math.min(SIDEBAR_MAX_W, vw * 0.55);
        return Math.min(prev, maxAllowed);
      });
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  useEffect(() => {
    const onMove = (e) => {
      if (!resizing.current) return;
      const delta = e.clientX - startX.current;
      const next = Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, startW.current + delta));
      setSidebarWidth(next);
    };
    const onUp = () => {
      if (!resizing.current) return;
      resizing.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // ?load=<jobId> — reload a saved CAM job, mirroring PCBOrderPage's own
  // ?reorder= effect. No session check needed here (unlike that one): this
  // whole route already sits behind the auth gate in
  // src/app/panelization/page.tsx. Runs once on mount; loading a job while
  // the tool already has layers confirms first, same discipline
  // designs-panel.tsx already uses for "remove design".
  useEffect(() => {
    const loadId = new URLSearchParams(window.location.search).get('load');
    if (!loadId) return;
    if (layers.length > 0 && !confirm('Load this saved job? Your current unsaved work will be replaced.')) return;
    (async () => {
      const result = await loadCamJobById(loadId);
      if (result.ok) {
        if (result.missingFiles.length > 0) {
          toast({
            title: 'Job loaded with missing layers',
            description: `${result.name} — could not restore: ${result.missingFiles.join(', ')}`,
            variant: 'destructive',
          });
        } else {
          toast({ title: 'Job loaded', description: result.name });
        }
      } else {
        toast({ title: 'Could not load job', description: result.error });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ display:"flex", flexDirection:"column", background:C.bg0, color:C.text0, height:"calc(100vh - 62px)", overflow:"hidden" }}>
      {/* Sub Header for Panelizer */}
      <header style={{ height:48, borderBottom:`1px solid ${C.border}`, background:`${C.bg0}ee`, backdropFilter:"blur(16px)", display:"flex", alignItems:"center", padding:"0 16px", gap:12, flexShrink:0 }}>
        <div style={{ display:"flex", alignItems:"center", gap:8 }}>
          <Cpu style={{ width:20, height:20, color:C.accent }} />
          <h2 style={{ fontSize:14, fontWeight:700, letterSpacing:"-0.3px", fontFamily:"'DM Sans',sans-serif", color:C.text0, margin:0 }}>
            ProPCB CAM Suite
          </h2>
          <span style={{ fontSize:10, color:C.text3, background:C.bg3, padding:"2px 8px", borderRadius:4, fontFamily:"'DM Mono',monospace", letterSpacing:0.5 }}>
            v1.0
          </span>
        </div>

        {/* Tab buttons */}
        <div style={{ display:"flex", gap:4, marginLeft:24 }}>
          {[
            { key: 'layers' as const, icon: Layers, label: 'Layers' },
            { key: 'designs' as const, icon: Boxes, label: 'Designs' },
            { key: 'dfm' as const, icon: ShieldCheck, label: 'DFM Check' },
            { key: 'panel' as const, icon: LayoutGrid, label: 'Panel Config' },
            // Info & Export sits here (before Routing/G-Code/Stencil, not
            // after) so the part number is entered before those tabs bake
            // it into generated filenames — visiting them first previously
            // meant downloading files stamped with the "PCB"/"PCB-001"
            // placeholder instead of the real part number.
            { key: 'export' as const, icon: Download, label: 'Info & Export' },
            { key: 'routing' as const, icon: Scissors, label: 'Routing' },
            { key: 'gcode' as const, icon: Terminal, label: 'G-Code' },
            { key: 'stencil' as const, icon: Stamp, label: 'Stencil' },
            { key: 'aoi' as const, icon: ScanEye, label: 'AOI' },
            { key: 'sharing' as const, icon: Share2, label: 'Sharing' },
          ].filter(t => camMode === 'multi' || t.key !== 'designs').map(({ key, icon: Icon, label }) => (
            <button
              key={key}
              onClick={() => {
                setActiveTab(key);
                if (window.innerWidth < 768) setSidebarOpen(true);
              }}
              style={{
                display:"flex", alignItems:"center", gap:6, padding:"6px 12px", borderRadius:7, fontSize:12, cursor:"pointer", transition:"all 0.15s", fontFamily:"'DM Sans',sans-serif",
                background: activeTab === key ? C.accentDim : "transparent",
                color: activeTab === key ? C.accent2 : C.text2,
                border: activeTab === key ? `1px solid ${C.border2}` : "1px solid transparent",
                fontWeight: activeTab === key ? 700 : 400,
              }}
            >
              <Icon style={{ width:14, height:14 }} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Tool-wide mode switch — single-board (classic) vs multi-design pack.
            Lives here rather than inside a tab because it gates which TABS
            exist at all, and stays visible with the sidebar collapsed. */}
        <div style={{ marginLeft:"auto", display:"flex", gap:2, background:C.bg3, padding:3, borderRadius:8, border:`1px solid ${C.border}` }}>
          {[
            { key: 'single' as const, icon: Square, label: 'Single Design', title: 'One board, panelized across a rows × columns grid. Imports add to the same board.' },
            { key: 'multi' as const, icon: Boxes, label: 'Multi-Design', title: 'Several different boards packed onto one panel. Each imported archive becomes its own design.' },
          ].map(({ key, icon: Icon, label, title }) => (
            <button
              key={key}
              onClick={() => setCamMode(key)}
              title={`${title}\n\nSwitching clears the computed panel, routing and G-code — your imported layers are kept.`}
              style={{
                display:"flex", alignItems:"center", gap:6, padding:"5px 11px", borderRadius:6, fontSize:12, cursor:"pointer", transition:"all 0.15s", fontFamily:"'DM Sans',sans-serif",
                background: camMode === key ? C.accent : "transparent",
                color: camMode === key ? "#fff" : C.text2,
                border: "none",
                fontWeight: camMode === key ? 700 : 400,
              }}
            >
              <Icon style={{ width:13, height:13 }} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Sidebar toggle */}
        <button
          onClick={() => setSidebarOpen(!sidebarOpen)}
          style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:6, padding:"4px 8px", cursor:"pointer", color:C.text2, display:"flex", alignItems:"center" }}
        >
          {sidebarOpen ? (
            <ChevronRight style={{ width:16, height:16 }} />
          ) : (
            <ChevronLeft style={{ width:16, height:16 }} />
          )}
        </button>
      </header>

      {/* Main workspace */}
      <div style={{ flex:1, display:"flex", overflow:"hidden", minHeight:0 }}>
        {/* Sidebar */}
        {sidebarOpen && (
          <aside
            style={{ borderRight:`1px solid ${C.border}`, background:`${C.bg1}cc`, flexShrink:0, display:"flex", flexDirection:"column", overflow:"hidden", position:"relative", width:sidebarWidth }}
          >
            <div style={{ flex:1, minHeight:0, overflowY:"auto" }}>
              <div style={{ padding:12, height:"100%" }}>
                {activeTab === 'layers' && <LayerPanel />}
                {activeTab === 'designs' && <DesignsPanel />}
                {activeTab === 'dfm' && <DfmPanel />}
                {activeTab === 'panel' && <PanelConfigPanel />}
                {activeTab === 'routing' && <RoutingPanel />}
                {activeTab === 'gcode' && <GcodePanel />}
                {activeTab === 'stencil' && <StencilPanel />}
                {activeTab === 'aoi' && <AoiPanel />}
                {activeTab === 'export' && <ExportPanel />}
                {activeTab === 'sharing' && <SharingPanel />}
              </div>
            </div>
            {/* Drag handle */}
            <div
              onMouseDown={onResizeStart}
              style={{ position:"absolute", top:0, right:0, width:8, height:"100%", cursor:"col-resize", zIndex:10 }}
              title="Drag to resize"
            >
              <div style={{ position:"absolute", left:"50%", top:"50%", transform:"translate(-50%,-50%)", width:2, height:32, borderRadius:2, background:C.border2, transition:"background 0.15s" }} />
            </div>
          </aside>
        )}

        {/* Canvas area — the G-Code tab swaps the usual Gerber/panel viewer
            for a CNC-bed + array-cell placement preview, since the board
            artwork isn't the useful thing to look at while configuring the
            Multi-Panel Array. */}
        <main style={{ flex:1, position:"relative", minHeight:0 }}>
          {activeTab === 'gcode' ? <ArrayLayoutCanvas /> : activeTab === 'stencil' ? <StencilPreviewCanvas /> : <GerberViewer />}
        </main>
      </div>
    </div>
  );
}
