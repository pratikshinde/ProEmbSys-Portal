'use client';

import { useState, useEffect } from "react";

// Shared by portal-main.tsx (the home/order/shop/blog switcher), navbar.tsx and
// panelization-page.tsx. Kept dependency-light on purpose: anything imported here
// ships with every page that renders the Navbar.

// ─── DESIGN TOKENS ────────────────────────────────────────────────────────────
export const C = {
  bg0:      "#020d1f",   // deepest background
  bg1:      "#061628",   // page background
  bg2:      "#0a1e38",   // card background
  bg3:      "#0f2848",   // elevated card
  bg4:      "#162f52",   // hover state
  border:   "#1a3a5c",   // subtle border
  border2:  "#234d78",   // active border
  accent:   "#0ea5e9",   // primary accent (sky blue)
  accent2:  "#38bdf8",   // lighter accent
  accentDim:"rgba(14,165,233,0.12)",
  accentGlow:"rgba(14,165,233,0.25)",
  gold:     "#f59e0b",   // highlight gold
  green:    "#10b981",   // success
  red:      "#ef4444",
  text0:    "#f0f8ff",   // primary text
  text1:    "#94b8d4",   // secondary text
  text2:    "#4a6f94",   // muted text
  text3:    "#2a4a6a",   // very muted
};

// ─── SHARED UI COMPONENTS ─────────────────────────────────────────────────────

export function Btn({ children, variant="primary", onClick, style={}, full=false, disabled=false }: { children: React.ReactNode; variant?: "primary" | "outline" | "ghost" | "dark" | "gold"; onClick?: React.MouseEventHandler<HTMLButtonElement>; style?: React.CSSProperties; full?: boolean; disabled?: boolean }) {
  const base = { border:"none", borderRadius:8, cursor: disabled?"not-allowed":"pointer", fontFamily:"'DM Sans',sans-serif", fontWeight:700, fontSize:14, transition:"all 0.18s", display:"inline-flex", alignItems:"center", justifyContent:"center", gap:6, width: full?"100%":"auto", opacity: disabled?0.55:1 };
  const variants = {
    primary:  { background: C.accent, color:"#fff", padding:"11px 24px", boxShadow:`0 0 20px ${C.accentGlow}` },
    outline:  { background:"transparent", color:C.accent, border:`1.5px solid ${C.border2}`, padding:"10px 22px" },
    ghost:    { background:"transparent", color:C.text1, border:`1px solid ${C.border}`, padding:"9px 18px" },
    dark:     { background:C.bg3, color:C.accent2, border:`1px solid ${C.border2}`, padding:"11px 24px" },
    gold:     { background:C.gold, color:"#020d1f", padding:"12px 28px", fontWeight:800 },
  };
  return <button onClick={onClick} disabled={disabled} style={{...base,...variants[variant],...style}}>{children}</button>;
}

// SSR-safe media query — false on the server, corrected right after
// hydration (same client-only pattern as PanelizationPage's sidebar width).
export function useIsMobile(maxWidth = 920) {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [maxWidth]);
  return isMobile;
}
