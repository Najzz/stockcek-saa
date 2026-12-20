
import crypto from "node:crypto";

const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });

const env = (name) => process.env[name] || "";

function decrypt(row) {
  const key = Buffer.from(
    env("GEMINI_ENCRYPTION_KEY"),
    "base64"
  );

  if (key.length !== 32) {
    throw new Error("Kunci enkripsi server tidak valid.");
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.iv, "base64")
  );

  decipher.setAuthTag(
    Buffer.from(row.auth_tag, "base64")
  );

  return Buffer.concat([
    decipher.update(
      Buffer.from(row.ciphertext, "base64")
    ),
    decipher.final()
  ]).toString("utf8");
}

async function getGeminiKey() {
  const url = env("SUPABASE_URL");
  const service = env("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !service) {
    throw new Error("Konfigurasi Supabase server belum lengkap.");
  }

  const response = await fetch(
    `${url}/rest/v1/app_secrets?secret_name=eq.gemini_api_key&select=ciphertext,iv,auth_tag&limit=1`,
    {
      headers: {
        apikey: service,
        Authorization: `Bearer ${service}`
      }
    }
  );

  if (!response.ok) {
    throw new Error("Gagal mengambil konfigurasi API.");
  }

  const rows = await response.json();

  return rows[0] ? decrypt(rows[0]) : null;
}

export default async (request) => {
  try {
    const method = request.method;

    if (method === "GET") {
      const key = await getGeminiKey();

      return json(200, {
        configured: Boolean(key)
      });
    }

    if (method !== "POST") {
      return json(405, {
        error: "Method tidak diizinkan."
      });
    }

    const key = await getGeminiKey();

    if (!key) {
      return json(400, {
        error: "Gemini API Key belum disimpan."
      });
    }

    const body = await request.json();

    if (body.test === true) {
      const response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models?key=" +
        encodeURIComponent(key)
      );

      if (!response.ok) {
        return json(response.status, {
          error: "Gemini menolak API Key. Periksa kunci dan akses project."
        });
      }

      return json(200, {
        ok: true,
        message: "Koneksi Gemini berhasil. API Key valid."
      });
    }

    const {
      imageBase64,
      mimeType = "image/jpeg",
      prompt
    } = body;

    if (!imageBase64 || !prompt) {
      return json(400, {
        error: "Foto dan prompt wajib diisi."
      });
    }

    if (imageBase64.length > 15_000_000) {
      return json(413, {
        error: "Ukuran gambar terlalu besar."
      });
    }

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=" +
      encodeURIComponent(key),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType,
                  data: imageBase64
                }
              }
            ]
          }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.2
          }
        })
      }
    );

    const data = await response.json();

    return json(response.status, data);

  } catch (error) {
    console.error("Gemini metadata error:", error);

    return json(500, {
      error: error.message || "Terjadi kesalahan Gemini."
    });
  }
};
