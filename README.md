<a id="readme-top"></a>
<div align="center">

<a href="https://hmocoreinnovation.github.io/forma3dgsassets-devcon2027/"><img src="docs/media/banner.jpg" alt="From Site Video to Forma Assets: Connecting Gaussian Splats, BIM and AI" width="100%"></a>

**Walking a construction site with a camera captures reality in minutes—so why does turning that reality into tracked Forma Asset status updates still take hours of manual clicks?**

<a href="https://hmocoreinnovation.github.io/forma3dgsassets-devcon2027/"><img src="docs/media/readme/btn-site.png" alt="Open the landing page" height="44"></a>&nbsp;&nbsp;<a href="https://hmocoreinnovation.github.io/forma3dgsassets-devcon2027/#film"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/readme/btn-film-dark.png"><img src="docs/media/readme/btn-film-light.png" alt="Watch the class film" height="44"></picture></a>

[How it works](#how-it-works) · [Key code](#what-the-class-teaches) · [Design decisions](#design-decisions) · [Repository](#repository) · [References](#references)

</div>

<table align="center"><tr>
<td align="center" width="20%"><h3>3</h3><sub>LEARNING&nbsp;OBJECTIVES</sub></td>
<td align="center" width="20%"><h3>3</h3><sub>PROVEN&nbsp;IN&nbsp;CODE</sub></td>
<td align="center" width="20%"><h3>26</h3><sub>SOURCE&nbsp;FILES</sub></td>
<td align="center" width="20%"><h3>9,916</h3><sub>LINES&nbsp;OF&nbsp;CODE</sub></td>
<td align="center" width="20%"><h3>4</h3><sub>APS&nbsp;SERVICES</sub></td>
</tr></table>

## Overview

At Grupo Hermosillo, we built browser-native 3D Gaussian Splat streaming and live Construction Assets v1/v2 tracking inside our Core Innovation Hub. This repository shares both our shipped production Hub modules (2-legged ACC Docs signed-URL splat streaming, GPU-aware WebGL SplatViewer, IndexedDB caching, and Assets v1/v2 APIs) and our Development-stage AI vision-to-Asset reconciliation prototype—complete with confidence gating and human-in-the-loop review before any PATCH writes to Forma.

- **Speaker:** Josue Balderrama Macias — Core Innovation Lead, Grupo Hermosillo
- **Event:** Autodesk DevCon 2027, class proposal
- **Stack:** Node.js (ESM, Express), React + TypeScript + WebGL (3DGS SplatViewer & APS Viewer), Python 3 (AI anchor-to-asset reconciliation prototype), APS Construction Assets v1/v2 & Data Management APIs

## Demo

<a href="https://hmocoreinnovation.github.io/forma3dgsassets-devcon2027/#film"><img src="docs/media/poster.jpg" alt="Class film preview" width="100%"></a>

<sub>Class film, 1 min 43 s: live Core Innovation Hub 3D Gaussian Splat viewer streamed from ACC Docs, Construction Assets v1/v2 inspection, and the AI-assisted status reconciliation workflow. The full film plays on the [landing page](https://hmocoreinnovation.github.io/forma3dgsassets-devcon2027/#film).</sub>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## What the class teaches

| # | Learning objective | Evidence |
| :-: | --- | --- |
| 1 | Stream 3D Gaussian Splat datasets (.ply/.sog + scene.json) securely from ACC Docs into a GPU-aware browser viewer with ETag caching. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`visualization.js`](backend/routes/visualization.js) · [`visualizationAccService.js`](backend/services/visualizationAccService.js) · [`SplatViewer.tsx`](frontend/src/components/visualization/SplatViewer.tsx) · [`splatCache.ts`](frontend/src/lib/visualization/splatCache.ts) |
| 2 | Query and update Autodesk Forma Construction Assets v1/v2 with resilient metadata hydration and 3LO/2LO token management. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`assets.js`](backend/routes/assets.js) · [`Assets.tsx`](frontend/src/pages/Assets.tsx) · [`ThreeDGS.tsx`](frontend/src/pages/ThreeDGS.tsx) |
| 3 | Gate AI vision status proposals with confidence thresholds, dry-run diffing, and human review before dispatching PATCH /assets/v2. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`triage_and_reconcile.py`](prototype/triage_and_reconcile.py) · [`test_triage_and_reconcile.py`](prototype/test_triage_and_reconcile.py) |

Key code, from the files above:

<details>
<summary><b>2LO ACC Docs signed-URL streaming with strict path-traversal protection (SAFE_SEGMENT).</b> <code>visualizationAccService.js</code>, lines 22-36</summary>

```javascript
const SAFE_SEGMENT = /^[\p{L}\p{N} ._()\-·]{1,120}$/u;
const LIST_TTL_MS = 60 * 1000;
const listCache = new Map(); // folderUrn -> { at, entries }
const childCache = new Map(); // parentUrn/name -> { at, urn }

function requestJson(method, path, token) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { method, host: "developer.api.autodesk.com", path, headers: { Authorization: `Bearer ${token}` } },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let body = null;
```

[View lines 22-36 on GitHub](backend/services/visualizationAccService.js#L22-L36)

</details>
<details>
<summary><b>Resilient Construction Assets v1 metadata hydration (categories, status sets, custom attributes) via Promise.allSettled.</b> <code>assets.js</code>, lines 114-128</summary>

```javascript
        const [statusSetsRes, statusStepsRes, categoriesRes, customAttrsRes] = await Promise.allSettled([
            axios.get(`${APS_BASE_URL}/construction/assets/v1/projects/${cleanProjectId}/status-step-sets`, { headers: getHeaders(req) }),
            axios.get(`${APS_BASE_URL}/construction/assets/v1/projects/${cleanProjectId}/status-steps`, { headers: getHeaders(req) }),
            axios.get(`${APS_BASE_URL}/construction/assets/v1/projects/${cleanProjectId}/categories`, { headers: getHeaders(req) }),
            axios.get(`${APS_BASE_URL}/construction/assets/v1/projects/${cleanProjectId}/custom-attributes`, { headers: getHeaders(req) })
        ]);

        const statusMap = {};

        const addStepToMap = (step) => {
            if (!step || !step.id) return;
            const label = step.label || step.value || step.displayName || step.name || step.title;
            if (label && label !== step.id) {
                statusMap[step.id] = {
                    label: String(label),
```

[View lines 114-128 on GitHub](backend/routes/assets.js#L114-L128)

</details>
<details>
<summary><b>Development-stage dry-run & human-review reconciler gating PATCH /construction/assets/v2 updates.</b> <code>triage_and_reconcile.py</code>, lines 11-25</summary>

```python
def evaluate_3dgs_triage(fixture: dict, min_confidence: float = 0.85) -> dict:
    project_uuid = clean_project_id(fixture["project_id"])
    status_map = {s["id"]: s["label"] for s in fixture["v1_status_steps"]}
    cat_map = {c["id"]: c["name"] for c in fixture["v1_categories"]}
    cap_date = fixture["capture"]["capture_date"]

    committed_patches = []
    held_for_review = []
    accepted_by_asset = {}
    seen_assets = set()

    for anc in fixture.get("anchors", []):
        asset_id = anc["asset_id"]
        prop = anc["ai_proposal"]
        reasons = []
```

[View lines 11-25 on GitHub](prototype/triage_and_reconcile.py#L11-L25)

</details>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## How it works

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/diagram-dark.png"><img src="docs/media/diagram-light.png" alt="Architecture pipeline: Site Video Capture -> ACC Docs Streaming -> BIM + 3DGS Overlay -> AI Vision Triage -> Forma Assets v2" width="100%"></picture>

| APS / Autodesk API | Used for |
| --- | --- |
| Construction Assets API v1 & v2 | Hydrates categories, status steps, custom attributes, paginated assets, and PATCH status updates |
| Data Management API v1 | Lists Visualization folders and generates signed download URLs for .ply/.sog/.json assets |
| APS Viewer & Model Derivative | Renders federated BIM geometry alongside 3D Gaussian Splats and sequence timelines |
| Authentication API (OAuth 2.0 2LO & 3LO) | Automatic 3LO refresh with 2LO fallback for seamless viewer and asset access |

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Design decisions

- **Path-safe 2LO ACC streaming.** Only named folders under the configured Visualization root are served (`SAFE_SEGMENT`), preventing arbitrary URN proxying while letting every Hub user view splats. [`visualizationAccService.js`](backend/services/visualizationAccService.js)
- **GPU-aware splat quality & IndexedDB cache.** Detects integrated vs. discrete GPUs on the workstation and caches tip versions keyed by ACC `versionId` ETag so repeat visits load instantly. [`splatCache.ts`](frontend/src/lib/visualization/splatCache.ts)
- **Resilient Assets v1 metadata hydration.** Fetches categories, status-step-sets, status-steps, and custom-attributes via `Promise.allSettled` so partial project permissions never crash the Asset view. [`assets.js`](backend/routes/assets.js)
- **Human-in-the-loop confidence gating.** Low-confidence or occluded AI detections are held in a review queue and never auto-patched to Forma Assets v2. [`triage_and_reconcile.py`](prototype/triage_and_reconcile.py)

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Repository

<details>
<summary>File manifest (26 source files)</summary>

```text
backend/config.js
backend/routes/assets.js
backend/routes/visualization.js
backend/server.js
backend/services/aps.js
backend/services/firebase.js
backend/services/visualizationAccService.js
frontend/src/components/visualization/FormaSequenceViewer.tsx
frontend/src/components/visualization/GpuPreferenceBanner.tsx
frontend/src/components/visualization/SequenceViewer.tsx
frontend/src/components/visualization/SplatViewer.tsx
frontend/src/components/visualization/viewerChrome.tsx
frontend/src/lib/visualization/api.ts
frontend/src/lib/visualization/gpuProfile.ts
frontend/src/lib/visualization/sequence/liveApsSequence.ts
frontend/src/lib/visualization/sequence/sequenceData.ts
frontend/src/lib/visualization/sequence/sequenceShaders.ts
frontend/src/lib/visualization/sequence/sequenceStudio.ts
frontend/src/lib/visualization/splatCache.ts
frontend/src/lib/visualization/splatScene.ts
frontend/src/pages/Assets.tsx
frontend/src/pages/ThreeDGS.tsx
frontend/src/pages/VisualizationHub.tsx
prototype/test_triage_and_reconcile.py
prototype/triage_and_reconcile.py
test/assets_and_viz.test.mjs
```

</details>

| File | Language | Lines | Role |
| --- | --- | --: | --- |
| [`config.js`](backend/config.js) | JavaScript | 13 | Production module extracted from Core Innovation codebase. |
| [`assets.js`](backend/routes/assets.js) | JavaScript | 665 | Production APS Construction Assets v1/v2 router with 3LO refresh and 2LO fallback. |
| [`visualization.js`](backend/routes/visualization.js) | JavaScript | 213 | Production 3DGS dataset listing, ETag streaming, and workstation GPU detection. |
| [`server.js`](backend/server.js) | JavaScript | 57 | Production module extracted from Core Innovation codebase. |
| [`aps.js`](backend/services/aps.js) | JavaScript | 613 | Production module extracted from Core Innovation codebase. |
| [`firebase.js`](backend/services/firebase.js) | JavaScript | 81 | Production module extracted from Core Innovation codebase. |
| [`visualizationAccService.js`](backend/services/visualizationAccService.js) | JavaScript | 165 | Production 2LO ACC Docs signed-URL streamer with SAFE_SEGMENT path guard. |
| [`FormaSequenceViewer.tsx`](frontend/src/components/visualization/FormaSequenceViewer.tsx) | TypeScript | 1,446 | Production module extracted from Core Innovation codebase. |
| [`GpuPreferenceBanner.tsx`](frontend/src/components/visualization/GpuPreferenceBanner.tsx) | TypeScript | 72 | Production module extracted from Core Innovation codebase. |
| [`SequenceViewer.tsx`](frontend/src/components/visualization/SequenceViewer.tsx) | TypeScript | 747 | Production module extracted from Core Innovation codebase. |
| [`SplatViewer.tsx`](frontend/src/components/visualization/SplatViewer.tsx) | TypeScript | 862 | WebGL 3DGS renderer component. |
| [`viewerChrome.tsx`](frontend/src/components/visualization/viewerChrome.tsx) | TypeScript | 262 | Production module extracted from Core Innovation codebase. |
| [`api.ts`](frontend/src/lib/visualization/api.ts) | TypeScript | 103 | Production module extracted from Core Innovation codebase. |
| [`gpuProfile.ts`](frontend/src/lib/visualization/gpuProfile.ts) | TypeScript | 142 | Workstation GPU tier detection for adaptive splat budgets. |
| [`liveApsSequence.ts`](frontend/src/lib/visualization/sequence/liveApsSequence.ts) | TypeScript | 912 | Production module extracted from Core Innovation codebase. |
| [`sequenceData.ts`](frontend/src/lib/visualization/sequence/sequenceData.ts) | TypeScript | 268 | Production module extracted from Core Innovation codebase. |
| [`sequenceShaders.ts`](frontend/src/lib/visualization/sequence/sequenceShaders.ts) | TypeScript | 331 | Production module extracted from Core Innovation codebase. |
| [`sequenceStudio.ts`](frontend/src/lib/visualization/sequence/sequenceStudio.ts) | TypeScript | 669 | Production module extracted from Core Innovation codebase. |
| [`splatCache.ts`](frontend/src/lib/visualization/splatCache.ts) | TypeScript | 90 | IndexedDB binary cache keyed by ACC version ETag. |
| [`splatScene.ts`](frontend/src/lib/visualization/splatScene.ts) | TypeScript | 86 | Production module extracted from Core Innovation codebase. |
| [`Assets.tsx`](frontend/src/pages/Assets.tsx) | TypeScript | 1,153 | Production APS Viewer + Construction Assets v1/v2 management page. |
| [`ThreeDGS.tsx`](frontend/src/pages/ThreeDGS.tsx) | TypeScript | 706 | Production 3D Gaussian Splat viewer page in Core Innovation Hub. |
| [`VisualizationHub.tsx`](frontend/src/pages/VisualizationHub.tsx) | TypeScript | 83 | Production module extracted from Core Innovation codebase. |
| [`test_triage_and_reconcile.py`](prototype/test_triage_and_reconcile.py) | Python | 66 | Offline Python unit tests for AI triage & confidence gating. |
| [`triage_and_reconcile.py`](prototype/triage_and_reconcile.py) | Python | 83 | Development-stage AI vision triage & dry-run PATCH /assets/v2 reconciler. |
| [`assets_and_viz.test.mjs`](test/assets_and_viz.test.mjs) | JavaScript | 28 | Production module extracted from Core Innovation codebase. |

## Quick Start

```bash
npm install
cp .env.example .env
npm test
python -B -m unittest discover -s prototype -p "test_*.py" -v
npm start
```

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Screenshots

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/readme/fig-1.jpg" alt="Class 02 architecture overview slide" width="100%"><br><sub><b>Fig. 1</b> Connecting site video, 3D Gaussian Splats, BIM geometry, and Forma Construction Assets.</sub></td>
<td width="50%" valign="top"><img src="docs/media/readme/fig-2.jpg" alt="Class 02 live Hub screenshot showing 3DGS and Assets" width="100%"><br><sub><b>Fig. 2</b> Live Core Innovation Hub 3DGS Viewer & Construction Assets v1/v2 interface.</sub></td>
</tr>
</table>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## References

1. [Construction Assets API v1 & v2](https://aps.autodesk.com/en/docs/acc/v1/overview/field-guide/assets/), Autodesk Platform Services
2. [Data Management API v1 (ACC Docs)](https://aps.autodesk.com/en/docs/data/v2/developers_guide/overview/), Autodesk Platform Services
3. [APS Viewer Developer's Guide](https://aps.autodesk.com/en/docs/viewer/v7/developers_guide/overview/), Autodesk Platform Services
4. [3D Gaussian Splatting for Real-Time Radiance Field Rendering](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/), ACM Transactions on Graphics

## Related classes

<table><tr>
<td width="33%" valign="top"><a href="https://hmocoreinnovation.github.io/formagovernance-devcon2027/"><img src="docs/media/readme/related-gov.jpg" alt="Who Still Has Admin Access? Auditing 267 Forma Projects with APS" width="100%"></a><br><b><a href="https://hmocoreinnovation.github.io/formagovernance-devcon2027/">Who Still Has Admin Access? Auditing 267 Forma Projects with APS</a></b><br><sub><a href="https://github.com/hmocoreinnovation/formagovernance-devcon2027">Code on GitHub</a></sub></td>
<td width="33%" valign="top"><a href="https://hmocoreinnovation.github.io/revitpanelautomation-devcon2027/"><img src="docs/media/readme/related-revit.jpg" alt="372 Views in 29 Minutes: When Real Corners Broke Our Revit Add-In" width="100%"></a><br><b><a href="https://hmocoreinnovation.github.io/revitpanelautomation-devcon2027/">372 Views in 29 Minutes: When Real Corners Broke Our Revit Add-In</a></b><br><sub><a href="https://github.com/hmocoreinnovation/revitpanelautomation-devcon2027">Code on GitHub</a></sub></td>
<td width="33%" valign="top"><a href="https://formaspatialgraph-devcon2027.pages.dev"><img src="docs/media/readme/related-spatialgraph.jpg" alt="Spot Red Flags in Autodesk Forma with 2D and 3D Activity Embeddings" width="100%"></a><br><b><a href="https://formaspatialgraph-devcon2027.pages.dev">Spot Red Flags in Autodesk Forma with 2D and 3D Activity Embeddings</a></b><br><sub><a href="https://github.com/hmocoreinnovation/formasptialgraph-devcon2027">Code on GitHub</a></sub></td>
</tr></table>

## Notice

This repository supports a class proposal for Autodesk DevCon 2027. It holds real, sanitized production modules extracted from Grupo Hermosillo's Core Innovation Hub and Revit Add-In (`CoreTiltup`). Account, project, model, folder, and user identifiers are read from environment variables or replaced with placeholders; credentials are never stored in code.

© 2026 Grupo Hermosillo — Core Innovation. MIT License — see [LICENSE](LICENSE).
