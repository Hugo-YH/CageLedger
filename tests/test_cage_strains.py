import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from server_app.domains.cages.strains import cage_strain_lookup, standardize_cage_strain
from server_app.web.cage_strains import cage_strains_handler


class CageStrainTests(unittest.TestCase):
    def test_mouse_lookup_offers_curated_names_and_full_index_without_partial_autofill(self):
        self.assertIn("C57BL/6J", cage_strain_lookup("", "mouse")["items"])
        result = cage_strain_lookup("b6j", "mouse")
        self.assertEqual(result["item"], "C57BL/6J")
        self.assertEqual(result["items"][0], "C57BL/6J")
        self.assertEqual(len(result["items"]), len(set(result["items"])))
        self.assertLessEqual(len(result["items"]), 12)
        result = cage_strain_lookup("foxn1", "mouse")
        self.assertEqual(result["item"], "")
        self.assertIn("B6.Cg-Foxn1<nu>/J", result["items"])
        for name in ("B6.129S7-Rag1<tm1Mom>/J", "C57BL/6N"):
            self.assertEqual(standardize_cage_strain(name, "mouse"), name)

    def test_species_limits_options_matches_and_keeps_supplier_identifiers(self):
        rabbit = cage_strain_lookup("", "rabbit")
        guinea_pig = cage_strain_lookup("", "guinea_pig")
        self.assertIn("新西兰兔", rabbit["items"])
        self.assertIn("新西兰白兔", rabbit["items"])
        self.assertIn("Hartley", guinea_pig["items"])
        self.assertTrue(set(rabbit["items"]).isdisjoint(guinea_pig["items"]))
        self.assertEqual(cage_strain_lookup("Hartley", "rabbit"), {"item": "", "items": []})
        self.assertEqual(cage_strain_lookup("NZW", "guinea_pig"), {"item": "", "items": []})
        self.assertEqual(cage_strain_lookup("C57", "rabbit"), {"item": "", "items": []})
        self.assertEqual(cage_strain_lookup("新西兰兔", "rabbit"), {"item": "新西兰兔", "items": ["新西兰兔"]})
        self.assertEqual(standardize_cage_strain("nzw", "rabbit"), "新西兰白兔")
        self.assertEqual(standardize_cage_strain("NZW", "采购新西兰白兔"), "新西兰白兔")
        self.assertEqual(standardize_cage_strain("NZW", "兔和豚鼠"), "")
        self.assertEqual(standardize_cage_strain("crl:kbl(nzw)", "rabbit"), "Crl:KBL(NZW)")
        self.assertEqual(standardize_cage_strain("哈特莱豚鼠", "guinea_pig"), "Hartley")
        self.assertEqual(standardize_cage_strain("slac:hartley", "guinea_pig"), "Slac:Hartley")

    def test_color_and_labels_with_notes_do_not_identify_strains(self):
        for label in ("三色豚鼠", "白化豚鼠"):
            self.assertEqual(standardize_cage_strain(label, "guinea_pig"), "")
        for label in ("C57，3周龄", "3w小鼠", "黑鼠"):
            self.assertEqual(standardize_cage_strain(label, "mouse"), "")

    def test_endpoint_checks_login_and_bounds_query(self):
        handler = SimpleNamespace(current_user=Mock(return_value=None), path="/api/cage-strains?species=rabbit&q=NZW")
        self.assertEqual(cage_strains_handler(handler, {}).status, 401)
        handler.current_user.return_value = {"id": "user"}
        response = cage_strains_handler(handler, {})
        self.assertEqual(response.payload["item"], "新西兰白兔")
        handler.path += "x" * 160
        self.assertEqual(cage_strains_handler(handler, {}).status, 400)
