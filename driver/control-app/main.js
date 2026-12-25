const { app, BrowserWindow } = require("electron");
app.setPath("userData", "C:\\bct\\control\\profile");
app.whenReady().then(() => new BrowserWindow({ width: 560, height: 940 }).loadURL("http://127.0.0.1:47811/sortable.html"));
