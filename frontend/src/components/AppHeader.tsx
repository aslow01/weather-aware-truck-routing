import { RouteMark } from "./icons";

export function AppHeader({ demo }: { demo: boolean }) {
  return (
    <header className="app-header">
      <div className="app-header__row">
        <RouteMark size={24} />
        <h1 className="app-title">Weather-Aware Truck Routing</h1>
      </div>
      <p className="app-tagline">
        Compare up to 3 routes by weather risk and travel time.
        {demo ? <span className="demo-badge">Demo data</span> : null}
      </p>
    </header>
  );
}
