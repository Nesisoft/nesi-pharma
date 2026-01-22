# Build Resources

This directory contains resources used by electron-builder to package the application.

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

## Creating Icons

You can use tools like:
- [electron-icon-builder](https://www.npmjs.com/package/electron-icon-builder)
- [IconMaker](https://iconmaker.app/)
- GIMP or Photoshop for manual creation

### Using electron-icon-builder

1. Create a high-resolution PNG (1024x1024) named `icon.png`
2. Install the tool: `npm install -g electron-icon-builder`
3. Run: `electron-icon-builder --input=icon.png --output=./build`

This will generate all required icon formats automatically.
