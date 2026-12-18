# Using Paperdesk

[Back to the project overview](../README.md)

A reference for editing, saving, and running Paperdesk. For installation, start with the [Windows setup instructions](../README.md#get-started).

## Opening and closing the editor

Open the **Paperdesk** desktop shortcut or double-click **Start Paperdesk.cmd** in the app folder. Paperdesk opens in its own maximized window using Google Chrome or Microsoft Edge. If neither browser is installed, it opens `http://127.0.0.1:5173/` in your default browser. The local server runs in the background and listens only on your PC's loopback address.

Closing the last editor window stops the server after about two seconds. Refreshing reconnects during that grace period; minimizing the window keeps it running. **Stop Paperdesk.cmd** stops the server manually. Multiple open editor windows share the same local server.

## Editing

- **Open PDF** imports a PDF or a `.paperdesk` project. You can also drag and drop a document or image into the window.
- **Text**: select the Text tool, then click the page. Type directly, double-click to edit later, or use the Content field in the settings panel.
- **Fonts**: Arial, Tahoma, Times New Roman, Georgia, Courier New, and David. Choose English/LTR or Hebrew/RTL, plus bold, italic, underline, alignment, size, and color. Font availability follows the fonts installed on the PC; the browser supplies a fallback for missing fonts or glyphs.
- **Images**: add PNG, JPG, WebP, GIF, or BMP. Animated formats use their first frame.
- **Copy area** lets you reuse part of a PDF or blank page, including any edits in the selection.
  1. Choose **Copy area** or press **C**. Pick Rectangle, Circle, Triangle, or Diamond.
  2. Drag across the page in any direction. Drag an edge or corner handle to resize the selection, drag inside it to move it, or enter exact values under **Position & size**. You can change shapes before copying. Press **Esc** to cancel.
  3. Press **Ctrl+C** or click **Copy selection**. Paperdesk creates one movable, resizable item at the selected area’s size, including any edits. The original stays in place. Anything outside the shape is transparent.
  4. To make another copy, press **Ctrl+V** on this page or another page in Paperdesk.
- **Pencil**: choose a color and stroke width, then draw. Each stroke is a separate editable item.
- **Delete**: drag across an area to cover it with a solid, borderless rectangle. The default color is white; use the Delete color picker to match another background. Use Select to move, resize, rotate, recolor, or remove a delete area, and undo/redo as usual. Delete areas export as PDF fills without the dark edges that can appear around raster pencil strokes. This covers original content; it does not remove the underlying content from the PDF.
- **Shapes**: open the Shapes tool to add a check mark, X mark, rectangle, circle, triangle, diamond, arrow, or line. Change its color and stroke width, and optionally fill closed shapes. Each shape remains editable in a saved project.
- **Select**: click added text, an image, a shape, or a pencil stroke to move it. Corner handles always scale proportionally without holding Ctrl or Shift; the handle above the item rotates. The settings panel also has exact position, size, rotation, and opacity fields. Width and height fields can still be set independently.
- Hold Shift and click for multiple selection. Use Duplicate, Bring to front, Send to back, or Delete as needed.
- **Copy / cut / paste**: select an added item, then use Ctrl+C or Ctrl+X and Ctrl+V. Cut removes the original immediately. Each paste places an editable copy 20 points farther down and right, and selects it. Multiple selections keep their relative positions and formatting; you can paste onto another page in the same workspace. The asset clipboard lasts for the current editor session. When editing text, these shortcuts keep their normal text behavior.
- Add blank A4 pages, navigate with thumbnails, remove pages, and zoom or fit the page.
- **Zoom**: use the Zoom in / Zoom out buttons above the page, choose a percentage, or hold Ctrl and scroll the mouse wheel (up to zoom in, down to zoom out). Wheel zoom follows the pointer over the page. The controls stay visible while scrolling. Fit page returns the whole page to view. Zoom ranges from 25% to 400% and does not change your document or font sizes.
- **Compress** shows an estimated size and percentage reduction for each level. Choose a level, then use **Export PDF**. The estimates sample embedded images and update after edits. Your project and local recovery remember your selection.
  - **Original** keeps the original quality. An untouched imported PDF downloads byte for byte.
  - **Low** favors image quality. Try **Medium** for scanned documents with small print or handwriting. **High** makes smaller files with softer images.
  - Compression runs locally and keeps existing PDF text, vectors, page rotation, and crop boxes. Paperdesk can recompress scans with embedded RGB color profiles while retaining those profiles. It leaves unsupported images untouched. Text-heavy or already compact PDFs may barely shrink. Compression never increases the exported file size.

## Save your work

**Export PDF** downloads a normal PDF using the selected compression level (Original by default). Existing PDF text and vectors remain intact. Use **Original** to preserve scan detail. Other compression levels may resize or recompress images.

For new selections from the original PDF, Paperdesk uses the source page directly during export. This preserves the scan resolution and vector edges regardless of the zoom you used to copy. Keep the source page in the document. Copies that include edits or annotations, copies with reduced opacity, and copies whose source page is unavailable use their saved image instead. To upgrade an older image-only copy, select the area again on the original PDF.

Delete areas are saved as borderless PDF fills. Added text, drawings, and shapes are flattened into transparent image layers at up to 216 dpi, which preserves Hebrew shaping, local fonts, and layer order. Added text is not searchable or separately editable in the exported PDF. Saving a project always retains the original source and editable additions at their original quality.

**Save project** downloads a `.paperdesk` file containing the original PDF, embedded images, and editable items on every page. Reopen this file through Open PDF to continue editing. Keep a project file if you want to move work to another browser or PC.

The latest workspace is also saved automatically in this browser's IndexedDB after edits. The status near the document name shows whether this succeeded. It is one recovery workspace per browser and origin; opening another document replaces it. Browser data clearing removes recovery. Undo/redo keeps up to 80 editing states for the current session and resets when opening a document or refreshing.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Undo / redo | Ctrl+Z / Ctrl+Y (also Ctrl+Shift+Z) |
| Copy / cut / paste selected items | Ctrl+C / Ctrl+X / Ctrl+V |
| Copy a page area as a new image | C, drag, then Ctrl+C |
| Zoom in / out | Ctrl+mouse wheel |
| Save editable project | Ctrl+S |
| Duplicate / select all added items | Ctrl+D / Ctrl+A |
| Select / Text / Pencil / Delete tool | V / T / P / E |
| Move an item | Arrow keys (hold Shift for 10-point steps) |
| Delete selection | Delete or Backspace |
| Finish text editing / deselect | Escape |
| Show shortcuts | ? |

Text fields keep their normal keyboard behavior. Document undo/redo also works while a size, rotation, or other property control has focus. Command shortcuts use physical letter keys, including with a Hebrew keyboard layout. On macOS, Command works in place of Ctrl.

## Scope

This editor adds items over PDF pages. It does not directly edit existing PDF text or replace existing images, edit PDF forms, perform OCR, remove passwords, or provide secure redaction. The Compress option optimizes supported embedded images during export. Password-protected PDFs must be unlocked before import. Files are limited to 100 MB. Very large PDFs may be slow because all page previews are rendered locally.

## Updates and removal

Close all Paperdesk windows, then double-click **Update Paperdesk.cmd**. The updater remembers the public repository URL and downloads the latest `main`. It builds the downloaded version before replacing the installed application. Application folders are managed by the installer; changes to those files are replaced during updates. Keep personal files outside those folders.

The desktop shortcut points to the installed folder. Keep that folder in the same location; if you move it, run the installer from the new location to refresh the shortcut.

To remove Paperdesk, delete its app folder and desktop shortcut. Documents saved elsewhere and browser recovery data remain. Clearing the browser's site data removes recovery data.
