import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";

function AppPlaceholder() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100">
      <p className="text-sm text-slate-400">Specsmith Studio initialized.</p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppPlaceholder />
  </StrictMode>
);
