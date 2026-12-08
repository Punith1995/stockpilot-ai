/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#0F1828",     // page
        panel: "#152238",   // surfaces
        raised: "#1B2B46",  // hover, inputs
        line: "#22334F",    // rules and borders
        fg: "#E7EDF6",      // text
        muted: "#8B9BB4",   // secondary text
        dim: "#5E6F8C",     // tertiary text
        gold: "#F2B84B",    // the one accent: actions and selection
        up: "#2DB89D",      // buy, gains
        down: "#E5574F",    // sell, losses
      },
      fontFamily: { sans: ["Archivo", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"] },
      borderRadius: { panel: "12px", chip: "6px" },
    },
  },
  plugins: [],
};
