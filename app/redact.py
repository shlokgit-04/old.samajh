"""Privacy engine: detect and mask personally identifiable information.

Samajh's privacy promise is simple: confidential values never need to travel
to work. This module powers the masking layer the browser and server share so
the same rules apply everywhere.

Patterns covered (Indian documents first):
- Aadhaar numbers (XXXX XXXX XXXX / 12 digits)
- PAN (AAAAA9999A)
- Mobile numbers (+91 / 0 prefixed or bare 10-digit runs)
- Email addresses
- IFSC codes and bank account numbers
- Payment card numbers (13-19 digits, spaced or not)
- Passport numbers (letter + 7 digits)

mask_text() never logs and never stores: it is a pure function over text.
"""
import re

# --- compiled patterns -----------------------------------------------------
_AADHAAR = re.compile(r"(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})(?!\d)")
_PAN = re.compile(r"(?<![A-Z0-9])([A-Z]{5})(\d{4})([A-Z])(?![A-Z0-9])")
_IFSC = re.compile(r"(?<![A-Za-z0-9])([A-Z]{4})(0[A-Z0-9]{6})(?![A-Za-z0-9])")
_EMAIL = re.compile(r"(?<![\w.])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})(?![\w.])")
_MOBILE = re.compile(r"(?<!\d)(?:\+?91[- ]?|0(?!\d))?([6-9]\d{4})[ -]?(\d{5})(?!\d)")
_CARD = re.compile(r"(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})[ -]?(\d{4,7})(?!\d)")
_ACCOUNT = re.compile(r"(?i)(?:a/c|account|acct)\.?\s*(?:no\.?|number|#)?[: ]{0,3}(\d{9,18})")
_PASSPORT = re.compile(r"(?<![A-Za-z0-9])([A-Z])(\d{7})(?![A-Za-z0-9])")

REPLACEMENTS = {
    "aadhaar": "•••• •••• {last4}",
    "pan": "•••••{last2}{suffix}",
    "mobile": "••••• {last3}",
    "email": "•••@{domain}",
    "ifsc": "{head}0••••••",
    "card": "•••• •••• •••• {last4}",
    "account": "•••••••{last2}",
    "passport": "{head}•••••••",
}


def _sub(pattern, build, text):
    return pattern.sub(lambda m: build(*m.groups()), text)


def mask_text(text: str) -> tuple:
    """Return (masked_text, findings) where findings counts each kind."""
    if not text:
        return text, {}
    findings = {}

    def repl(kind, builder):
        def build(*groups):
            findings[kind] = findings.get(kind, 0) + 1
            return builder(*groups)
        return build

    out = text
    out = _sub(_PASSPORT, repl("passport", lambda h, _d: REPLACEMENTS["passport"].format(head=h)), out)
    out = _sub(_IFSC, repl("ifsc", lambda head, _rest: REPLACEMENTS["ifsc"].format(head=head)), out)
    out = _sub(_PAN, repl("pan", lambda body, last2, s: REPLACEMENTS["pan"].format(last2=last2, suffix=s)), out)
    out = _sub(_EMAIL, repl("email", lambda full: REPLACEMENTS["email"].format(domain=full.split("@", 1)[1])), out)
    out = _sub(_CARD, repl("card", lambda *g: REPLACEMENTS["card"].format(last4=g[-1])), out)
    out = _sub(_AADHAAR, repl("aadhaar", lambda a, b, c: REPLACEMENTS["aadhaar"].format(last4=c)), out)
    out = _sub(_MOBILE, repl("mobile", lambda head, tail: REPLACEMENTS["mobile"].format(last3=tail)), out)
    out = _sub(_ACCOUNT, repl("account", lambda acc: REPLACEMENTS["account"].format(last2=acc[-2:])), out)
    return out, findings


def mask_value(value: str) -> str:
    """Mask a single field value (used for displays and exports)."""
    masked, _ = mask_text(str(value or ""))
    return masked


def looks_sensitive(value: str) -> bool:
    """True when the value contains at least one PII pattern."""
    if not value:
        return False
    _, findings = mask_text(value)
    return any(findings.values())
