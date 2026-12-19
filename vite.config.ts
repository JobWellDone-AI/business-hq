import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],

  // Fixed dev port (http://localhost:1420)
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
});
