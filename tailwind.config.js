/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: [
    './index.html',
    './splash.html',
    './installer-helper.html',
    './src/**/*.{js,jsx,ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        border: "#dfe5ef",
        input: "#d2dbe8",
        ring: "#3971ef",
        background: "#ffffff",
        foreground: "#17243f",
        primary: { DEFAULT: "#255de4", foreground: "#ffffff" },
        secondary: { DEFAULT: "#eef2f9", foreground: "#334561" },
        destructive: { DEFAULT: "#c73140", foreground: "#ffffff" },
        muted: { DEFAULT: "#f4f7fc", foreground: "#60708a" },
        accent: { DEFAULT: "#ebf2ff", foreground: "#1b52ce" },
        popover: { DEFAULT: "#ffffff", foreground: "#17243f" },
        card: { DEFAULT: "#ffffff", foreground: "#17243f" },
      },
      borderRadius: {
        lg: "0.875rem",
        md: "0.5rem",
        sm: "0.375rem",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
}
