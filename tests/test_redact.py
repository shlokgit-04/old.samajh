"""Tests for the PII masking engine."""
from app.redact import looks_sensitive, mask_text, mask_value


def test_masks_core_indian_pii():
    text = ("Aadhaar 4321 8765 1111, PAN ABCDE1234F, phone +91 98220 12345, "
            "email ramesh.k@gmail.com, IFSC SBIN0001234")
    masked, findings = mask_text(text)
    assert "4321" not in masked and "8765" not in masked
    assert "ABCDE" not in masked
    assert "98220" not in masked
    assert "ramesh.k@" not in masked
    assert "0001234" not in masked
    assert findings["aadhaar"] >= 1 and findings["pan"] == 1


def test_safe_text_untouched():
    text = "Application reference 2026-114, fee Rs 150, due date 2026-12-01"
    masked, findings = mask_text(text)
    assert masked == text and not findings


def test_mask_value_single():
    assert looks_sensitive("432187651111")
    assert not looks_sensitive("Pune Municipal Corporation")


def test_mask_value_handles_empty():
    assert mask_value(None) == "" and mask_value("") == ""
