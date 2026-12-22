#!/usr/bin/env python3
import json
import os
import re
import sys
from datetime import UTC, datetime
from pathlib import Path

try:
    import dnfile
except ImportError:
    raise SystemExit(
        "Missing Python package dnfile. Install it with: python3 -m pip install --user dnfile"
    )


PROJECT_ROOT = Path(__file__).resolve().parents[1]
GAME_RESOURCES = Path(
    os.environ.get("STS2_RESOURCES_PATH")
    or Path.home() / "Library/Application Support/Steam/steamapps/common"
    / "Slay the Spire 2/SlayTheSpire2.app/Contents/Resources"
)
DEFAULT_DLL_PATHS = [
    GAME_RESOURCES / "data_sts2_macos_arm64" / "sts2.dll",
    GAME_RESOURCES / "data_sts2_macos_x86_64" / "sts2.dll",
    # Windows, Linux: set STS2_RESOURCES_PATH to the game folder.
    *sorted(GAME_RESOURCES.glob("data_sts2_*/sts2.dll")),
]
RELEASE_INFO_PATH = GAME_RESOURCES / "release_info.json"
OUTPUT_PATH = PROJECT_ROOT / "data" / "assembly-card-types.json"
CARD_NAMESPACE = "MegaCrit.Sts2.Core.Models.Cards"


def pascal_to_key(name):
    return re.sub(
        r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])",
        "_",
        name,
    ).upper()


def read_json(path):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return None


def public_path(path):
    """Path from the app bundle on: the output is committed, so it must not contain a home directory."""
    text = str(path)
    index = text.find("SlayTheSpire2.app")
    return text[index:] if index >= 0 else Path(text).name


def resolve_default_dll():
    for path in DEFAULT_DLL_PATHS:
        if path.exists():
            return path
    return DEFAULT_DLL_PATHS[0]


def type_full_name(row):
    namespace = str(getattr(row, "TypeNamespace", "") or "")
    name = str(getattr(row, "TypeName", "") or "")
    return f"{namespace}.{name}" if namespace else name


def base_type_full_name(row):
    try:
        return type_full_name(row.Extends.row)
    except Exception:
        return None


def extract_cards(dll_path):
    dn = dnfile.dnPE(str(dll_path))
    cards = []

    for row in dn.net.mdtables.TypeDef.rows:
        namespace = str(row.TypeNamespace)
        if namespace != CARD_NAMESPACE:
            continue

        type_name = str(row.TypeName)
        key = pascal_to_key(type_name)
        cards.append(
            {
                "typeName": type_name,
                "key": key,
                "id": f"CARD.{key}",
                "baseType": base_type_full_name(row),
            }
        )

    return sorted(cards, key=lambda card: card["key"])


def main():
    dll_path = Path(sys.argv[1]) if len(sys.argv) > 1 else resolve_default_dll()
    if not dll_path.exists():
        raise SystemExit(f"Game sts2.dll was not found at {dll_path}")

    cards = extract_cards(dll_path)
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(
            {
                "extractedAt": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
                "source": {
                    "dllPath": public_path(dll_path),
                    "release": read_json(RELEASE_INFO_PATH),
                },
                "typeCount": len(cards),
                "cards": cards,
            },
            indent=2,
        )
        + "\n"
    )
    print(f"Extracted {len(cards)} card model types to {OUTPUT_PATH.relative_to(PROJECT_ROOT)}")


if __name__ == "__main__":
    main()
