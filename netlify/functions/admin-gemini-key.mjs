import crypto from "node:crypto";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const json = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
const env = (name) => process.env[name] || "";

function encryptionKey() {
  const raw = env("GEMINI_ENCRYPTION_KEY");
  if (!raw) throw new Error("GEMINI_ENCRYPTION_KEY belum diatur di Netlify.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("GEMINI_ENCRYPTION_KEY harus berupa Base64 dari 32 byte acak.");
  return key;
}
function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext: encrypted.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}
async function adminUser(event) {
  const token = (event.headers.authorization || event.headers.Authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("Sesi admin tidak ditemukan. Silakan login kembali.");
  const url = env("SUPABASE_URL"), anon = env("SUPABASE_ANON_KEY"), service = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) throw new Error("Konfigurasi Supabase server belum lengkap di Netlify.");
  const userRes = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${token}` } });
  if (!userRes.ok) throw new Error("Sesi login tidak valid atau sudah berakhir.");
  const user = await userRes.json();
  const profileRes = await fetch(`${url}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,is_active`, {
    headers: { apikey: service, Authorization: `Bearer ${service}` }
  });
  const profiles = await profileRes.json();
  if (!profileRes.ok || !profiles?.[0] || profiles[0].role !== "admin" || profiles[0].is_active !== true) {
    throw new Error("Akses ditolak. Hanya administrator aktif yang dapat mengubah API Key.");
  }
  return { url, service };
}
export default async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: { ...headers, "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS" } };
  try {
    const { url, service } = await adminUser(event);
    const tableUrl = `${url}/rest/v1/app_secrets?on_conflict=secret_name`;
    const common = { apikey: service, Authorization: `Bearer ${service}`, "Content-Type": "application/json" };
    if (event.httpMethod === "POST") {
      const body = JSON.parse(event.body || "{}");
      const apiKey = String(body.apiKey || "").trim();
      if (!apiKey || apiKey.length < 20 || apiKey.length > 500) return json(400, { error: "API Key Gemini tidak valid." });
      const sealed = encrypt(apiKey);
      const res = await fetch(tableUrl, { method: "POST", headers: { ...common, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ secret_name: "gemini_api_key", ciphertext: sealed.ciphertext, iv: sealed.iv, auth_tag: sealed.tag, updated_at: new Date().toISOString() }) });
      if (!res.ok) return json(500, { error: "Gagal menyimpan API Key ke Supabase: " + await res.text() });
      return json(200, { ok: true, message: "API Key tersimpan dan terenkripsi." });
    }
    if (event.httpMethod === "DELETE") {
      const res = await fetch(`${url}/rest/v1/app_secrets?secret_name=eq.gemini_api_key`, { method: "DELETE", headers: common });
      if (!res.ok) return json(500, { error: "Gagal menghapus API Key: " + await res.text() });
      return json(200, { ok: true, message: "API Key dihapus." });
    }
    return json(405, { error: "Method not allowed." });
  } catch (e) { return json(400, { error: e.message || "Terjadi kesalahan server." }); }
};
