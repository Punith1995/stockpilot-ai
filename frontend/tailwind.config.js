/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#070c18",
        side: "#0a1020",
        card: "#0e1628",
        field: "#0b1322",
        line: "#1c2740",
        fg: "#e7ecf5",
        muted: "#8b96ab",
        accent: "#3b6cf5",
        up: "#22c58b",
        down: "#ef4a5c",
        amber: "#f5b942",
        purple: "#8b6cf7",
      },
      fontFamily: { sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"] },
    },
  },
  plugins: [],
};
