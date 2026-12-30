import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { CockpitPage } from './pages/CockpitPage';
import { Entry, Room } from './pages/Incidents';

function Pages() {
  const location = useLocation();
  return <Routes key={location.key}>
    <Route path="/" element={<Entry />} />
    <Route path="/join/:id" element={<Entry />} />
    <Route path="/room/:id" element={<Room />} />
    <Route path="/cockpit" element={<CockpitPage />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}

export function App() {
  return <BrowserRouter><Pages /></BrowserRouter>;
}
