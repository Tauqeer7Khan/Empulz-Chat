import React, { useEffect } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { BRAND_NAME } from "@empulz/shared";
import { AppRoutes } from "./routes";
import { ErrorBoundary } from "./components/error-boundary";
import { queryClient } from "./lib/query-client";
import { useAuthStore } from "./stores/auth";
import "./index.css";

// Set document title dynamically from brand constant
if (typeof document !== "undefined") {
  document.title = BRAND_NAME;
}

function App() {
  const bootstrap = useAuthStore((s) => s.bootstrap);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  return <AppRoutes />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
