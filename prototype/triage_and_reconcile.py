import json, os, re

UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)

def clean_project_id(raw_id: str) -> str:
    clean = raw_id[2:] if raw_id.startswith("b.") else raw_id
    if not UUID_RE.match(clean):
        raise ValueError(f"Invalid ACC/Forma project UUID: {raw_id}")
    return clean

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
        if asset_id in seen_assets:
            reasons.append("Duplicate asset_id in capture batch")
        seen_assets.add(asset_id)
        if prop["occluded"]:
            reasons.append("Occluded in 3DGS capture")
        if prop["confidence"] < min_confidence:
            reasons.append(f"Confidence {prop['confidence']:.2f} below {min_confidence:.2f}")
        if not anc["human_confirmed"]:
            reasons.append("Awaiting mandatory human confirmation before PATCH")
        if prop.get("category_id") not in cat_map:
            reasons.append(f"Unknown category_id: {prop.get('category_id')}")
        if prop.get("status_id") not in status_map:
            reasons.append(f"Unknown status_id: {prop.get('status_id')}")

        if reasons:
            held_for_review.append({
                "asset_id": asset_id,
                "piece_mark": anc["piece_mark"],
                "capture_date": cap_date,
                "asset_updated_at": anc["asset_updated_at"],
                "reasons": reasons
            })
        else:
            patch = {
                "endpoint": f"PATCH /construction/assets/v2/projects/{project_uuid}/assets/{asset_id}",
                "piece_mark": anc["piece_mark"],
                "category": cat_map[prop["category_id"]],
                "status_label": status_map[prop["status_id"]],
                "capture_date": cap_date,
                "asset_updated_at": anc["asset_updated_at"]
            }
            committed_patches.append(patch)
            accepted_by_asset[asset_id] = (anc["weight_tonnes"], status_map[prop["status_id"]])

    # Suppress duplicate PATCH events for the same asset/status
    suppressed = sum(1 for dup in fixture.get("duplicate_patch_attempts", []) if dup["asset_id"] in accepted_by_asset)
    installed_weight = sum(w for w, st in accepted_by_asset.values() if st == "Installed")
    installed_count = sum(1 for _, st in accepted_by_asset.values() if st == "Installed")
    total_weight = round(sum(a["weight_tonnes"] for a in fixture["anchors"]), 3)
    total_count = len(fixture["anchors"])

    return {
        "project_uuid": project_uuid,
        "capture_id": fixture["capture"]["capture_id"],
        "capture_date": cap_date,
        "committed_patches": committed_patches,
        "held_for_review": held_for_review,
        "duplicate_patches_suppressed": suppressed,
        "reconciled_installed_tonnes": round(installed_weight, 3),
        "total_scoped_tonnes": total_weight,
        "progress_by_weight_pct": round((installed_weight / total_weight) * 100, 1) if total_weight > 0 else 0.0,
        "progress_by_count_pct": round((installed_count / total_count) * 100, 1) if total_count > 0 else 0.0
    }

if __name__ == "__main__":
    p = os.path.join(os.path.dirname(__file__), "fixtures", "splat_model_assets.json")
    with open(p, encoding="utf-8") as fh:
        print(json.dumps(evaluate_3dgs_triage(json.load(fh)), indent=2))
