"""Form autofill templates: field schemas the browser fills locally.

These templates only describe fields (labels, types, which profile value maps
to them). No personal data flows through here: the browser maps the user's
locally-stored, client-encrypted values onto the template and produces the
filled form on the user's own device.
"""
import json
import os

from fastapi import APIRouter, HTTPException

from . import config

router = APIRouter(prefix="/api/autofill", tags=["autofill"])

TEMPLATES_PATH = os.path.join(config.DATA_DIR, "form_templates.json")


def load_templates():
    try:
        with open(TEMPLATES_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, json.JSONDecodeError):
        return []
    return data.get("templates", [])


@router.get("/templates")
async def templates():
    items = load_templates()
    if not items:
        raise HTTPException(status_code=503, detail="Templates are unavailable right now.")
    return {"templates": items, "count": len(items)}
