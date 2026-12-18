<p align="center">
  <img src="docs/assets/paperdesk-banner.svg" alt="Paperdesk — a local PDF editor for Windows" width="100%">
</p>

<p align="center">
  Add a note. Drop in an image. Make your finishing touches.<br>
  <strong>Edit your PDFs in a quiet workspace that keeps your files on your computer.</strong>
</p>

<p align="center">
  <code>Windows 10 / 11</code> &nbsp; <code>Works offline</code> &nbsp; <code>English + Hebrew</code>
</p>

<p align="center">
  <a href="#get-started">Get started</a> &nbsp;·&nbsp;
  <a href="#features">Features</a> &nbsp;·&nbsp;
  <a href="#saving-your-work">Saving your work</a> &nbsp;·&nbsp;
  <a href="docs/user-guide.md">User guide</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

<p align="center">
  <img src="docs/assets/paperdesk-preview.png" alt="Paperdesk editing a sample project notes PDF, with page thumbnails, text formatting, and editing tools" width="100%">
</p>

## Get started

**You don't need to install Node.js, npm, or Git. The installer handles setup for you.**

1. **Download the installer.** Open [Install Paperdesk.cmd](https://github.com/Orcha44/Paperdesk/blob/main/Install%20Paperdesk.cmd) and use GitHub's **Download raw file** button.
2. **Choose a home for Paperdesk.** Put the installer in a new, writable folder, such as `C:\Users\YourName\Apps\Paperdesk`. The app installs directly into that folder.
3. **Double-click and wait.** Run **Install Paperdesk.cmd**. When setup finishes, open the **Paperdesk** shortcut on your desktop.

The installer is already configured to download the latest `main` from [Orcha44/Paperdesk](https://github.com/Orcha44/Paperdesk), prepare the app, and create your desktop shortcut. If a suitable Node.js installation isn't available, it downloads a private runtime into the app folder. Administrator access is not required.

**Requirements:** Windows 10 or 11 on x64 or ARM64, Windows PowerShell 5.1 (included with Windows), and a modern browser. Chrome or Edge opens the editor in its own window; other browsers use a normal tab. Internet is needed for installation and updates. **Editing works offline afterward.**

### Updating

Close all Paperdesk windows, then double-click **Update Paperdesk.cmd** in the app folder. It remembers your repository and installs the newest `main`.

The new version is built before the installed app is replaced. Download or build failures leave the previous version in place; replacement failures restore the previous application files. Updates replace managed application folders, so keep personal files outside those folders.

## Features

| Tool | What you can do |
| --- | --- |
| **Text** | Add and edit text with fonts, color, size, bold, italic, underline, and alignment. Use English or Hebrew with LTR and RTL controls. |
| **Images & drawing** | Add PNG, JPG, WebP, GIF, or BMP images, or draw freehand with adjustable pencil color and width. |
| **Copy area** | Drag a shape around part of a page, adjust its edges, then press Ctrl+C to create a movable, resizable image of the PDF and your edits. |
| **Shapes** | Place check marks, X marks, arrows, lines, rectangles, circles, triangles, and diamonds. Adjust outlines and fills. |
| **Layout** | Move, resize, rotate, duplicate, and layer added items. Select several at once, copy between pages, and enter precise dimensions. |
| **Pages & zoom** | Navigate with thumbnails, add blank A4 pages, remove pages, and zoom from 25% to 400%, including Ctrl + mouse wheel. |
| **Compression** | Compare Original, Low, Medium, and High compression with estimated export sizes. Optimize supported images while retaining existing PDF text and vectors. |
| **Save & return** | Export a PDF, save an editable `.paperdesk` project, and recover your latest workspace from the same browser. |

### Your first edit

1. Choose **Open PDF**, or drop a PDF into the window. You can also start with a blank page or reopen a `.paperdesk` project.
2. Pick a tool on the left. Add text, place an image, draw, or add a shape. Use **Select** to move and adjust your additions.
3. Choose **Export PDF** for a shareable document, or **Save project** to keep editing later.

See the [user guide](docs/user-guide.md) for the full editing reference, font options, selection controls, and compression details.

## Saving your work

| Option | Best for | What it keeps |
| --- | --- | --- |
| **Export PDF** | Sharing or printing | A normal PDF with your additions and chosen compression level. |
| **Save project** | Continuing later or moving to another PC | A `.paperdesk` file with the original PDF, images, and editable additions on every page. |
| **Automatic recovery** | Picking up where you left off | Your most recent workspace in this browser on this device. |

Existing PDF text and vectors are retained during export. Added text is rendered into the PDF as an image; it is no longer separately editable or searchable. Keep a **`.paperdesk` project** when you want to return to your edits.

Recovery holds one workspace per browser and origin. Opening another document replaces it, and clearing browser data removes it. Use **Save project** for a copy you can keep and move between devices.

## Private, local, and offline

PDF rendering, editing, and compression run on your computer. Your documents, images, and text are never uploaded by Paperdesk. The app includes its PDF rendering assets for offline use and uses the fonts installed on your PC.

The Windows launcher opens a browser app window and runs a small background server that listens only on `127.0.0.1`. Closing the last editor window stops that server automatically. You can also stop it with **Stop Paperdesk.cmd**.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Undo / redo | <kbd>Ctrl</kbd> + <kbd>Z</kbd> / <kbd>Ctrl</kbd> + <kbd>Y</kbd> |
| Copy / cut / paste added items | <kbd>Ctrl</kbd> + <kbd>C</kbd> / <kbd>X</kbd> / <kbd>V</kbd> |
| Copy a page area as a new image | <kbd>C</kbd>, drag, then <kbd>Ctrl</kbd> + <kbd>C</kbd> |
| Save editable project | <kbd>Ctrl</kbd> + <kbd>S</kbd> |
| Duplicate / select all added items | <kbd>Ctrl</kbd> + <kbd>D</kbd> / <kbd>Ctrl</kbd> + <kbd>A</kbd> |
| Select / text / pencil / delete area | <kbd>V</kbd> / <kbd>T</kbd> / <kbd>P</kbd> / <kbd>E</kbd> |
| Move an item / move farther | Arrow keys / <kbd>Shift</kbd> + arrow keys |
| Delete selected items | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |
| Zoom toward the pointer | <kbd>Ctrl</kbd> + mouse wheel |
| Finish editing / deselect | <kbd>Esc</kbd> |
| Show shortcuts | <kbd>?</kbd> |

<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> also redoes an edit. Text fields keep their normal editing shortcuts. Commands use physical letter keys, including with a Hebrew keyboard layout.

## Current scope

Paperdesk adds content over PDF pages. Editing the original PDF text, replacing original images, filling PDF forms, OCR, and password removal are outside its current scope. Unlock password-protected files before importing them.

**The Delete tool covers content visually; it does not permanently remove the underlying information.** It is not a secure redaction tool.

Imports are limited to **100 MB**. Very large PDFs can be slow because page previews are rendered locally. Compression savings depend on the document; PDFs with mostly text or already optimized images may shrink very little.

## Development

Built with **React**, **TypeScript**, **Vite**, **Fabric.js**, **PDF.js**, and **pdf-lib**.

For a source checkout, install **Node.js 24 or newer**, then run these commands from the project folder:

```powershell
npm.cmd ci --cache .npm-cache
npm.cmd run dev
```

For the production build and local server:

```powershell
npm.cmd run build
node scripts/server.mjs
```

Open `http://127.0.0.1:5173/` in your browser. Stop any existing Paperdesk server before starting a development server on the same port.

### Checks

| Command | Coverage |
| --- | --- |
| `npm.cmd test` | Browser integration tests for editing, Hebrew text, selection, shapes, saving, export, compression, recovery, and responsive layout. Requires Google Chrome. |
| `npm.cmd run test:local` | Window-close shutdown, reloads, multiple windows, saved-work recovery, and manual stopping. Run after building; requires Google Chrome. |
| `npm.cmd run test:installer` | Offline Windows installer checks, updates, shortcuts, private runtime setup, and failure recovery using temporary fixtures. |

Tests use generated sample files and isolated browser profiles. Installer test shortcuts stay in temporary folders.

<details>
<summary><strong>Publishing and installer configuration</strong></summary>

Publish the complete source project on a branch named **main**. Include `package-lock.json`, all four `.cmd` files, `scripts/`, `src/`, `public/`, and `docs/` (the guide and README images). The `.gitignore` excludes generated builds, dependencies, caches, the private runtime, and local installation state.

**Install Paperdesk.cmd** already points to the public repository, so users do not need to enter a URL:

```bat
set "PAPERDESK_REPOSITORY=https://github.com/Orcha44/Paperdesk"
```

Distribute that installer as a standalone file. Installed copies remember their original repository even when the installer is updated. Downloads use GitHub's `main` source archive; Git is not required on the user's PC. Use normal Git commands to update a developer checkout.

The build produces a static `dist/` folder with the PDF.js worker, fonts, CMaps, and WebAssembly assets. It can also be served from an HTTPS static host; browser recovery and font availability remain specific to each device and browser.

</details>

<details>
<summary><strong>Moving or removing Paperdesk</strong></summary>

Keep the app folder in the same location so the desktop shortcut continues to work. If you move it, run the installer in the new location to refresh the shortcut.

To remove Paperdesk, delete its folder and desktop shortcut. Documents saved elsewhere and browser recovery data remain.

</details>
