import { useState } from "react";
import { Outlet } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

export function Layout() {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="flex min-h-full bg-bg">
      <div className="fixed inset-y-0 left-0 z-30 hidden w-60 border-r border-line bg-bg lg:block"><Sidebar /></div>
      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close menu" onClick={() => setMenuOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-60 border-r border-line bg-bg"><Sidebar onNavigate={() => setMenuOpen(false)} /></div>
        </div>
      )}
      <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:pl-60">
        <TopBar onMenu={() => setMenuOpen(true)} />
        <main className="min-w-0 flex-1 px-4 pb-10 sm:px-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
