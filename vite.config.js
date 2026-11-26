import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { buildContentSecurityPolicy } from "./src/config/contentSecurityPolicy.js";

// The built page's Content Security Policy (src/config/contentSecurityPolicy.js),
// as the first thing in <head>. Builds only: Vite's dev server needs inline scripts.
function contentSecurityPolicy(mode) {
	return {
		name: "adurofie-content-security-policy",
		apply: "build",
		transformIndexHtml() {
			const env = loadEnv(mode, process.cwd(), "VITE_");
			return [
				{
					tag: "meta",
					attrs: {
						"http-equiv": "Content-Security-Policy",
						content: buildContentSecurityPolicy({ licenceApiUrl: env.VITE_LICENSE_API_URL }),
					},
					injectTo: "head-prepend",
				},
			];
		},
	};
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
	plugins: [react(), tailwindcss(), contentSecurityPolicy(mode)],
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
}));
