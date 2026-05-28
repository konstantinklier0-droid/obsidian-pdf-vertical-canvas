# PDF Vertical Canvas

Custom Obsidian plugin that imports a PDF into the active Canvas with every page rendered as an image and stacked top-to-bottom in a single column.

## Install

1. In your vault, open the folder `.obsidian/plugins/`. Create it if it doesn't exist.
2. Inside `plugins/`, create a folder named `pdf-vertical-canvas`.
3. Copy `main.js`, `manifest.json`, and `styles.css` from this zip into that folder.
4. Restart Obsidian (or reload with Ctrl/Cmd+R).
5. Settings → Community plugins → enable **PDF Vertical Canvas**.
   - If "Restricted mode" is on, turn it off first.

## Use

1. Open or create a Canvas file.
2. Open the command palette (Ctrl/Cmd+P).
3. Run one of:
   - `PDF Vertical Canvas: Import PDF as vertical column (from vault)`
   - `PDF Vertical Canvas: Import PDF as vertical column (from system)`

Each page is rendered to PNG, saved into the configured folder, and added to the Canvas as a file node. Nodes are placed in a single vertical column, top-to-bottom.

## Settings

- **Render scale** — 1 (fast) to 4 (very sharp).
- **Image folder** — where rendered PNGs go in your vault. Default: `Canvas Imports`.
- **Page width on canvas** — node width in px. Height auto-fits the PDF aspect ratio.
- **Gap between pages** — vertical space between nodes.

## Notes

- Desktop only.
- Pages are images, not live PDFs (so no in-page text selection).
- Re-running on the same PDF reuses cached page images.

## Auto-updates via GitHub + BRAT

This plugin can auto-update through [BRAT](https://github.com/TfTHacker/obsidian42-brat).

### One-time repo setup

1. Create a **public** GitHub repo, e.g. `obsidian-pdf-vertical-canvas`.
2. From this folder:
   ```bash
   git init
   git add main.js manifest.json styles.css versions.json README.md release.sh .gitignore
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/obsidian-pdf-vertical-canvas.git
   git push -u origin main
   ```
3. Publish the first release (see below).
4. In Obsidian: install **BRAT** from Community Plugins, then BRAT settings →
   "Add Beta Plugin" → paste `YOUR_USERNAME/obsidian-pdf-vertical-canvas`.

### Publishing a release

Requires the GitHub CLI (`gh`), authenticated once via `gh auth login`.

```bash
./release.sh 1.0.8     # bumps manifest to 1.0.8, then tags + releases
# or
./release.sh           # releases whatever version manifest.json already has
```

The script syncs `versions.json`, commits, creates a git tag that matches the
manifest version exactly (Obsidian requires this — no `v` prefix), and uploads
`main.js`, `manifest.json`, and `styles.css` as release assets. BRAT detects the
new release automatically (or hit "Check for updates" in BRAT settings).

### Manual release (if you don't want to use the script)

1. Set the same version in `manifest.json` and add it to `versions.json`.
2. Commit and push.
3. On GitHub: Releases → Create new release → tag = the exact version (e.g.
   `1.0.8`, no `v`) → attach `main.js`, `manifest.json`, `styles.css` → publish.

