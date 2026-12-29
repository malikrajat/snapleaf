// Minimal Electron main used by scripts/visual-regression.mjs. It opens a
// fixed-size frameless window on a deterministic HTML fixture that reuses the
// real renderer stylesheet, so visual snapshots are stable on CI runners.
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const fixturePath = process.env.SNAPLEAF_VISUAL_FIXTURE;
if (!fixturePath) {
  console.error('SNAPLEAF_VISUAL_FIXTURE is required');
  app.exit(2);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 960,
    height: 640,
    useContentSize: true,
    show: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: '#000000',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      devTools: true
    }
  });
  win.setMenuBarVisibility(false);
  await win.loadFile(fixturePath);
});
