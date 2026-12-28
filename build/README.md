# Building the portable Windows .exe (from Linux)

1. Clean copy: `git archive HEAD | tar -x -C /tmp/wb && cd /tmp/wb`
2. Windows deps: `npm install --os=win32 --cpu=x64 --ignore-scripts`, then delete the GPU/arm variants in `node_modules/@node-llama-cpp` (keep `win-x64`).
3. Tools elsewhere: `npm i electron-builder@26 resedit@2` (in a separate folder that also holds `after-pack.cjs`).
4. `npx electron-builder --win --x64 --projectDir /tmp/wb --config builder.json`, using a config with:
   asar false, npmRebuild false, win.target portable + zip, win.signAndEditExecutable false, afterPack = after-pack.cjs (sets the Claude icon/name with resedit, so no Wine is needed).
5. `gh release create <tag> dist/ClaudeAgent-portable.exe dist/ClaudeAgent-*-win.zip`

# Building the Mac app (from Linux, Apple Silicon)

1. Clean copy: `git archive HEAD | tar -x -C /tmp/mb/app && cd /tmp/mb/app`
2. Mac deps: `npm install --os=darwin --cpu=arm64 --ignore-scripts` (gets sherpa-onnx-darwin-arm64 and @node-llama-cpp/mac-arm64-metal)
3. `npx electron-builder --mac --arm64 --projectDir /tmp/mb/app --config builder-mac.json` with: asar false, npmRebuild false,
   mac.target zip/arm64, mac.identity null, extendInfo { LSUIElement: true, NSMicrophoneUsageDescription, NSCameraUsageDescription, NSAppleEventsUsageDescription }.
4. It is NOT signed (can't sign from Linux). On the Mac, after unzipping, once in Terminal:
   `xattr -cr "/Applications/Claude Agent.app" && codesign --force --deep -s - "/Applications/Claude Agent.app"`
5. Permissions on first run (System Settings > Privacy & Security): Microphone, Accessibility, Screen Recording, Automation (System Events, Spotify).

# Building the Windows INSTALLER (Coast-Setup.exe, from Linux, no Wine)

1. Clean copy + Windows deps as above (steps 1-2), and remove `src/ui/media/intro-4k.mp4` (the 4K film downloads on its own).
2. `npx electron-builder --win --x64 --projectDir <copy> --config build/builder-win.json` (afterPack = tools folder's after-pack.cjs).
   It builds `dist/win-unpacked/Coast Agent.exe`, then fails at the NSIS step ("wine ENOENT"): that's expected.
3. Our own one-click installer: copy `dist/win-unpacked` to `<inst>/app`, put `build/coast.nsi` + `src/icon.ico` in `<inst>`, then
   `NSISDIR=~/.cache/electron-builder/nsis-3.0.4.1/<id> <NSISDIR>/linux/makensis -V2 coast.nsi` (about 10 min, ~180 MB).
   Per user (no admin), %LOCALAPPDATA%\Programs\Coast Agent, Desktop + Start shortcuts, starts Coast, uninstaller in Apps
   (asks whether to delete %APPDATA%\claude-agent too).
4. `gh release create coast-<version> Coast-Setup.exe`
