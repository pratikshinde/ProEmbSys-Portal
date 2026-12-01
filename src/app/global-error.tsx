"use client"

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "#020d1f", color: "#fff", fontFamily: "system-ui, sans-serif", textAlign: "center", padding: 16 }}>
        <h1 style={{ fontSize: 24 }}>Something went wrong</h1>
        <p style={{ opacity: 0.7 }}>An unexpected error occurred.</p>
        <button onClick={reset} style={{ marginTop: 16, padding: "8px 16px", borderRadius: 6, border: 0, background: "#3b9eff", color: "#fff", cursor: "pointer" }}>
          Try again
        </button>
      </body>
    </html>
  )
}
