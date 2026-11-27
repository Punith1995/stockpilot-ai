import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Dashboard } from "./pages/Dashboard";
import { Charts } from "./pages/Charts";
import { Strategies } from "./pages/Strategies";
import { Alerts } from "./pages/Alerts";
import { Backtesting } from "./pages/Backtesting";
import { Reports } from "./pages/Reports";
import { Watchlist } from "./pages/Watchlist";
import { Settings } from "./pages/Settings";
import { Profile } from "./pages/Profile";
import { About } from "./pages/About";

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="charts" element={<Charts />} />
        <Route path="strategies" element={<Strategies />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="backtesting" element={<Backtesting />} />
        <Route path="reports" element={<Reports />} />
        <Route path="watchlist" element={<Watchlist />} />
        <Route path="settings" element={<Settings />} />
        <Route path="profile" element={<Profile />} />
        <Route path="about" element={<About />} />
        <Route path="*" element={<p className="py-20 text-center text-muted">Page not found.</p>} />
      </Route>
    </Routes>
  );
}
