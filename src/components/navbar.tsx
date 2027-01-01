'use client';

import { useState } from "react";
import { useSession, signOut } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { NotificationBell } from '@/components/production/notification-bell';
import { C, Btn, useIsMobile } from './portal-ui';

// The site-wide header. Lives in its own module (not portal-main.tsx) so the
// standalone routes that render it (/orders, /account, /fab-capabilities, ...)
// do not also bundle the whole home-page switcher and the CAM tool.

const NAV_ITEMS: { key: string; label: string; href?: string }[] = [
  { key:"home",  label:"Home" },
  { key:"order", label:"PCB Order" },
  { key:"panel", label:"Panelization", href:"/panelization" },
  { key:"assembly", label:"Assembly" },
  { key:"shop",  label:"Shop" },
  { key:"blog",  label:"Blog" },
  { key:"capabilities", label:"Fab Capabilities", href:"/fab-capabilities" },
];

export function Navbar({ page, setPage, cartCount = 0 }: { page?: string; setPage?: (p: string) => void; cartCount?: number }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  // 1080 rather than 920: with nowrap nav labels ("Fab Capabilities" etc.)
  // the single-line desktop nav needs ~1100px before it crowds the actions.
  const isMobile = useIsMobile(1080);
  const [menuOpen, setMenuOpen] = useState(false);
  // Standalone usage (fab-capabilities, orders pages) has no switcher `page`
  // state to flip — navigate to "/" with a ?page= param instead, which App
  // reads on load to jump straight to that section.
  const goToPage = (key: string) => {
    setMenuOpen(false);
    if (setPage) setPage(key); else router.push(key === "home" ? "/" : `/?page=${key}`);
  };
  // Real hrefs so middle-click / open-in-new-tab / bookmarks work; left-click
  // is intercepted to keep the smooth client-side switch.
  const hrefFor = (key: string) => (key === "home" ? "/" : `/?page=${key}`);

  const navLinks = NAV_ITEMS.map(({key,label,href}) => href ? (
    <Link key={key} href={href} onClick={()=>setMenuOpen(false)} style={{ background:"transparent", padding: isMobile?"12px 14px":"7px 14px", borderRadius:8, fontSize: isMobile?15:13.5, textDecoration:"none", fontFamily:"'DM Sans',sans-serif", color:C.text1, fontWeight:400, transition:"all 0.15s", display:"block", whiteSpace:"nowrap" }}
      onMouseEnter={e=>{ e.currentTarget.style.background=C.bg3; e.currentTarget.style.color=C.text0; }}
      onMouseLeave={e=>{ e.currentTarget.style.background="transparent"; e.currentTarget.style.color=C.text1; }}>
      {label}
    </Link>
  ) : (
    <a key={key} href={hrefFor(key)} onClick={e=>{ e.preventDefault(); goToPage(key); }}
      style={{ background: page===key ? C.accentDim : "transparent", border:"none", padding: isMobile?"12px 14px":"7px 14px", borderRadius:8, fontSize: isMobile?15:13.5, cursor:"pointer", textDecoration:"none", fontFamily:"'DM Sans',sans-serif", color: page===key ? C.accent2 : C.text1, fontWeight: page===key ? 700 : 400, transition:"all 0.15s", display:"block", whiteSpace:"nowrap" }}
      onMouseEnter={e=>{ if(page!==key){ e.currentTarget.style.background=C.bg3; e.currentTarget.style.color=C.text0; }}}
      onMouseLeave={e=>{ if(page!==key){ e.currentTarget.style.background="transparent"; e.currentTarget.style.color=C.text1; }}}>
      {label}
    </a>
  ));

  const isStaff = session?.user?.role === "ADMIN" || session?.user?.role === "ENGINEER";

  // A real, always-visible nav link (not tucked in the account dropdown) so
  // staff can jump straight to shop-floor tracking from anywhere on the site.
  const productionNavLink = isStaff ? (
    <Link key="production" href="/admin/production" onClick={()=>setMenuOpen(false)}
      style={{ background:"transparent", padding: isMobile?"12px 14px":"7px 14px", borderRadius:8, fontSize: isMobile?15:13.5, textDecoration:"none", fontFamily:"'DM Sans',sans-serif", color:C.accent2, fontWeight:600, transition:"all 0.15s", display:"block", whiteSpace:"nowrap" }}
      onMouseEnter={e=>{ e.currentTarget.style.background=C.bg3; }}
      onMouseLeave={e=>{ e.currentTarget.style.background="transparent"; }}>
      Production
    </Link>
  ) : null;

  // Admin only — the website switches. The page and its API check the role too.
  const settingsNavLink = session?.user?.role === "ADMIN" ? (
    <Link key="settings" href="/admin/settings" onClick={()=>setMenuOpen(false)}
      style={{ background:"transparent", padding: isMobile?"12px 14px":"7px 14px", borderRadius:8, fontSize: isMobile?15:13.5, textDecoration:"none", fontFamily:"'DM Sans',sans-serif", color:C.accent2, fontWeight:600, transition:"all 0.15s", display:"block", whiteSpace:"nowrap" }}
      onMouseEnter={e=>{ e.currentTarget.style.background=C.bg3; }}
      onMouseLeave={e=>{ e.currentTarget.style.background="transparent"; }}>
      Settings
    </Link>
  ) : null;

  const accountMenu = status === "authenticated" ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button style={{ fontSize:13, color:C.text1, fontFamily:"'DM Sans',sans-serif", background:"transparent", border:"none", cursor:"pointer", padding:"6px 4px" }}>
          {session?.user?.name || session?.user?.email}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {isStaff && (
          <>
            <DropdownMenuItem asChild>
              <Link href="/admin">Admin dashboard</Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem asChild>
          <Link href="/account">My Account</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/orders">My Orders</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/cam-jobs">My CAM Jobs</Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={()=>signOut({ callbackUrl: "/" })}>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <Btn variant="ghost" onClick={()=>router.push("/login")} style={{ fontSize:13, padding:"7px 16px" }}>Sign in</Btn>
  );

  return (
    <nav style={{ background:`${C.bg0}ee`, backdropFilter:"blur(16px)", borderBottom:`1px solid ${C.border}`, position:"sticky", top:0, zIndex:200 }}>
      <div style={{ maxWidth:1100, margin:"0 auto", padding:"0 clamp(14px, 3vw, 28px)", height:62, display:"flex", alignItems:"center", gap:0 }}>
        {/* Logo */}
        <Link href="/" onClick={e=>{ e.preventDefault(); goToPage("home"); }} style={{ display:"flex", alignItems:"center", gap:10, marginRight: isMobile ? "auto" : 36, cursor:"pointer", flexShrink:0, textDecoration:"none" }}>
          <div style={{ width:36, height:36, background:`linear-gradient(135deg, ${C.accent} 0%, #0369a1 100%)`, borderRadius:9, display:"flex", alignItems:"center", justifyContent:"center", boxShadow:`0 0 14px ${C.accentGlow}` }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <polygon points="12,2 20,7 20,17 12,22 4,17 4,7" fill="none" stroke="white" strokeWidth="1.5"/>
              <circle cx="12" cy="12" r="3" fill="white"/>
              <line x1="12" y1="2" x2="12" y2="9" stroke="white" strokeWidth="1.2"/>
              <line x1="12" y1="15" x2="12" y2="22" stroke="white" strokeWidth="1.2"/>
            </svg>
          </div>
          <div>
            <div style={{ fontFamily:"'DM Sans',sans-serif", fontSize:20, fontWeight:800, color:C.text0, lineHeight:1, letterSpacing:"-0.5px" }}>
              Pro<span style={{ color:C.accent }}>PCB</span>
            </div>
            <div style={{ fontSize:8.5, color:C.text3, letterSpacing:1.8, fontFamily:"'DM Mono',monospace", marginTop:1 }}>PROEMBSYS TECHNOLOGIES</div>
          </div>
        </Link>

        {/* Nav links — desktop only; mobile gets the drawer below */}
        {!isMobile && <div style={{ display:"flex", gap:2, flex:1, alignItems:"center" }}>{navLinks}{productionNavLink}{settingsNavLink}</div>}

        {/* Right actions */}
        <div style={{ display:"flex", gap:10, alignItems:"center", flexShrink:0 }}>
          {isStaff && <NotificationBell variant="admin" />}
          {cartCount>0 && (
            <button onClick={()=>goToPage("shop")} aria-label={`Cart with ${cartCount} items — view in shop`} style={{ cursor:"pointer", background:C.accentDim, border:`1px solid ${C.border2}`, borderRadius:8, padding:"7px 14px", fontSize:13, color:C.accent2, fontFamily:"'DM Sans',sans-serif", fontWeight:700 }}>
              🛒 {cartCount}
            </button>
          )}
          {!isMobile && accountMenu}
          {/* Suppress the quote CTA when the user is already on the order page */}
          {!isMobile && page !== "order" && (
            <Btn variant="primary" onClick={()=>goToPage("order")} style={{ fontSize:13, padding:"8px 18px" }}>Get Quote →</Btn>
          )}
          {isMobile && (
            <button onClick={()=>setMenuOpen(o=>!o)} aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen}
              style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:8, padding:"7px 12px", fontSize:18, lineHeight:1, color:C.text0, cursor:"pointer" }}>
              {menuOpen ? "✕" : "☰"}
            </button>
          )}
        </div>
      </div>

      {/* Mobile drawer */}
      {isMobile && menuOpen && (
        <div style={{ borderTop:`1px solid ${C.border}`, background:C.bg0, padding:"10px 16px 16px", display:"flex", flexDirection:"column", gap:2 }}>
          {navLinks}
          {productionNavLink}
          {settingsNavLink}
          <div style={{ height:1, background:C.border, margin:"8px 0" }}/>
          {status === "authenticated" ? (
            <>
              <div style={{ fontSize:12, color:C.text2, padding:"4px 14px", fontFamily:"'DM Sans',sans-serif" }}>{session?.user?.name || session?.user?.email}</div>
              {isStaff && (
                <>
                  <Link href="/admin" onClick={()=>setMenuOpen(false)} style={{ padding:"12px 14px", borderRadius:8, fontSize:15, textDecoration:"none", color:C.accent2, fontWeight:600, fontFamily:"'DM Sans',sans-serif" }}>Admin dashboard</Link>
                  <div style={{ height:1, background:C.border, margin:"8px 0" }}/>
                </>
              )}
              <Link href="/account" onClick={()=>setMenuOpen(false)} style={{ padding:"12px 14px", borderRadius:8, fontSize:15, textDecoration:"none", color:C.text1, fontFamily:"'DM Sans',sans-serif" }}>My Account</Link>
              <Link href="/orders" onClick={()=>setMenuOpen(false)} style={{ padding:"12px 14px", borderRadius:8, fontSize:15, textDecoration:"none", color:C.text1, fontFamily:"'DM Sans',sans-serif" }}>My Orders</Link>
              <Link href="/cam-jobs" onClick={()=>setMenuOpen(false)} style={{ padding:"12px 14px", borderRadius:8, fontSize:15, textDecoration:"none", color:C.text1, fontFamily:"'DM Sans',sans-serif" }}>My CAM Jobs</Link>
              <button onClick={()=>signOut({ callbackUrl: "/" })} style={{ padding:"12px 14px", borderRadius:8, fontSize:15, textAlign:"left", background:"transparent", border:"none", color:C.text1, cursor:"pointer", fontFamily:"'DM Sans',sans-serif" }}>Sign out</button>
            </>
          ) : (
            <Btn variant="ghost" full onClick={()=>{ setMenuOpen(false); router.push("/login"); }} style={{ fontSize:14, padding:"11px 0", marginBottom:8 }}>Sign in</Btn>
          )}
          {page !== "order" && (
            <Btn variant="primary" full onClick={()=>goToPage("order")} style={{ fontSize:14, padding:"11px 0" }}>Get Quote →</Btn>
          )}
        </div>
      )}
    </nav>
  );
}
