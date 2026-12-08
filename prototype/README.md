# 3DGS + Forma Model + AI-Assisted Asset Triage — Instructional Prototype

> **Disclosure:** Sanitized offline instructional prototype illustrating:
> 1. 2-legged (2LO) ACC Docs dataset streaming pattern from Core Innovation Hub v1.8.2 (`visualizationAccService.js` & `routes/visualization.js`: folder-name resolution under a fixed `VISUALIZATION_ACC` root + short-lived OSS `signeds3download` URLs so raw storage IDs never leave the backend).
> 2. Co-registered 3DGS-to-APS Viewer anchor schema (`capture_id`, `capture_date`, `xyz`, `model_external_id`, `project_id`, `asset_id`).
> 3. Human-in-the-loop Vision-LLM triage guard (proposes category & state, **blocks** auto-PATCH on occluded/low-confidence bays, preserves `capture_date` vs `asset_updated_at`).
> 4. Deterministic Forma Assets v1/v2 cutoff reconciliation matching Grupo Hermosillo's `routes/assets.js`.

## Run Offline (Python 3.10+)
```bash
python triage_and_reconcile.py
python -m unittest test_triage_and_reconcile.py -v
```
