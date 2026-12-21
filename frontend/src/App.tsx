import { Navigate, Route, Routes } from "react-router-dom";
import { Shell } from "./components/Shell";
import { Dashboard } from "./pages/Dashboard";
import { Signals } from "./pages/Signals";
import { Charts } from "./pages/Charts";
import { Backtest } from "./pages/Backtest";
import { Stocks } from "./pages/Stocks";
import { Watchlist } from "./pages/Watchlist";
import { Settings } from "./pages/Settings";

export default function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="signals" element={<Signals />} />
        <Route path="charts" element={<Charts />} />
        <Route path="backtest" element={<Backtest />} />
        <Route path="stocks" element={<Stocks />} />
        <Route path="watchlist" element={<Watchlist />} />
        <Route path="settings" element={<Settings />} />
        {/* old addresses */}
        <Route path="alerts" element={<Navigate to="/signals" replace />} />
        <Route path="strategies" element={<Navigate to="/backtest" replace />} />
        <Route path="analysis" element={<Navigate to="/stocks" replace />} />
        <Route path="*" element={<p className="py-20 text-center text-muted">Page not found.</p>} />
      </Route>
    </Routes>
  );
}
