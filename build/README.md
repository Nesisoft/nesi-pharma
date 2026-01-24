# Build Resources

This directory contains resources used by electron-builder to package the application.

## Building Desktop Installers

### Prerequisites

1. **Node.js** 18+ installed
2. **npm** or **yarn** package manager
3. **Icons** (see Icon Requirements below)

### Quick Build Commands

```bash
# Install all dependencies first
npm install
npm run backend:install

# Development mode (hot reload)
npm run electron:dev

# Build for all platforms (current OS only without cross-compilation)
npm run electron:dist

# Build for specific platforms
npm run electron:dist:win    # Windows (.exe installer)
npm run electron:dist:mac    # macOS (.dmg)
npm run electron:dist:linux  # Linux (.AppImage, .deb)
```

### Build Output

Built installers will be placed in the `release/` directory:

- **Windows**: `PharmaPMS Setup x.x.x.exe`
- **macOS**: `PharmaPMS-x.x.x.dmg`
- **Linux**: `PharmaPMS-x.x.x.AppImage`, `pharmapms_x.x.x_amd64.deb`

## Required Icons

Before building installers, you need to provide the following icons:

### Windows

- `icon.ico` - Windows icon file (256x256 minimum, multiple sizes recommended)

### macOS

- `icon.icns` - macOS icon file (512x512 and 1024x1024 recommended)

### Linux

- `icons/` directory containing PNG files:
  - `16x16.png`
  - `32x32.png`
  - `48x48.png`
  - `64x64.png`
  - `128x128.png`
  - `256x256.png`
  - `512x512.png`

### Also Recommended

- `icon.png` - PNG icon for system tray (place in `public/` directory)

## Creating Icons

### Option 1: Using electron-icon-builder (Recommended)

1. Create a high-resolution PNG (1024x1024) named `icon.png`
2. Install the tool: `npm install -g electron-icon-builder`
3. Run: `electron-icon-builder --input=icon.png --output=./build`

This will generate all required icon formats automatically.

### Option 2: Online Tools

- [IconMaker](https://iconmaker.app/)
- [CloudConvert](https://cloudconvert.com/png-to-ico)
- [iConvert Icons](https://iconverticons.com/online/)

### Option 3: Manual Creation

- **Windows (.ico)**: Use GIMP, Photoshop, or IcoFX
- **macOS (.icns)**: Use iconutil (macOS) or online converters
- **Linux**: Create PNG files at various sizes

## Cross-Platform Building

To build for other platforms, you need:

### Building Windows on macOS/Linux

- Install Wine: `brew install wine` (macOS) or `apt install wine` (Linux)

### Building macOS on Windows/Linux

- Not officially supported; use a macOS machine or CI service

### Building Linux on Windows/macOS

- Generally works without additional setup

## Auto-Update Configuration

The application is configured to auto-update from GitHub Releases.

### Publishing a Release

1. Update version in `package.json`
2. Build the installer: `npm run electron:dist`
3. Create a GitHub Release with the built files
4. Upload the installer and `latest.yml` (generated automatically)

### Environment Variables for Publishing

```bash
# Required for publishing to GitHub
export GH_TOKEN=your_github_personal_access_token

# Build and publish
npm run electron:build -- --publish always
```

## Troubleshooting

### Native Module Errors (better-sqlite3)

```bash
# Rebuild native modules for Electron
npm run electron:rebuild
```

### Build Fails with Missing Icons

- Ensure all required icon files exist in this directory
- Check file names match exactly (case-sensitive on some systems)

### App Crashes on Startup

- Check backend port availability (default: 3007)
- Ensure Node.js is available in PATH (for development)
- Check console output in DevTools (Ctrl+Shift+I / Cmd+Option+I)

### Database Errors

- Database is stored in user data directory:
  - Windows: `%APPDATA%/PharmaPMS/data/pharmacy.db`
  - macOS: `~/Library/Application Support/PharmaPMS/data/pharmacy.db`
  - Linux: `~/.config/PharmaPMS/data/pharmacy.db`
