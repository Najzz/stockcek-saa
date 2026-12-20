import crypto from "node:crypto";
const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const json = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
const env = (name) => process.env[name] || "";
function decrypt(row) {
  const raw = env("GEMINI_ENCRYPTION_KEY");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("Kunci enkripsi server belum dikonfigurasi dengan benar.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(row.iv, "base64"));
  decipher.setAuthTag(Buffer.from(row.auth_tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
async function getKey() {
  const url = env("SUPABASE_URL"), service = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !service) throw new Error("Konfigurasi Supabase server belum lengkap.");
  const r = await fetch(`${url}/rest/v1/app_secrets?secret_name=eq.gemini_api_key&select=ciphertext,iv,auth_tag&limit=1`, {
    headers: { apikey: service, Authorization: `Bearer ${service}` }
  });
  if (!r.ok) throw new Error("Tidak dapat membaca konfigurasi API dari Supabase.");
  const rows = await r.json();
  return rows[0] ? decrypt(rows[0]) : null;
}
export default async (event) => {
  if (event.httpMethod === "GET") {
    try { const key = await getKey(); return json(200, { configured: !!key }); }
    catch (e) { return json(500, { error: e.message }); }
  }
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed." });
  try {
    const key = await getKey();
    if (!key) return json(400, { error: "Gemini API Key belum disimpan melalui Admin." });
    const body = JSON.parse(event.body || "{}");
    if (body.test) {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(key));
      if (!r.ok) return json(r.status, { error: "Gemini menolak API Key. Periksa kunci dan akses project." });
      return json(200, { ok: true, message: "Koneksi Gemini berhasil. API Key valid." });
    }
    const { imageBase64, mimeType = "image/jpeg", prompt } = body;
    if (!imageBase64 || !prompt) return json(400, { error: "imageBase64 dan prompt wajib diisi." });
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=" + encodeURIComponent(key), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType, data: imageBase64 } }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.2 } })
    });
    const data = await r.json();
    return json(r.status, data);
  } catch (e) { return json(500, { error: e.message || "Gemini request gagal." }); }
};
