#!/usr/bin/env python3
"""Seal the verified local roster on the authorized offline workstation."""

import argparse
import base64
import csv
import json
import os
from pathlib import Path
import re
import secrets
import sys
import time
import unicodedata

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

HEADER = b"SASROSTER1"
EXPECTED_COUNT = 991
MAX_BYTES = 512 * 1024
SOURCE_LIMIT = 2 * 1024 * 1024
LOGIN = re.compile(r"SAS-[A-HJ-NP-Z2-9]{10}")
ACCOUNT_DOMAIN = "@accounts.schule-als-staat.invalid"


def validate(source):
    data = json.loads(source)
    rows = data["citizens"]
    if data["format_version"] != 1 or not isinstance(rows, list) or len(rows) != EXPECTED_COUNT:
        raise ValueError("Invalid source")
    records = []
    ids = set()
    numbers = set()
    card_codes = set()
    for row in rows:
        login = row["login_id"]
        if not LOGIN.fullmatch(login) or login in ids:
            raise ValueError("Invalid or duplicate login")
        if "email" in row and row["email"] != login[4:].lower() + ACCOUNT_DOMAIN:
            raise ValueError("Inconsistent account address")
        ids.add(login)
        record = {"login_id": login}
        for field in ("first_name", "last_name"):
            name = row[field].strip()
            if not name or len(name.encode("utf-16-le")) > 240 or any(
                unicodedata.category(char) in ("Cc", "Cf") for char in name
            ):
                raise ValueError("Invalid name")
            record[field] = name
        for field, pattern, unique in (
            ("local_number", r"[0-9]{5}", numbers),
            ("class_label", r"[A-Z0-9 ]{1,16}", None),
            ("card_code", r"[a-f0-9]{16}|[a-f0-9]{48}", card_codes),
        ):
            if field not in row:
                continue
            value = row[field]
            if not re.fullmatch(pattern, value) or (unique is not None and value in unique):
                raise ValueError("Invalid or duplicate lookup field")
            if unique is not None:
                unique.add(value)
            record[field] = value
        records.append(record)
    return records


def merge_card_codes(records, mapping_path):
    """Match the server's pseudonymous export by exact internal login ID."""
    mapping = {}
    codes = set()
    with mapping_path.open("r", encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        if not {"login_id", "sas_number", "card_code"}.issubset(reader.fieldnames or []):
            raise ValueError("Invalid mapping header")
        for row in reader:
            login = row["login_id"]
            number = row["sas_number"] or ""
            code = row["card_code"]
            if (not LOGIN.fullmatch(login) or login in mapping
                    or not re.fullmatch(r"[a-f0-9]{16}", code) or code in codes
                    or (number and not re.fullmatch(r"[0-9]{5}", number))):
                raise ValueError("Invalid mapping row")
            mapping[login] = (number, code)
            codes.add(code)
            if len(mapping) > EXPECTED_COUNT:
                raise ValueError("Too many mapping rows")
    if set(mapping) != {row["login_id"] for row in records}:
        raise ValueError("Mapping does not cover the verified roster")
    merged = []
    for row in records:
        number, code = mapping[row["login_id"]]
        local_number = row.get("local_number", "")
        if number and local_number and number != local_number:
            raise ValueError("Conflicting local number")
        # Never overwrite a local number with a blank server value.
        # The current server-issued code replaces only the previous card code.
        item = dict(row, card_code=code)
        if number:
            item["local_number"] = number
        merged.append(item)
    return validate(json.dumps({"format_version": 1, "citizens": merged}))


def seal(records, public_key):
    if not isinstance(public_key, rsa.RSAPublicKey) or public_key.key_size != 2048:
        raise ValueError("Invalid device key")
    key = AESGCM.generate_key(bit_length=256)
    nonce = secrets.token_bytes(12)
    wrapped = public_key.encrypt(key, padding.OAEP(
        mgf=padding.MGF1(hashes.SHA1()), algorithm=hashes.SHA256(), label=None
    ))
    plaintext = json.dumps(
        {"issued_ms": time.time_ns() // 1_000_000, "citizens": records},
        ensure_ascii=False, separators=(",", ":"),
    ).encode()
    result = HEADER + wrapped + nonce + AESGCM(key).encrypt(nonce, plaintext, HEADER)
    if len(result) > MAX_BYTES:
        raise ValueError("Oversized transfer")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("device_key", type=Path, help="File containing the device's base64 public key")
    parser.add_argument("verified_roster", type=Path, help="Existing local format_version 1 manifest")
    parser.add_argument("output", type=Path, help="New encrypted transfer file, e.g. roster.sas")
    parser.add_argument("--card-codes", type=Path, help="Private CSV with login_id,sas_number,card_code from the authorized database console")
    args = parser.parse_args()
    # Keep real inputs and outputs outside Git and build trees. Do not print paths or record values.
    repository = Path(__file__).resolve().parents[1]
    try:
        if any(path.resolve().is_relative_to(repository)
               for path in (args.device_key, args.verified_roster, args.output, args.card_codes) if path is not None):
            raise ValueError("Repository path")
        with args.device_key.open("rb") as source:
            key = serialization.load_der_public_key(base64.b64decode(source.read(4096).strip(), validate=True))
        with args.verified_roster.open("rb") as source:
            data = source.read(SOURCE_LIMIT + 1)
        if len(data) > SOURCE_LIMIT:
            raise ValueError("Oversized source")
        records = validate(data)
        if args.card_codes:
            if args.card_codes.stat().st_size > SOURCE_LIMIT:
                raise ValueError("Oversized mapping")
            records = merge_card_codes(records, args.card_codes)
        encrypted = seal(records, key)
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
            output.write(encrypted)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print("Transfer fehlgeschlagen. Prüfe Geräteschlüssel, Quelle und Zieldatei.", file=sys.stderr)
        return 1
    print(f"{len(records)} eindeutige Zuordnungen für das Zielgerät verschlüsselt.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
