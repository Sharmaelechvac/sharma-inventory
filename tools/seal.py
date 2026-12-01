#!/usr/bin/env python3
"""Seal tools/seed.json into inventory.enc.json (sharma-enc-v1), the same
scheme as the Bids app: AES-GCM-256, PBKDF2-HMAC-SHA256 600k iterations.

The app passcode comes ONLY from the SHARMA_PASSCODE environment variable
(feed it via stdin at run time; never write it to a file or log).

Run with the boards venv python (has the cryptography module):
  ~/workspace/bid-boards/github/tools/.venv/bin/python tools/seal.py
"""

import base64
import json
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

here = Path(__file__).parent
passcode = os.environ.get("SHARMA_PASSCODE")
if not passcode:
    sys.exit("SHARMA_PASSCODE is not set")

seed = (here / "seed.json").read_bytes()
salt = os.urandom(16)
iv = os.urandom(12)
kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=600_000)
key = kdf.derive(passcode.encode())
ct = AESGCM(key).encrypt(iv, seed, None)

envelope = {
    "format": "sharma-enc-v1",
    "kdf": "PBKDF2-SHA256",
    "cipher": "AES-GCM-256",
    "iterations": 600_000,
    "salt": base64.b64encode(salt).decode(),
    "iv": base64.b64encode(iv).decode(),
    "ciphertext": base64.b64encode(ct).decode(),
}
out = here.parent / "inventory.enc.json"
out.write_text(json.dumps(envelope))
print(f"sealed {len(json.loads(seed)['items'])} items -> {out}")
