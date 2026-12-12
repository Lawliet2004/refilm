import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
// Self-hosted variable fonts: the studio renders identically with no network.
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./tokens.css";
import "./styles.css";

try {
  document.documentElement.dataset.theme =
    localStorage.getItem("refilm.theme") === "light" ? "light" : "dark";
} catch {
  /* Session-only preferences. */
}

class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            background: "#0E0F11",
            color: "#E6E8EB",
            fontFamily: "monospace",
            height: "100vh",
          }}
        >
          <h2 style={{ color: "#E55C65", marginBottom: 8 }}>ReFilm Studio Render Error</h2>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, color: "#9AA0A9" }}>
            {this.state.error.stack || this.state.error.message}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
