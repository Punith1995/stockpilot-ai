import { Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Alerts } from "./pages/Alerts";
import { Charts } from "./pages/Charts";
import { Analysis } from "./pages/Analysis";
import { Settings } from "./pages/Settings";
import { About } from "./pages/About";
import { Strategies } from "./pages/Strategies";
import { Paper } from "./pages/Paper";

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to="/alerts" replace />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="charts" element={<Charts />} />
        <Route path="analysis" element={<Analysis />} />
        <Route path="strategies" element={<Strategies />} />
        <Route path="paper" element={<Paper />} />
        <Route path="settings" element={<Settings />} />
        <Route path="about" element={<About />} />
        <Route path="*" element={<p className="py-20 text-center text-muted">Page not found.</p>} />
      </Route>
    </Routes>
  );
}
