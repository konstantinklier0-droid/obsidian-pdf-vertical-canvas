"use strict";

const obsidian = require("obsidian");

const DEFAULT_SETTINGS = {
  renderScale: 2,        // 1 = standard, 2 = sharper, 3 = very sharp/slow
  imageFolder: "Canvas Imports",
  pageGap: 40,           // pixels of vertical space between pages
  nodeWidth: 800,        // width of each page node on the canvas
  noteWidth: 400,        // width of optional notes text box
  noteGap: 40,           // horizontal gap between page and its notes box
};

class PdfVerticalCanvasPlugin extends obsidian.Plugin {
  async onload() {
    await this.loadSettings();

    this.addCommand({
      id: "import-pdf-vertical-from-vault",
      name: "Import PDF as vertical column (from vault)",
      callback: () => this.runImportFromVault(),
    });

    this.addCommand({
      id: "import-pdf-vertical-from-system",
      name: "Import PDF as vertical column (from system)",
      callback: () => this.runImportFromSystem(),
    });

    this.addSettingTab(new PdfVerticalCanvasSettingTab(this.app, this));

    // Best-effort: warm pdf.js up in the background so the first import is fast.
    this.app.workspace.onLayoutReady(() => {
      this.getPdfJs().catch(() => {
        /* warmup failure is non-fatal; the command will retry on demand */
      });
    });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  // ---------- Entry points ----------

  async runImportFromVault() {
    const canvasView = this.getActiveCanvasView();
    if (!canvasView) return;

    new PdfPickerModal(this.app, async (file) => {
      const opts = await this.askImportOptions();
      if (!opts) return; // cancelled
      const buf = await this.app.vault.readBinary(file);
      await this.importPdf(canvasView, buf, file.basename, opts);
    }).open();
  }

  async runImportFromSystem() {
    const canvasView = this.getActiveCanvasView();
    if (!canvasView) return;

    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf";
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const opts = await this.askImportOptions();
      if (!opts) return; // cancelled
      const buf = await f.arrayBuffer();
      const baseName = f.name.replace(/\.pdf$/i, "");
      await this.importPdf(canvasView, buf, baseName, opts);
    };
    input.click();
  }

  askImportOptions() {
    return new Promise((resolve) => {
      new ImportOptionsModal(this.app, resolve).open();
    });
  }

  getActiveCanvasView() {
    const view = this.app.workspace.getActiveViewOfType(obsidian.ItemView);
    if (!view || view.getViewType() !== "canvas") {
      new obsidian.Notice("Open a Canvas file first.");
      return null;
    }
    return view;
  }

  // ---------- Core import ----------

  async importPdf(canvasView, arrayBuffer, baseName, opts) {
    const invert = !!(opts && opts.invert);
    const withNotes = !!(opts && opts.notes);
    const notice = new obsidian.Notice(
      invert ? "Rendering PDF (inverted)…" : "Rendering PDF…",
      0
    );
    try {
      const pdfjs = await this.getPdfJs();
      // Run pdf.js on the main thread — Obsidian doesn't expose a worker URL
      // and configuring one inside a plugin sandbox is brittle.
      try {
        if (pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = "";
        }
      } catch (_) {}
      const pdf = await pdfjs.getDocument({
        data: arrayBuffer,
        disableWorker: true,
        isEvalSupported: false,
      }).promise;
      const numPages = pdf.numPages;

      await this.ensureFolder(this.settings.imageFolder);

      const canvas = canvasView.canvas;
      // Place column near current viewport center if possible
      const start = this.computeStartPosition(canvas, this.settings.nodeWidth);
      let cursorY = start.y;
      const x = start.x;

      const safeBase = this.sanitizeFileName(baseName);
      // Per-PDF subfolder, e.g. "Canvas Imports/MyDeck"
      const pdfFolder = `${this.settings.imageFolder}/${safeBase}`;
      await this.ensureFolder(pdfFolder);

      // Inverted variants are cached under a different filename so both
      // versions can coexist in the same folder.
      const variantSuffix = invert ? "-inv" : "";

      const newNodes = [];
      let renderedCount = 0;
      let reusedCount = 0;

      for (let i = 1; i <= numPages; i++) {
        const imgPath = `${pdfFolder}/page-${String(i).padStart(3, "0")}${variantSuffix}.png`;
        const existing = this.app.vault.getAbstractFileByPath(imgPath);

        let tFile;
        let nodeW = this.settings.nodeWidth;
        let nodeH;

        if (existing && existing instanceof obsidian.TFile) {
          // Reuse: read aspect ratio from the existing PNG
          notice.setMessage(`Page ${i} / ${numPages} (cached)…`);
          tFile = existing;
          const dims = await this.readImageDimensions(existing);
          const aspect = dims.height / dims.width;
          nodeH = Math.max(50, Math.round(nodeW * aspect));
          reusedCount++;
        } else {
          // Render fresh
          notice.setMessage(
            `Rendering page ${i} / ${numPages}${invert ? " (inverted)" : ""}…`
          );
          const page = await pdf.getPage(i);
          const viewport = page.getViewport({ scale: this.settings.renderScale });

          const off = document.createElement("canvas");
          off.width = viewport.width;
          off.height = viewport.height;
          const ctx = off.getContext("2d");
          await page.render({
            canvasContext: ctx,
            viewport,
          }).promise;

          if (invert) {
            this.invertCanvasPixels(ctx, off.width, off.height);
          }

          const blob = await new Promise((res) => off.toBlob(res, "image/png"));
          const arr = new Uint8Array(await blob.arrayBuffer());
          tFile = await this.app.vault.createBinary(imgPath, arr);

          const aspect = viewport.height / viewport.width;
          nodeH = Math.max(50, Math.round(nodeW * aspect));
          renderedCount++;
        }

        newNodes.push({
          id: this.makeId(),
          type: "file",
          file: tFile.path,
          x: Math.round(x),
          y: Math.round(cursorY),
          width: nodeW,
          height: nodeH,
        });

        if (withNotes) {
          newNodes.push({
            id: this.makeId(),
            type: "text",
            text: "",
            x: Math.round(x + nodeW + this.settings.noteGap),
            y: Math.round(cursorY),
            width: this.settings.noteWidth,
            height: nodeH,
          });
        }

        cursorY += nodeH + this.settings.pageGap;
      }

      // Merge with existing canvas data and reload
      const existingData = canvas.getData ? canvas.getData() : { nodes: [], edges: [] };
      const merged = {
        nodes: [...(existingData.nodes || []), ...newNodes],
        edges: [...(existingData.edges || [])],
      };
      if (canvas.importData) {
        canvas.importData(merged);
      } else {
        // Fallback: write the .canvas file directly
        const file = canvasView.file;
        await this.app.vault.modify(file, JSON.stringify(merged, null, 2));
      }

      canvas.requestSave();
      notice.hide();
      const parts = [];
      if (renderedCount) parts.push(`${renderedCount} rendered`);
      if (reusedCount) parts.push(`${reusedCount} reused`);
      new obsidian.Notice(`Imported ${numPages} pages (${parts.join(", ")}).`);
    } catch (e) {
      console.error(e);
      notice.hide();
      new obsidian.Notice(`Import failed: ${e.message || e}`);
    }
  }

  // ---------- Helpers ----------

  async getPdfJs() {
    // 1. Most builds: window.pdfjsLib (once any PDF has been opened or another
    //    plugin has touched it).
    let pdfjs = this.findPdfJsOnWindow();
    if (pdfjs) return pdfjs;

    // 2. Try requiring it — works in many Obsidian builds because pdfjs-dist
    //    is bundled inside app.asar.
    try {
      // eslint-disable-next-line no-undef
      const mod = require("pdfjs-dist");
      if (mod && mod.getDocument) return mod;
    } catch (_) {}
    try {
      // eslint-disable-next-line no-undef
      const mod = require("pdfjs-dist/build/pdf.js");
      if (mod && mod.getDocument) return mod;
    } catch (_) {}

    // 3. Force-load Obsidian's bundled pdf.js by asking it to embed any PDF
    //    in the vault. The embed creates a PDFView, which imports pdfjs and
    //    publishes it on window.pdfjsLib.
    const anyPdf = this.app.vault
      .getFiles()
      .find((f) => f.extension === "pdf");
    if (anyPdf) {
      const previousLeaf = this.app.workspace.activeLeaf;
      const tmpLeaf = this.app.workspace.getLeaf("tab");
      try {
        await tmpLeaf.openFile(anyPdf, { active: false });
        // Wait up to 3 seconds (60 * 50ms) for pdf.js to register globally.
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 50));
          pdfjs = this.findPdfJsOnWindow();
          if (pdfjs) break;
        }
      } finally {
        try { tmpLeaf.detach(); } catch (_) {}
        // Restore focus to wherever the user was
        if (previousLeaf) {
          try { this.app.workspace.setActiveLeaf(previousLeaf); } catch (_) {}
        }
      }
      if (pdfjs) return pdfjs;
    }

    throw new Error(
      "pdf.js not available. Try opening any PDF in Obsidian once, then run the import again."
    );
  }

  findPdfJsOnWindow() {
    const w = window;
    const candidates = [
      w.pdfjsLib,
      w.pdfjs,
      w.PDFJS,
      w.app && w.app.pdfjs,
    ];
    for (const c of candidates) {
      if (c && typeof c.getDocument === "function") return c;
    }
    return null;
  }

  computeStartPosition(canvas, nodeWidth) {
    // Strategy 1: ask Canvas for the viewport center directly
    try {
      if (typeof canvas.posCenter === "function") {
        const c = canvas.posCenter();
        if (c && isFinite(c.x) && isFinite(c.y)) {
          return { x: c.x - nodeWidth / 2, y: c.y - 200 };
        }
      }
    } catch (_) {}

    // Strategy 2: read the canvas-wrapper DOM rect and convert to canvas coords
    try {
      const wrapper = canvas.wrapperEl || canvas.containerEl;
      const rect = wrapper && wrapper.getBoundingClientRect();
      const tx = canvas.tx ?? canvas.x ?? 0;
      const ty = canvas.ty ?? canvas.y ?? 0;
      const tz = canvas.tZoom ?? canvas.zoom ?? 1;
      if (rect && isFinite(tx) && isFinite(ty) && isFinite(tz) && tz !== 0) {
        // Center of viewport in canvas coordinates
        const cx = (rect.width / 2 - tx) / tz;
        const cy = (rect.height / 2 - ty) / tz;
        return { x: cx - nodeWidth / 2, y: cy - 200 };
      }
    } catch (_) {}

    // Strategy 3: place to the right of all existing nodes so we never land
    // on top of existing content.
    try {
      const data = canvas.getData ? canvas.getData() : null;
      const nodes = (data && data.nodes) || [];
      if (nodes.length > 0) {
        let maxRight = -Infinity;
        for (const n of nodes) {
          const r = (n.x || 0) + (n.width || 0);
          if (r > maxRight) maxRight = r;
        }
        return { x: maxRight + 100, y: 0 };
      }
    } catch (_) {}

    return { x: 0, y: 0 };
  }

  async ensureFolder(path) {
    if (!path) return;
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing) return;
    try {
      await this.app.vault.createFolder(path);
    } catch (_) {
      // already exists or invalid — ignore
    }
  }

  invertCanvasPixels(ctx, w, h) {
    // Invert RGB but leave alpha alone. Skip nothing — pdf.js renders to a
    // fully opaque canvas so this just flips white<->black and shifts everything
    // else.
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = 255 - d[i];
      d[i + 1] = 255 - d[i + 1];
      d[i + 2] = 255 - d[i + 2];
    }
    ctx.putImageData(img, 0, 0);
  }

  async readImageDimensions(tFile) {
    // Read the binary file and decode just enough to get width/height.
    // We use an Image element with an object URL — works for PNG/JPG.
    const buf = await this.app.vault.readBinary(tFile);
    const blob = new Blob([buf], { type: "image/png" });
    const url = URL.createObjectURL(blob);
    try {
      const dims = await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res({ width: img.naturalWidth, height: img.naturalHeight });
        img.onerror = rej;
        img.src = url;
      });
      return dims;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  sanitizeFileName(name) {
    return (name || "pdf").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
  }

  makeId() {
    // 16-hex-char id, same shape Obsidian Canvas uses
    let id = "";
    const chars = "0123456789abcdef";
    for (let i = 0; i < 16; i++) {
      id += chars[Math.floor(Math.random() * 16)];
    }
    return id;
  }
}

// ---------- Modal: ask import options (invert + notes) ----------

class ImportOptionsModal extends obsidian.Modal {
  constructor(app, onResolve) {
    super(app);
    this.onResolve = onResolve;
    this.resolved = false;
    this.invert = false;
    this.notes = false;
  }

  onOpen() {
    const { contentEl, titleEl } = this;
    titleEl.setText("Import PDF");

    contentEl.createEl("p", {
      text: "Choose how to import this PDF:",
    });

    // Invert toggle
    const invertRow = contentEl.createDiv();
    invertRow.style.display = "flex";
    invertRow.style.alignItems = "center";
    invertRow.style.gap = "8px";
    invertRow.style.margin = "12px 0";
    const invertCb = invertRow.createEl("input", { type: "checkbox" });
    invertCb.id = "pvc-invert";
    invertCb.onchange = () => { this.invert = invertCb.checked; };
    const invertLbl = invertRow.createEl("label", {
      text: "Invert page colors (for dark mode reading)",
    });
    invertLbl.setAttr("for", "pvc-invert");

    // Notes toggle
    const notesRow = contentEl.createDiv();
    notesRow.style.display = "flex";
    notesRow.style.alignItems = "center";
    notesRow.style.gap = "8px";
    notesRow.style.margin = "12px 0";
    const notesCb = notesRow.createEl("input", { type: "checkbox" });
    notesCb.id = "pvc-notes";
    notesCb.onchange = () => { this.notes = notesCb.checked; };
    const notesLbl = notesRow.createEl("label", {
      text: "Add a text box next to each page (for notes)",
    });
    notesLbl.setAttr("for", "pvc-notes");

    // Buttons
    const btnRow = contentEl.createDiv();
    btnRow.style.display = "flex";
    btnRow.style.gap = "8px";
    btnRow.style.justifyContent = "flex-end";
    btnRow.style.marginTop = "16px";

    const cancelBtn = btnRow.createEl("button", { text: "Cancel" });
    const importBtn = btnRow.createEl("button", { text: "Import" });
    importBtn.classList.add("mod-cta");

    cancelBtn.onclick = () => this.resolve(null);
    importBtn.onclick = () => this.resolve({ invert: this.invert, notes: this.notes });

    this.scope.register([], "Enter", () =>
      this.resolve({ invert: this.invert, notes: this.notes })
    );
    this.scope.register([], "Escape", () => this.resolve(null));
  }

  resolve(value) {
    if (this.resolved) return;
    this.resolved = true;
    this.onResolve(value);
    this.close();
  }

  onClose() {
    if (!this.resolved) this.onResolve(null);
    this.contentEl.empty();
  }
}

// ---------- Modal: pick PDF from vault ----------

class PdfPickerModal extends obsidian.FuzzySuggestModal {
  constructor(app, onChoose) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder("Pick a PDF from your vault…");
  }
  getItems() {
    return this.app.vault.getFiles().filter((f) => f.extension === "pdf");
  }
  getItemText(f) {
    return f.path;
  }
  onChooseItem(f) {
    this.onChoose(f);
  }
}

// ---------- Settings tab ----------

class PdfVerticalCanvasSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new obsidian.Setting(containerEl)
      .setName("Render scale")
      .setDesc("Higher = sharper but slower and bigger files. 1 = standard, 2 = sharp, 3 = very sharp.")
      .addSlider((s) =>
        s.setLimits(1, 4, 0.5)
          .setValue(this.plugin.settings.renderScale)
          .setDynamicTooltip()
          .onChange(async (v) => {
            this.plugin.settings.renderScale = v;
            await this.plugin.saveSettings();
          })
      );

    new obsidian.Setting(containerEl)
      .setName("Image folder")
      .setDesc("Folder inside your vault where rendered page images are stored.")
      .addText((t) =>
        t.setValue(this.plugin.settings.imageFolder).onChange(async (v) => {
          this.plugin.settings.imageFolder = v.trim() || "Canvas Imports";
          await this.plugin.saveSettings();
        })
      );

    new obsidian.Setting(containerEl)
      .setName("Page width on canvas (px)")
      .setDesc("Width applied to every page node. Height is computed from the PDF aspect ratio.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.nodeWidth)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n > 50) {
            this.plugin.settings.nodeWidth = n;
            await this.plugin.saveSettings();
          }
        })
      );

    new obsidian.Setting(containerEl)
      .setName("Gap between pages (px)")
      .setDesc("Vertical space between page nodes.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.pageGap)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n >= 0) {
            this.plugin.settings.pageGap = n;
            await this.plugin.saveSettings();
          }
        })
      );

    new obsidian.Setting(containerEl)
      .setName("Notes box width (px)")
      .setDesc("Width of the optional text box placed next to each page.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.noteWidth)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n > 50) {
            this.plugin.settings.noteWidth = n;
            await this.plugin.saveSettings();
          }
        })
      );

    new obsidian.Setting(containerEl)
      .setName("Gap between page and notes (px)")
      .setDesc("Horizontal space between a page and its notes box.")
      .addText((t) =>
        t.setValue(String(this.plugin.settings.noteGap)).onChange(async (v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n >= 0) {
            this.plugin.settings.noteGap = n;
            await this.plugin.saveSettings();
          }
        })
      );
  }
}

module.exports = PdfVerticalCanvasPlugin;
