// Electron メインプロセス。
// ローカルサーバ (src/server.mjs) を子プロセスではなくこのプロセス内で起動し、
// BrowserWindow からそこを読む。アクセストークンはメインプロセス側に留まる。
import { app, BrowserWindow, Menu, shell, dialog } from 'electron';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { startServer } from '../src/server.mjs';
import { readConfig, writeConfig } from '../src/config.mjs';

const isMac = process.platform === 'darwin';
const DEFAULT_BOUNDS = { width: 600, height: 860 };

let mainWindow = null;
let serverUrl = null;
let httpServer = null;

// 多重起動を防ぐ。2つ目の起動は既存ウィンドウを前面に出すだけにする。
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function savedBounds() {
  const b = readConfig().window;
  if (!b || typeof b.width !== 'number' || typeof b.height !== 'number') return DEFAULT_BOUNDS;
  return b;
}

function persistBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  const { x, y, width, height } = mainWindow.getNormalBounds();
  writeConfig({ window: { x, y, width, height } });
}

function createWindow() {
  const b = savedBounds();
  mainWindow = new BrowserWindow({
    ...b,
    minWidth: 380,
    minHeight: 560,
    show: false, // 描画が済むまで出さない（白い画面のちらつきを避ける）
    backgroundColor: '#0f1115',
    title: 'Nature Remo',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 14, y: 16 } : undefined,
    icon: isMac ? undefined : join(fileURLToPath(new URL('../build/', import.meta.url)), 'icon.png'),
    webPreferences: {
      // ページ側に Node を一切渡さない。ページは HTTP 越しにしかバックエンドを触れない。
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // 外部リンクは既定ブラウザで開き、アプリ内に別ウィンドウを作らせない
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 自分のオリジン以外への遷移を禁止する
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!serverUrl || !url.startsWith(serverUrl)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  let saveTimer;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistBounds, 400);
  };
  mainWindow.on('resize', scheduleSave);
  mainWindow.on('move', scheduleSave);
  mainWindow.on('close', persistBounds);
  mainWindow.on('closed', () => { mainWindow = null; });

  // ページ側にウィンドウ装飾を伝える。macOS は hiddenInset で信号機ボタンが
  // コンテンツ上に重なるため、ヘッダーに逃げ幅とドラッグ領域を持たせる必要がある。
  const chrome = isMac ? 'hidden-inset' : 'frame';
  mainWindow.loadURL(`${serverUrl}?chrome=${chrome}`);
}

function buildMenu() {
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'ファイル',
      submenu: [
        {
          label: '再読み込み',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: '閉じる' } : { role: 'quit', label: '終了' },
      ],
    },
    { role: 'editMenu', label: '編集' },
    {
      label: '表示',
      submenu: [
        { role: 'resetZoom', label: '実際のサイズ' },
        { role: 'zoomIn', label: '拡大' },
        { role: 'zoomOut', label: '縮小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'フルスクリーン' },
        { role: 'toggleDevTools', label: '開発者ツール' },
      ],
    },
    {
      label: 'ヘルプ',
      submenu: [
        {
          label: 'Nature 非公式のソフトウェアです',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'このアプリについて',
              message: 'Nature Remo PC（非公式）',
              detail:
                'Nature 株式会社とは関係がなく、同社による承認・支援・保証を受けていません。\n' +
                '「Nature Remo」は同社の製品名です。公開されている Nature Cloud API を\n' +
                '利用する個人製作のクライアントです。\n\n' +
                'MIT License / https://github.com/naitsuku/nature-remo-pc',
              buttons: ['OK'],
            });
          },
        },
        { type: 'separator' },
        {
          label: 'アクセストークンを発行 (home.nature.global)',
          click: () => shell.openExternal('https://home.nature.global/'),
        },
        {
          label: 'Nature API ドキュメント',
          click: () => shell.openExternal('https://developer.nature.global/'),
        },
        {
          label: 'ソースコード (GitHub)',
          click: () => shell.openExternal('https://github.com/naitsuku/nature-remo-pc'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  try {
    // port 0 = OS に空きポートを割り当ててもらう（固定ポートの衝突を避ける）
    const started = await startServer({ port: 0 });
    httpServer = started.server;
    serverUrl = started.url;
  } catch (e) {
    dialog.showErrorBox('起動に失敗しました', `ローカルサーバを開始できませんでした。\n\n${e.message}`);
    app.quit();
    return;
  }
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});

app.on('before-quit', () => {
  httpServer?.close();
});
