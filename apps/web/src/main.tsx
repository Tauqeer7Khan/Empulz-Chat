import React, { useEffect } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { BRAND_NAME } from "@empulz/shared";
import { RootLayout } from "./routes";
import { ShellView } from "./views/shell-view";
import { StatusView } from "./views/status-view";
import { NotFoundView } from "./views/not-found-view";
import { LoginView } from "./views/login-view";
import { SignupView } from "./views/signup-view";
import { ProfileView } from "./views/profile-view";
import { ErrorBoundary } from "./components/error-boundary";
import { ProtectedRoute, GuestRoute } from "./components/route-guards";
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

  return (
    <Routes>
      {/* Guest-only routes: /login, /signup */}
      <Route element={<GuestRoute />}>
        <Route path="/login" element={<LoginView />} />
        <Route path="/signup" element={<SignupView />} />
      </Route>

      {/* Root layout routes */}
      <Route element={<RootLayout />}>
        {/* Protected routes */}
        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<ShellView />} />
          <Route path="/settings/profile" element={<ProfileView />} />
        </Route>

        {/* Public routes */}
        <Route path="/status" element={<StatusView />} />
        <Route path="*" element={<NotFoundView />} />
      </Route>
    </Routes>
  );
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
