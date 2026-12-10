import { RouteMark } from "./icons";

export function AppHeader({ demo }: { demo: boolean }) {
  return (
    <header className="app-header">
      <RouteMark size={24} />
      <h1 className="app-title">Weather-Aware Truck Routing</h1>
      {demo ? <span className="demo-badge">Demo data</span> : null}
    </header>
  );
}
