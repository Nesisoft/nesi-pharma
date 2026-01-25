import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig({
	plugins: [react(), tailwindcss()],
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "./src"),
		},
	},
	// Use relative paths for Electron (file://) compatibility
	base: './',
	server: {
		port: 5173,
		// Don't open browser when running with Electron
		open: process.env.ELECTRON !== 'true',
	},
	build: {
		// Output to dist folder for Electron
		outDir: 'dist',
		// Ensure assets use relative paths
		assetsDir: 'assets',
	},
});
