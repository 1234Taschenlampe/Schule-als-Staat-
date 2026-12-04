"""Tests for the offline transfer format, with generated fictional records."""

import copy
import json
from pathlib import Path
import runpy
import unittest

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

tool = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/seal-android-roster.py"))
HEADER = tool["HEADER"]


def fixture():
    alphabet = "ABCDEFGH"
    rows = []
    for number in range(991):
        code = "".join(alphabet[(number >> shift) & 7] for shift in (9, 6, 3, 0))
        rows.append({
            "login_id": "SAS-AAAAAA" + code,
            "first_name": "Fiktiv Ö",
            "last_name": "Testperson",
            "temporary_password": "1234567",
        })
    return {"format_version": 1, "citizens": rows}


def unwrap(key, envelope):
    offset = len(HEADER)
    aes_key = key.decrypt(envelope[offset:offset + 256], padding.OAEP(
        mgf=padding.MGF1(hashes.SHA1()), algorithm=hashes.SHA256(), label=None
    ))
    nonce = envelope[offset + 256:offset + 268]
    return AESGCM(aes_key).decrypt(nonce, envelope[offset + 268:], HEADER)


class TransferTests(unittest.TestCase):
    def test_roundtrip_authentication_and_minimization(self):
        data = fixture()
        data["citizens"][0].update(class_label="5A", local_number="51001", card_code="a" * 16)
        rows = tool["validate"](json.dumps(data))
        self.assertEqual(rows[0]["class_label"], "5A")
        self.assertEqual(rows[0]["local_number"], "51001")
        self.assertEqual(rows[0]["card_code"], "a" * 16)
        device = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        envelope = tool["seal"](rows, device.public_key())
        self.assertTrue(envelope.startswith(HEADER))
        self.assertNotIn(b"Testperson", envelope)
        plaintext = unwrap(device, envelope)
        self.assertNotIn(b"temporary_password", plaintext)
        self.assertEqual(json.loads(plaintext)["citizens"], rows)
        other_device = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        with self.assertRaises(ValueError):
            unwrap(other_device, envelope)
        with self.assertRaises(InvalidTag):
            unwrap(device, envelope[:-1] + bytes([envelope[-1] ^ 1]))

    def test_rejects_incomplete_duplicate_and_mismatched_records(self):
        for invalid in ("incomplete", "duplicate", "mismatch", "control_character", "duplicate_number"):
            with self.subTest(invalid=invalid):
                data = fixture()
                rows = data["citizens"]
                if invalid == "incomplete":
                    rows.pop()
                elif invalid == "duplicate":
                    rows[-1] = copy.copy(rows[0])
                elif invalid == "mismatch":
                    rows[0]["email"] = "fiktiv@example.test"
                elif invalid == "duplicate_number":
                    rows[0]["local_number"] = rows[1]["local_number"] = "51001"
                else:
                    rows[0]["first_name"] = "Test\u202e"
                with self.assertRaises(ValueError):
                    tool["validate"](json.dumps(data))


if __name__ == "__main__":
    unittest.main()
