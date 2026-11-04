/* ============================================================
   Samajh Auto-fill — privacy-first, client-side only.
   Your profile values are encrypted in THIS browser with a key
   derived from your passphrase (PBKDF2-SHA256, 250k iterations).
   The server only ever receives and stores opaque ciphertext.
   Confidential fields are masked on screen until you reveal them.
   ============================================================ */

const $ = (id) => document.getElementById(id);

/* ---------- PII masking (mirrors the server rules) ---------- */
const MASK_RULES = [
  { name: "aadhaar", re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})(?!\d)/g, out: (m) => "•••• •••• " + m[3] },
  { name: "pan", re: /(?<![A-Z0-9])([A-Z]{5})(\d{4})([A-Z])(?![A-Z0-9])/g, out: (m) => "•••••" + m[2] + m[3] },
  { name: "email", re: /(?<![\w.])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![\w.])/g, out: (m) => "•••@" + m[0].split("@")[1] },
  { name: "mobile", re: /(?<!\d)(?:\+?91[- ]?|0(?!\d))?([6-9]\d{4})[ -]?(\d{5})(?!\d)/g, out: (m) => "••••• " + m[2] },
  { name: "ifsc", re: /(?<![A-Za-z0-9])([A-Z]{4})(0[A-Z0-9]{6})(?![A-Za-z0-9])/g, out: (m) => m[1] + "0••••••" },
  { name: "card", re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})[ -]?(\d{4,7})(?!\d)/g, out: (m) => "•••• •••• •••• " + m[4] },
  { name: "account", re: /(?:a\/c|account|acct)\.?\s*(?:no\.?|number|#)?[: ]{0,3}(\d{9,18})/gi, out: (m) => "•••••••" + m[1].slice(-2) },
  { name: "passport", re: /(?<![A-Za-z0-9])([A-Z])(\d{7})(?![A-Za-z0-9])/g, out: (m) => m[1] + "•••••••" },
];

const SENSITIVE_FIELDS = new Set([
  "aadhaar_no", "pan_no", "mobile", "email", "account_no", "ifsc", "card_no",
]);

function maskValue(value) {
  let out = String(value ?? "");
  if (!out) return "";
  for (const rule of MASK_RULES) {
    out = out.replace(rule.re, (...args) => {
      const groups = args.slice(0, -2);
      return rule.out(groups);
    });
  }
  return out;
}

/* ---------- WebCrypto helpers ---------- */
const PBKDF2_ITERATIONS = 250000;
const LS_LOCAL_BLOB = "samajh_af_local_v1";

function randomB64(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function deriveKey(passphrase, saltB64) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey(
    "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptProfile(passphrase, obj) {
  const salt = randomB64(16);
  const iv = randomB64(12);
  const key = await deriveKey(passphrase, salt);
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: b64ToBytes(iv) }, key, plain
  );
  // bundle = v1.salt.iv.ciphertext — all base64, opaque to everyone but this browser
  return `v1.${salt}.${iv}.${bytesToB64(new Uint8Array(cipher))}`;
}

async function decryptProfile(passphrase, bundle) {
  const parts = String(bundle || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad-bundle");
  const key = await deriveKey(passphrase, parts[1]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(parts[2]) }, key, b64ToBytes(parts[3])
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

/* ---------- module state ---------- */
const PROFILE_FIELDS = [
  { id: "full_name", label: "Full name" },
  { id: "guardian_name", label: "Father's / mother's / spouse's name" },
  { id: "dob", label: "Date of birth", type: "date" },
  { id: "mobile", label: "Mobile number", sensitive: true },
  { id: "email", label: "Email", sensitive: true },
  { id: "aadhaar_no", label: "Aadhaar number", sensitive: true },
  { id: "pan_no", label: "PAN", sensitive: true },
  { id: "occupation", label: "Occupation" },
  { id: "house", label: "House / flat no." },
  { id: "street", label: "Street / road / lane" },
  { id: "landmark", label: "Landmark" },
  { id: "area_locality", label: "Area / locality / sector" },
  { id: "city", label: "Village / town / city" },
  { id: "post_office", label: "Post office" },
  { id: "district", label: "District" },
  { id: "state", label: "State" },
  { id: "pincode", label: "PIN code" },
];

let passphrase = null;      // lives only in this tab's memory
let profile = null;         // decrypted values, this tab only
let localBundle = null;     // ciphertext kept in localStorage
let templates = [];
let revealed = new Set();

function toast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------- lock / unlock ---------- */
async function unlock() {
  const pass = $("af-passphrase").value;
  if (!pass || pass.length < 8) {
    toast("Use a passphrase of at least 8 characters.");
    return;
  }
  try {
    let bundle = localStorage.getItem(LS_LOCAL_BLOB);
    if (bundle) {
      profile = await decryptProfile(pass, bundle);
      toast("Profile unlocked.");
    } else {
      profile = {};
      toast("New secure profile created. Fill it and save.");
    }
    passphrase = pass;
    localBundle = bundle || null;
    setUnlocked(true);
    renderProfileFields();
    renderFillGrid();
  } catch (e) {
    toast("Wrong passphrase for the saved profile.");
  }
}

function setUnlocked(on) {
  $("af-lock-badge").textContent = on ? "Unlocked · encrypted on this device" : "Locked";
  $("af-lock-badge").dataset.locked = on ? "false" : "true";
  $("af-lock-hint").hidden = on;
  $("af-profile-fields").hidden = !on;
  $("af-passphrase").disabled = on;
  $("af-unlock-btn").hidden = on;
  if (!on) {
    passphrase = null;
    profile = null;
    revealed.clear();
  }
}

async function saveProfile() {
  if (!passphrase || profile === null) return;
  const values = collectProfileValues();
  if (!Object.values(values).some((v) => String(v || "").trim())) {
    toast("Fill at least one value before saving.");
    return;
  }
  const bundle = await encryptProfile(passphrase, values);
  localBundle = bundle;
  localStorage.setItem(LS_LOCAL_BLOB, bundle);
  profile = values;

  // optional server sync: ciphertext only, the server cannot open it
  const note = $("af-sync-note");
  note.textContent = "Saved on this device (encrypted).";
  if (window.SAMAJH_USER) {
    try {
      const res = await fetch("/api/vault/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name: "Main profile", blob: bundle }),
      });
      if (res.ok) {
        note.textContent = "Saved encrypted on this device + encrypted copy on the server (it cannot be read there).";
      } else {
        note.textContent = "Saved encrypted on this device. Server copy skipped (sign in to sync).";
      }
    } catch {
      note.textContent = "Saved encrypted on this device.";
    }
  }
  toast("Profile saved, encrypted.");
  renderFillGrid();
}

function collectProfileValues() {
  const values = {};
  PROFILE_FIELDS.forEach((f) => {
    const el = $("af-f-" + f.id);
    values[f.id] = el ? el.value.trim() : "";
  });
  return values;
}

/* ---------- profile fields UI ---------- */
function renderProfileFields() {
  const grid = $("af-fields-grid");
  grid.innerHTML = "";
  PROFILE_FIELDS.forEach((f) => {
    const wrap = document.createElement("label");
    wrap.className = "af-field" + (f.sensitive ? " is-sensitive" : "");
    const span = document.createElement("span");
    span.textContent = f.label;
    const input = document.createElement("input");
    input.id = "af-f-" + f.id;
    input.type = f.type || "text";
    input.autocomplete = "off";
    input.value = (profile && profile[f.id]) || "";
    if (f.sensitive) {
      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = "af-eye";
      eye.textContent = "🙈";
      eye.setAttribute("aria-label", "Show or hide " + f.label);
      eye.addEventListener("click", () => {
        if (revealed.has(f.id)) {
          revealed.delete(f.id);
          input.value = maskValue(input.value);
          eye.textContent = "🙈";
        } else {
          revealed.add(f.id);
          const masked = input.value;
          input.value = (profile && profile[f.id]) || "";
          eye.textContent = "👁";
        }
      });
      input.addEventListener("blur", () => {
        if (!revealed.has(f.id) && input.value) input.value = maskValue(input.value);
      });
      input.addEventListener("focus", () => {
        if (!revealed.has(f.id) && input.value) input.value = (profile && profile[f.id]) || "";
      });
      wrap.appendChild(eye);
    }
    wrap.appendChild(span);
    wrap.appendChild(input);
    grid.appendChild(wrap);
  });
  // mask sensitive values that came back from storage, on load
  PROFILE_FIELDS.forEach((f) => {
    if (!f.sensitive) return;
    const input = $("af-f-" + f.id);
    if (input && input.value && !revealed.has(f.id)) input.value = maskValue(input.value);
  });
}

/* ---------- templates + fill ---------- */
async function loadTemplates() {
  const select = $("af-template-select");
  try {
    const res = await fetch("/api/autofill/templates", { credentials: "same-origin" });
    const data = await res.json();
    templates = data.templates || [];
  } catch {
    templates = [];
  }
  select.innerHTML = "";
  if (!templates.length) {
    select.innerHTML = '<option value="">Templates unavailable</option>';
    return;
  }
  select.innerHTML = '<option value="">Choose a form…</option>' +
    templates.map((t) => `<option value="${t.id}">${t.name}</option>`).join("");
  $("af-proof-note").textContent = "";
  renderFillGrid();
}

function currentTemplate() {
  return templates.find((t) => t.id === $("af-template-select").value) || null;
}

function valueFor(profileKey, profile) {
  if (!profile) return "";
  return String(profile[profileKey] || "").trim();
}

function renderFillGrid() {
  const grid = $("af-fill-grid");
  const tpl = currentTemplate();
  const proof = $("af-proof-note");
  $("af-copy-btn").disabled = true;
  $("af-print-btn").disabled = true;
  $("af-download-btn").disabled = true;
  if (!tpl) {
    grid.innerHTML = "";
    proof.textContent = "";
    return;
  }
  proof.textContent = tpl.proofs && tpl.proofs.length
    ? "Documents to carry: " + tpl.proofs.join(" · ") + (tpl.office ? ` · Where: ${tpl.office}` : "")
    : "";
  const fields = tpl.fields.map((f) => {
    const val = valueFor(f.profile, profile);
    const masked = SENSITIVE_FIELDS.has(f.profile) ? maskValue(val) : val;
    return `
      <label class="af-field${f.sensitive ? " is-sensitive" : ""}${f.required && !val ? " is-missing" : ""}">
        <span>${f.label}${f.required ? " *" : ""}</span>
        <input readonly data-fill value="${masked.replace(/"/g, "&quot;")}" />
      </label>`;
  }).join("");
  const missing = tpl.fields.filter((f) => f.required && !valueFor(f.profile, profile));
  grid.innerHTML = fields + (missing.length
    ? `<p class="af-missing muted small">${missing.length} required value${missing.length > 1 ? "s" : ""} missing from your profile — add them above and save.</p>`
    : "");
  const canFill = tpl.fields.some((f) => valueFor(f.profile, profile));
  $("af-copy-btn").disabled = !canFill;
  $("af-print-btn").disabled = !canFill;
  $("af-download-btn").disabled = !canFill;
}

function fillValues() {
  const tpl = currentTemplate();
  if (!tpl || !profile) return [];
  return tpl.fields
    .map((f) => ({ label: f.label, value: valueFor(f.profile, profile), required: !!f.required }))
    .filter((x) => x.value);
}

async function copyValues() {
  const rows = fillValues();
  if (!rows.length) return;
  const tpl = currentTemplate();
  const text = `${tpl.name}\n` + rows.map((r) => `${r.label}: ${r.value}`).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast("Filled values copied. Paste them into the real form.");
  } catch {
    toast("Copy failed. Use the printable sheet instead.");
  }
}

function printSheet() {
  const tpl = currentTemplate();
  const rows = fillValues();
  if (!tpl || !rows.length) return;
  const original = $("af-print-host");
  const host = original || document.createElement("div");
  host.id = "af-print-host";
  const date = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  host.innerHTML = `
    <div class="af-sheet">
      <h1>${tpl.name}</h1>
      <p class="af-sheet-sub">Filled from your encrypted Samajh profile · ${date}</p>
      <table>
        ${rows.map((r) => `<tr><th>${r.label}</th><td>${r.value}</td></tr>`).join("")}
      </table>
      <p class="af-sheet-note">Where to submit: ${tpl.office || "see the form guide tab"}</p>
    </div>`;
  if (!original) document.body.appendChild(host);
  document.body.classList.add("af-printing");
  window.print();
  setTimeout(() => {
    document.body.classList.remove("af-printing");
    if (!original) host.remove();
  }, 400);
}

function downloadValues() {
  const tpl = currentTemplate();
  const rows = fillValues();
  if (!tpl || !rows.length) return;
  const data = { form: tpl.name, filled_on: new Date().toISOString(), values: Object.fromEntries(rows.map((r) => [r.label, r.value])) };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "samajh-filled-" + tpl.id + ".json";
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Values downloaded to this device only.");
}

/* ---------- expose the signed-in flag from app.js ---------- */
window.addEventListener("samajh:user", (e) => {
  window.SAMAJH_USER = e.detail || null;
});

/* ---------- boot ---------- */
function init() {
  $("af-unlock-btn").addEventListener("click", unlock);
  $("af-passphrase").addEventListener("keydown", (e) => {
    if (e.key === "Enter") unlock();
  });
  $("af-save-btn").addEventListener("click", saveProfile);
  $("af-clear-btn").addEventListener("click", () => {
    if (!profile) return;
    PROFILE_FIELDS.forEach((f) => { const el = $("af-f-" + f.id); if (el) el.value = ""; });
    toast("Fields cleared. Save to keep the empty profile.");
  });
  $("af-template-select").addEventListener("change", renderFillGrid);
  $("af-copy-btn").addEventListener("click", copyValues);
  $("af-print-btn").addEventListener("click", printSheet);
  $("af-download-btn").addEventListener("click", downloadValues);
  $("tab-autofill").addEventListener("click", () => {
    if (!templates.length) loadTemplates();
  });

  // is the user signed in? app.js keeps that state internal; probe /api/auth/me once.
  fetch("/api/auth/me", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((me) => { window.SAMAJH_USER = me && me.user ? me.user : null; })
    .catch(() => {});

  // a saved local profile shows its locked state on load
  localBundle = localStorage.getItem(LS_LOCAL_BLOB);
  if (localBundle) {
    $("af-lock-hint").textContent = "A saved encrypted profile is on this device. Enter your passphrase to unlock it.";
  }
  loadTemplates();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
