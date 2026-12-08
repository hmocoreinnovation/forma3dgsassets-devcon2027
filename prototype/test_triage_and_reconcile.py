import json, os, unittest
from triage_and_reconcile import evaluate_3dgs_triage, clean_project_id

class Test3DGSAssetsTriage(unittest.TestCase):
    def test_uuid_validation(self):
        self.assertEqual(clean_project_id("b.11111111-2222-3333-4444-555555555555"), "11111111-2222-3333-4444-555555555555")
        with self.assertRaises(ValueError):
            clean_project_id("invalid")

    def test_occluded_bay_held_and_duplicates_suppressed(self):
        p = os.path.join(os.path.dirname(__file__), "fixtures", "splat_model_assets.json")
        with open(p, encoding="utf-8") as fh:
            res = evaluate_3dgs_triage(json.load(fh))
        self.assertEqual(len(res["committed_patches"]), 2)
        self.assertEqual(len(res["held_for_review"]), 1)
        self.assertEqual(res["held_for_review"][0]["piece_mark"], "C-018")
        self.assertEqual(res["duplicate_patches_suppressed"], 1)
        self.assertEqual(res["reconciled_installed_tonnes"], 2.4)
        self.assertEqual(res["progress_by_weight_pct"], 40.0)
        self.assertEqual(res["progress_by_count_pct"], 33.3)

    def test_empty_anchors_returns_zero_progress(self):
        p = os.path.join(os.path.dirname(__file__), "fixtures", "splat_model_assets.json")
        with open(p, encoding="utf-8") as fh:
            fixture = json.load(fh)
        fixture["anchors"] = []
        res = evaluate_3dgs_triage(fixture)
        self.assertEqual(res["committed_patches"], [])
        self.assertEqual(res["held_for_review"], [])
        self.assertEqual(res["duplicate_patches_suppressed"], 0)
        self.assertEqual(res["reconciled_installed_tonnes"], 0.0)
        self.assertEqual(res["total_scoped_tonnes"], 0.0)
        self.assertEqual(res["progress_by_weight_pct"], 0.0)
        self.assertEqual(res["progress_by_count_pct"], 0.0)

    def test_unknown_ids_and_duplicate_asset_id_held_for_review(self):
        p = os.path.join(os.path.dirname(__file__), "fixtures", "splat_model_assets.json")
        with open(p, encoding="utf-8") as fh:
            fixture = json.load(fh)
        fixture["anchors"] = [
            fixture["anchors"][0],
            {
                **fixture["anchors"][0],
                "anchor_id": "anc-01-dup",
                "piece_mark": "C-017-DUP",
                "ai_proposal": {"category_id": "cat-steel", "status_id": "st-2", "confidence": 0.96, "occluded": False},
            },
            {
                **fixture["anchors"][1],
                "anchor_id": "anc-04",
                "asset_id": "ast-999",
                "piece_mark": "B-999",
                "ai_proposal": {"category_id": "cat-missing", "status_id": "st-missing", "confidence": 0.95, "occluded": False},
            },
        ]
        res = evaluate_3dgs_triage(fixture)
        self.assertEqual(len(res["committed_patches"]), 1)
        self.assertEqual(len(res["held_for_review"]), 2)
        dup_reasons = res["held_for_review"][0]["reasons"]
        self.assertIn("Duplicate asset_id in capture batch", dup_reasons)
        unk_reasons = res["held_for_review"][1]["reasons"]
        self.assertTrue(any("Unknown category_id" in r for r in unk_reasons))
        self.assertTrue(any("Unknown status_id" in r for r in unk_reasons))

if __name__ == "__main__":
    unittest.main()
