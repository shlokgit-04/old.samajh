"""Client-encrypted profile vault for the autofill feature.

The privacy model:
- In the browser, the user's profile values (name, address, Aadhaar, PAN,
  phone, bank details...) are encrypted with AES-256-GCM.
- The AES key is derived from a passphrase only the user knows, with
  PBKDF2-SHA256 (250,000 iterations, a unique random salt). The key is never
  sent to the server and never leaves the browser.
- Only the resulting ciphertext is stored: locally, and optionally synced to
  the server as an opaque blob the server cannot open.
- The server therefore runs autofill sync for everyone while being unable to
  read a single value it stores.
"""
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from . import config, security, store
from .routes_auth import get_current_user

router = APIRouter(prefix="/api/vault", tags=["vault"])

MAX_BLOB_BYTES = 64 * 1024  # 64 KB of ciphertext per profile is plenty


class ProfileBlob(BaseModel):
    name: str = Field(default="", max_length=120)
    blob: str = Field(min_length=8, max_length=200000)  # base64 ciphertext + salt bundle


@router.get("/profiles")
async def list_profiles(request: Request, user=Depends(get_current_user)):
    if not security.rate_limiter.allow("vault", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests just now.")
    rows = store.list_profiles(user["id"])
    return {
        "profiles": [
            {"id": r["id"], "name": r["name"], "size": r["size"],
             "created_at": r["created_at"], "updated_at": r["updated_at"]}
            for r in rows
        ],
        "encrypted": True,
    }


@router.get("/profiles/{profile_id}")
async def get_profile(profile_id: int, request: Request, user=Depends(get_current_user)):
    if not security.rate_limiter.allow("vault", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests just now.")
    row = store.get_profile(user["id"], profile_id)
    if not row:
        raise HTTPException(status_code=404, detail="Profile not found.")
    return {
        "id": row["id"], "name": row["name"], "blob": row["blob"],
        "size": row["size"], "updated_at": row["updated_at"],
    }


@router.post("/profiles")
async def save_profile(req: ProfileBlob, request: Request, user=Depends(get_current_user)):
    if not security.rate_limiter.allow("vault", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests just now.")
    blob_bytes = len(req.blob.encode("utf-8"))
    if blob_bytes > MAX_BLOB_BYTES:
        raise HTTPException(status_code=413, detail="That profile is too large to store.")
    existing = store.list_profiles(user["id"])
    if len(existing) >= 20:
        raise HTTPException(status_code=409, detail="Profile limit reached. Delete one first.")
    profile_id = store.create_profile(user["id"], req.name.strip()[:120], req.blob, blob_bytes)
    return {"id": profile_id, "encrypted": True, "size": blob_bytes}


@router.put("/profiles/{profile_id}")
async def update_profile(profile_id: int, req: ProfileBlob, request: Request, user=Depends(get_current_user)):
    if not security.rate_limiter.allow("vault", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests just now.")
    blob_bytes = len(req.blob.encode("utf-8"))
    if blob_bytes > MAX_BLOB_BYTES:
        raise HTTPException(status_code=413, detail="That profile is too large to store.")
    ok = store.update_profile(user["id"], profile_id, req.name.strip()[:120], req.blob, blob_bytes)
    if not ok:
        raise HTTPException(status_code=404, detail="Profile not found.")
    return {"id": profile_id, "encrypted": True, "size": blob_bytes}


@router.delete("/profiles/{profile_id}")
async def delete_profile(profile_id: int, request: Request, user=Depends(get_current_user)):
    ok = store.delete_profile(user["id"], profile_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Profile not found.")
    return {"deleted": True}


@router.delete("/profiles")
async def wipe_profiles(request: Request, user=Depends(get_current_user)):
    removed = store.delete_all_profiles(user["id"])
    return {"deleted": removed}
