import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

// Attach the existing session token to every API request, including uploads and video-worker proxy calls.
const nativeFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith("/api/") && !url.startsWith("/api/auth/login")) {
    let token: string | null = null;
    try { token = sessionStorage.getItem("gps-audit-auth-token"); } catch { /* storage may be unavailable */ }
    if (token) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      headers.set("Authorization", `Bearer ${token}`);
      init = { ...init, headers };
    }
  }
  return nativeFetch(input, init);
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
