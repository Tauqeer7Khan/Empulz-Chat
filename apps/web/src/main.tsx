import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BRAND_NAME } from "@empulz/shared";
import { RootLayout } from "./routes";
import { ShellView } from "./views/shell-view";
import { StatusView } from "./views/status-view";
import { NotFoundView } from "./views/not-found-view";
import { ErrorBoundary } from "./components/error-boundary";
import "./index.css";

// Set document title dynamically from brand constant
if (typeof document !== "undefined") {
  document.title = BRAND_NAME;
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <Routes>
            <Route element={<RootLayout />}>
              <Route path="/" element={<ShellView />} />
              <Route path="/status" element={<StatusView />} />
              <Route path="*" element={<NotFoundView />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
