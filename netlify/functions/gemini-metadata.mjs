import crypto from "node:crypto";

const model = "gemini-3.5-flash-lite";

const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/" +
  model +
  ":generateContent";

const env = name => (process.env[name] || "").trim();

const json = (status, data) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store"
    }
  });

// Membuka enkripsi API Key Gemini
function decrypt(row) {
  const key = Buffer.from(
    env("GEMINI_ENCRYPTION_KEY"),
    "base64"
  );

  if (key.length !== 32) {
    throw new Error("Encryption configuration");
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
  ]).toString("utf8").trim();
}

// Mengambil API Key dari Supabase
async function getKey() {
  const url = env("SUPABASE_URL").replace(/\/+$/, "");
  const service = env("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !service) {
    throw new Error("Missing configuration");
  }

  const headers = {
    apikey: service
  };

  if (!service.startsWith("sb_secret_")) {
    headers.Authorization = "Bearer " + service;
  }

  const response = await fetch(
    url +
    "/rest/v1/app_secrets?secret_name=eq.gemini_api_key&select=ciphertext,iv,auth_tag&limit=1",
    {
      headers,
      signal: AbortSignal.timeout(6000),
      redirect: "error"
    }
  );

  if (!response.ok) {
    console.error(
      "Supabase app_secrets HTTP",
      response.status
    );

    throw new Error("Storage error");
  }

  const rows = await response.json();

  return rows[0] ? decrypt(rows[0]) : null;
}

// Penanganan error Gemini
const errors = {
  400: "Periksa format gambar, parameter, dan validitas kunci API.",
  401: "Periksa autentikasi Gemini.",
  403: "Periksa akses proyek dan pembatasan kunci di Google AI Studio.",
  404: "Model atau metode tidak tersedia untuk proyek ini.",
  429: "Periksa kuota dan batas permintaan di Google AI Studio.",
  503: "Layanan sedang sibuk. Coba lagi nanti."
};

// Netlify Function
export default async function handler(request) {

  if (!["GET", "POST"].includes(request.method)) {
    return json(405, {
      error: "Metode tidak didukung."
    });
  }

  let parts;
  let test;

  if (request.method === "POST") {

    const body = await request.json().catch(() => null);

    if (!body || typeof body !== "object") {
      return json(400, {
        error: "JSON tidak valid."
      });
    }

    test = body.test === true;

    // Tes koneksi langsung ke model Gemini
    if (test) {

      parts = [
        {
          text: 'Return exactly this JSON object: {"ok":true}'
        }
      ];

    } else {

      const {
        imageBase64,
        prompt,
        mimeType = "image/jpeg"
      } = body;

      // Validasi gambar dan prompt
      if (
        typeof imageBase64 !== "string" ||
        !imageBase64 ||
        typeof prompt !== "string" ||
        !prompt.trim()
      ) {
        return json(400, {
          error: "Foto dan instruksi wajib diisi."
        });
      }

      // Validasi ukuran
      if (
        imageBase64.length > 15000000 ||
        prompt.length > 12000
      ) {
        return json(413, {
          error: "Foto atau instruksi terlalu besar."
        });
      }

      // Validasi format gambar
      if (
        ![
          "image/jpeg",
          "image/png",
          "image/webp",
          "image/heic",
          "image/heif"
        ].includes(mimeType)
      ) {
        return json(400, {
          error: "Format foto tidak didukung."
        });
      }

      parts = [
        {
          text: prompt
        },
        {
          inlineData: {
            mimeType,
            data: imageBase64
          }
        }
      ];
    }
  }

  // Membaca API Key yang tersimpan
  let key;

  try {

    key = await getKey();

  } catch {

    return json(500, {
      error:
        "Gagal membaca atau membuka kunci Gemini. Periksa konfigurasi Supabase dan kunci enkripsi server."
    });
  }

  // Memeriksa status konfigurasi API
  if (request.method === "GET") {
    return json(200, {
      configured: Boolean(key),
      model
    });
  }

  if (!key) {
    return json(400, {
      error:
        "Simpan kunci Gemini melalui halaman Admin terlebih dahulu."
    });
  }

  // Mengirim permintaan ke Gemini 3.5 Flash-Lite
  try {

    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(45000),

      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key
      },

      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts
          }
        ],

        generationConfig: {
          responseMimeType: "application/json",
          maxOutputTokens: test ? 128 : 2048
        }
      })
    });

    // Memeriksa respons Gemini
    if (!response.ok) {

      const status = response.status;

      console.error("Gemini", model, status);

      return json(status, {
        error:
          model +
          " (HTTP " +
          status +
          "). " +
          (errors[status] || "Permintaan Gemini gagal.")
      });
    }

    const data = await response.json();

    // Membaca hasil analisis Gemini
    const raw = data.candidates?.[0]?.content?.parts
      ?.filter(p => !p.thought)
      .map(p => p.text || "")
      .join("");

    let result;

    try {

      result = JSON.parse(raw);

    } catch {

      return json(502, {
        error:
          "Gemini tidak menghasilkan JSON lengkap. Coba kembali."
      });
    }

    // Hasil tes koneksi API
    if (test) {

      if (result?.ok !== true) {
        return json(502, {
          error: "Respons uji Gemini tidak sesuai."
        });
      }

      return json(200, {
        ok: true,
        model,
        message:
          "Tes berhasil. Model " +
          model +
          " merespons."
      });
    }

    // Mengembalikan hasil analisis foto
    return json(200, data);

  } catch (err) {

    if (err.name === "TimeoutError") {
      return json(504, {
        error: "Waktu permintaan Gemini habis."
      });
    }

    return json(502, {
      error:
        "Respons Gemini tidak dapat dibaca. Coba lagi."
    });
  }
}
